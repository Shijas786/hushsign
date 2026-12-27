import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Address, Hex } from 'viem';
import { client, readSafe, send } from './core/chain';
import { me, savedRooms } from './core/local';
import { mailGet, mailPut } from './core/net';
import { buildRoom, emptyRoom, funds, nextNonce, pack, signPayment, slipStatus, unpack, type Entry, type Room, type SafeState, type Slip } from './core/room';
import { BATCH, createdSafe, createSafeCall, executeCall, paymentHash, paying, unit, type Payee } from './core/safe';
import { open, randomHex, roomKeys, seal, type RoomKeys } from './core/seal';
import { knownSafe } from './core/verify';

const POLL = 5000;
type Stage = (text: string) => void;
type Entries = NonNullable<Awaited<ReturnType<typeof unpack>>>[];

async function fetchNew(k: RoomKeys, after: number) {
  const out: { seq: number; entry: Entries[number] | null }[] = [];
  for (;;) {
    const r = await mailGet(k.id, out.at(-1)?.seq ?? after);
    for (const { seq, data } of r.items ?? []) {
      const text = await open(k, data).catch(() => '');
      out.push({ seq, entry: text ? await unpack(k.id, text) : null });
    }
    if (!r.more || !r.items?.length) return out;
  }
}

export function useRoom(secret: string) {
  const account = useMemo(me, []);
  const [room, setRoom] = useState<Room>(emptyRoom);
  const [safe, setSafe] = useState<SafeState>();
  const latest = useRef<Room>(emptyRoom());
  const [loaded, setLoaded] = useState(false);
  const [chainProblem, setChainProblem] = useState('');
  const [problem, setProblem] = useState('');
  const keys = useRef<Promise<RoomKeys>>(undefined);
  const log = useRef<Entries>([]);
  const seen = useRef(0);
  const turn = useRef<Promise<void>>(Promise.resolve());
  const address = room.safes[0];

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
    try {
      setSafe(await readSafe(address));
      setChainProblem('');
    } catch (e) {
      setChainProblem((e as Error).message);
    }
  }, [address]);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const loop = async () => {
      try {
        await collect();
        // Claims the room before anyone joins, so sharing the link early cannot give it away.
        if (!latest.current.opener && savedRooms().some((s) => s.secret === secret && s.opened)) await post({ kind: 'open' });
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
    account, room, safe, address, loaded, problem, chainProblem, refresh,
    myBalance: () => client.getBalance({ address: account.address }),
    join: (name: string, stage?: Stage) => post({ kind: 'join', name }, stage),
    openSafe: async (a: Address, stage?: Stage) => {
      if (!await knownSafe(a)) throw new Error('Only Safe 1.4.1 wallets on BSC testnet can be opened here.');
      await readSafe(a);
      await post({ kind: 'safe', safe: a }, stage);
    },
    createSafe: async (threshold: number, stage?: Stage) => {
      await collect();
      const { members, safes, opener } = latest.current;
      if (safes.length) throw new Error('This room already has a Safe.');
      if (opener !== account.address) throw new Error('Only the person who opened this room can create the Safe.');
      if (members.length !== room.members.length) throw new Error('A new signer joined. Review the owner list before creating the Safe.');
      const owners = members.map((m) => m.address);
      stage?.('Creating the Safe through Nym…');
      const receipt = await send(account, createSafeCall(owners, threshold, BigInt(`0x${randomHex(16)}`)));
      const made = createdSafe(receipt);
      await post({ kind: 'safe', safe: made }, stage);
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
        const [s] = await Promise.all([readSafe(address), collect()]);
        setSafe(s);
        if (BigInt(order.value) > funds(s, order)) throw new Error(`Not enough test ${unit(order)}. Fund the Safe and try again.`);
        const payment = { safe: address, ...order, nonce: nextNonce(s, latest.current.slips) };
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
      await post({ kind: 'sign', hash: slip.hash, sig: await signPayment(account, slip.payment) }, stage);
    },
    refuse: (slip: Slip, stage?: Stage) => post({ kind: 'refuse', hash: slip.hash }, stage),
    pay: async (slip: Slip, stage?: Stage): Promise<Hex> => {
      const s = await readSafe(slip.payment.safe);
      const { state, valid } = slipStatus(slip, s, latest.current.slips);
      if (state === 'closed') throw new Error('This payment number was already used. Refresh the Safe.');
      if (state !== 'ready') throw new Error('This payment is not ready to send.');
      if (funds(s, slip.payment) < BigInt(slip.payment.value)) throw new Error(`The Safe does not hold enough test ${unit(slip.payment)}.`);
      stage?.('Sending through Nym · Waiting for BNB Chain…');
      const r = await send(account, executeCall(slip.payment, valid.slice(0, s.threshold)));
      await post({ kind: 'sent', hash: slip.hash, tx: r.transactionHash }, stage);
      await refresh();
      return r.transactionHash;
    },
  };
}
