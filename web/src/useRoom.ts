import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isAddressEqual, type Address, type Hex } from 'viem';
import { client, readSafe, send } from './core/chain';
import { markDelivered, me, savedRooms, saveRoom, type RoomUpdate } from './core/local';
import { mailGet, mailPut } from './core/net';
import { buildRoom, emptyRoom, funds, nextNonce, pack, signPayment, slipStatus, todo, unpack, type Entry, type Room, type SafeState, type Slip } from './core/room';
import { BATCH, createdSafe, createSafeCall, executeCall, paymentHash, paying, unit, type Payee } from './core/safe';
import { open, randomHex, roomKeys, seal, type RoomKeys } from './core/seal';
import { executed, knownSafe } from './core/verify';
import { STEPS, type Stage } from './core/steps';

const POLL = 5000;
type Entries = NonNullable<Awaited<ReturnType<typeof unpack>>>[];

async function fetchNew(k: RoomKeys, after: number, signal?: AbortSignal) {
  const out: { seq: number; entry: Entries[number] | null }[] = [];
  for (;;) {
    signal?.throwIfAborted();
    const r = await mailGet(k.id, out.at(-1)?.seq ?? after, signal);
    for (const { seq, data } of r.items ?? []) {
      signal?.throwIfAborted();
      const text = await open(k, data).catch(() => '');
      out.push({ seq, entry: text ? await unpack(k.id, text) : null });
    }
    if (!r.more || !r.items?.length) return out;
  }
}

/** A dashboard read never joins a room, claims an expired link or posts a receipt. */
export async function checkRoom(secret: string, expected: Address | undefined, owner: Address, signal: AbortSignal) {
  const messages = await fetchNew(await roomKeys(secret), 0, signal);
  const room = await buildRoom(messages.flatMap(({entry}) => entry ? [entry] : []));
  const address = room.safes[0];
  if (expected && (!address || !isAddressEqual(address, expected))) throw new Error('Room unavailable');
  if (!address) return [];
  signal.throwIfAborted();
  const safe = await readSafe(address, signal);
  signal.throwIfAborted();
  return room.slips.flatMap(slip => {
    if (!isAddressEqual(slip.payment.safe, address) || todo(slip, safe, room.slips, owner) !== 'sign') return [];
    const {valid} = slipStatus(slip, safe, room.slips);
    const {value, nonce} = slip.payment;
    return [{hash: slip.hash, value, nonce, currency: unit(slip.payment), signed: valid.length, threshold: safe.threshold}];
  });
}

export function useRoom(secret: string) {
  const account = useMemo(me, []);
  const [room, setRoom] = useState<Room>(emptyRoom);
  const [safe, setSafe] = useState<SafeState>();
  const latest = useRef<Room>(emptyRoom());
  const [loaded, setLoaded] = useState(false);
  const [chainProblem, setChainProblem] = useState('');
  const saved = () => savedRooms().find(s => s.secret === secret);
  const [pending, setPending] = useState(() => saved()?.pending?.[0]);
  const [unsaved, setUnsaved] = useState(false);
  const refreshId = useRef(0);
  const [problem, setProblem] = useState('');
  const keys = useRef<Promise<RoomKeys>>(undefined);
  const log = useRef<Entries>([]);
  const seen = useRef(0);
  const turn = useRef<Promise<void>>(Promise.resolve());
  const address = room.safes[0];
  const conflict = pending?.kind === 'safe' && address && !isAddressEqual(address, pending.safe);

  const collect = useCallback(() => {
    turn.current = turn.current.catch(() => {}).then(async () => {
      const k = await (keys.current ??= roomKeys(secret));
      const items = await fetchNew(k, seen.current);
      for (const { seq, entry } of items) {
        if (entry) log.current.push(entry);
        seen.current = Math.max(seen.current, seq);
      }
      if (items.length) setRoom((latest.current = await buildRoom(log.current)));
    });
    return turn.current;
  }, [secret]);

  const post = useCallback(async (entry: Entry, stage?: Stage) => {
    const k = await (keys.current ??= roomKeys(secret));
    const sealed = await seal(k, await pack(account, k.id, entry));
    stage?.('Sealed · Travelling through Nym…');
    await mailPut(k.id, sealed);
    stage?.('Delivered · Collecting replies…');
    await collect();
  }, [secret, account, collect]);

  const refresh = useCallback(async () => {
    if (!address) return;
    const id = ++refreshId.current;
    try {
      const state = await readSafe(address);
      if (id !== refreshId.current) return;
      setSafe(state);
      setChainProblem('');
    } catch (e) {
      if (id === refreshId.current) setChainProblem((e as Error).message);
    }
  }, [address]);

  // A confirmed chain write must never be retried just to deliver a room message.
  const acknowledge = async (entry: RoomUpdate) => {
    await markDelivered(secret, entry);
    setPending(saved()?.pending?.[0]);
    setUnsaved(false);
  };
  const delivered = (entry: RoomUpdate) => entry.kind === 'safe'
    ? !!latest.current.safes[0] && isAddressEqual(latest.current.safes[0], entry.safe)
    : latest.current.slips.some(s => s.hash === entry.hash && s.sent.includes(entry.tx));
  const publish = async (entry: RoomUpdate, stage?: Stage) => {
    const stored = await saveRoom({ secret, name: saved()?.name ?? 'Signing room', pending: [entry] }).then(() => true, () => false);
    try {
      await post(entry, stage);
      if (!delivered(entry)) throw new Error('Room update missing.');
      if (stored) await acknowledge(entry);
    } catch {
      setPending(entry);
      setUnsaved(!stored);
    }
  };

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const loop = async () => {
      try {
        await collect();
        if (!live) return;
        // Claims the room before anyone joins, so sharing the link early cannot give it away.
        if (!latest.current.opener && saved()?.opened && !saved()?.safe && !saved()?.pending) await post({ kind: 'open' });
        if (live) setLoaded(true);
        if (live) setProblem('');
      } catch (e) {
        if (live) setProblem((e as Error).message);
      }
      if (live) timer = setTimeout(loop, POLL);
    };
    void loop();
    return () => { live = false; clearTimeout(timer); };
  }, [collect, post, secret]);

  const progress = room.slips.reduce((n, s) => n + 1 + s.sent.length, 0);
  useEffect(() => { void refresh(); }, [refresh, progress]);

  return {
    account, room, safe, address, loaded, problem, chainProblem, refresh, pending, unsaved,
    dismissConflict: conflict ? () => acknowledge(pending) : undefined,
    sync: async (stage?: Stage) => {
      if (!pending) return;
      await collect();
      if (pending.kind === 'safe' && latest.current.safes.length && !delivered(pending)) {
        throw new Error('This room already has another Safe. Open the saved Safe in a new room.');
      }
      if (!delivered(pending)) {
        if (pending.kind === 'sent' ? !latest.current.slips.some(s => s.hash === pending.hash) : latest.current.opener !== account.address) {
          throw new Error('The original room is unavailable. Keep the reference and open the Safe in a new room.');
        }
        await post(pending, stage);
        if (!delivered(pending)) throw new Error('Update not visible yet. Retry the room update.');
      }
      await acknowledge(pending);
      await refresh();
    },
    myBalance: () => client.getBalance({ address: account.address }),
    join: (name: string, stage?: Stage) => post({ kind: 'join', name }, stage),
    openSafe: async (a: Address, stage?: Stage) => {
      if (!await knownSafe(a)) throw new Error('Only Safe 1.4.1 wallets on BSC testnet can be opened here.');
      await readSafe(a);
      await post({ kind: 'safe', safe: a }, stage);
    },
    createSafe: async (threshold: number, stage?: Stage) => {
      if (pending) throw new Error('Sync the confirmed transaction first.');
      stage?.(STEPS.signers.doing);
      await collect();
      const { members, safes, opener } = latest.current;
      if (safes.length) throw new Error('This room already has a Safe.');
      if (opener !== account.address) throw new Error('Only the person who opened this room can create the Safe.');
      if (members.length !== room.members.length) throw new Error('A new signer joined. Review the owner list before creating the Safe.');
      const owners = members.map((m) => m.address);
      stage?.(STEPS.safe.doing);
      const receipt = await send(account, createSafeCall(owners, threshold, BigInt(`0x${randomHex(16)}`)), true, (tx) => stage?.(STEPS.safe.doing, tx));
      const made = createdSafe(receipt);
      stage?.(STEPS.room.doing);
      await publish({ kind: 'safe', safe: made }, stage);
      return made;
    },
    propose: async (payees: Payee[], note: string, stage?: Stage, token?: Address, hidden?: boolean) => {
      if (!address) throw new Error('Open a Safe first.');
      const order = { ...paying(payees, token), ...(hidden && {
        to: BATCH, value: payees.reduce((n, p) => n + BigInt(p.value), 0n).toString(), pays: payees,
        notes: await (await import('./core/private')).makeNotes(account, payees, token, stage),
      }) };
      // If someone else's slip reached the mailbox first with the same number, take the next one.
      for (let i = 0; i < 5; i++) {
        stage?.(STEPS.number.doing);
        const [s] = await Promise.all([readSafe(address), collect()]);
        ++refreshId.current;
        setSafe(s);
        if (BigInt(order.value) > funds(s, order)) throw new Error(`Not enough test ${unit(order)}. Fund the Safe and try again.`);
        const payment = { safe: address, ...order, nonce: nextNonce(s, latest.current.slips) };
        stage?.(STEPS.slip.doing);
        await post({ kind: 'propose', note, payment }, stage);
        const mine = latest.current.slips.find((x) => x.hash === paymentHash(payment));
        if (mine && slipStatus(mine, s, latest.current.slips).state !== 'replaced') return;
      }
      throw new Error('Others are adding payments right now. Try again.');
    },
    sign: async (slip: Slip, stage?: Stage) => {
      // The chain hides who a private note is for, so never sign one that does not match the slip.
      if (slip.payment.notes && !await (await import('./core/private')).notesMatch(slip.payment)) {
        throw new Error('A private note does not match the person or amount on this slip. Refuse it.');
      }
      if (slip.hash !== paymentHash(slip.payment) || slip.payment.safe !== address) {
        throw new Error('The Safe transaction no longer matches this slip. Refuse it.');
      }
      const [state] = await Promise.all([readSafe(address), collect()]);
      const current = latest.current.slips.find(s => s.hash === slip.hash);
      ++refreshId.current;
      setSafe(state);
      if (!current || todo(current, state, latest.current.slips, account.address) !== 'sign') {
        throw new Error('This request is no longer awaiting your signature. Review the updated room.');
      }
      await post({ kind: 'sign', hash: slip.hash, sig: await signPayment(account, slip.payment) }, stage);
    },
    refuse: (slip: Slip, stage?: Stage) => post({ kind: 'refuse', hash: slip.hash }, stage),
    pay: async (slip: Slip, stage?: Stage): Promise<Hex> => {
      if (pending) throw new Error('Sync the confirmed transaction first.');
      if (slip.payment.safe !== address || slip.hash !== paymentHash(slip.payment)) throw new Error('Payment does not match this Safe.');
      stage?.(STEPS.check.doing);
      const [s] = await Promise.all([readSafe(address), collect()]);
      const current = latest.current.slips.find(item => item.hash === slip.hash);
      if (!current || !s.owners.some(owner => isAddressEqual(owner, account.address))) throw new Error('Only a current Safe owner can send this payment.');
      const { state, valid } = slipStatus(current, s, latest.current.slips);
      if (state === 'closed') throw new Error('This payment number was already used. Refresh the Safe.');
      if (state !== 'ready') throw new Error('This payment is not ready to send.');
      if (funds(s, slip.payment) < BigInt(slip.payment.value)) throw new Error(`The Safe does not hold enough test ${unit(slip.payment)}.`);
      stage?.(STEPS.pay.doing);
      const r = await send(account, executeCall(slip.payment, valid.slice(0, s.threshold)), true, (tx) => stage?.(STEPS.pay.doing, tx));
      if (!executed(r, address, slip.hash)) throw new Error(`Safe execution not confirmed. Check ${r.transactionHash} before trying again.`);
      stage?.(STEPS.room.doing);
      await publish({ kind: 'sent', hash: slip.hash, tx: r.transactionHash }, stage);
      await refresh();
      return r.transactionHash;
    },
  };
}
