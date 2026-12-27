import { getAddress, isAddress, isAddressEqual, isHash, isHex, verifyMessage, zeroAddress, type Address, type Hex } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { BATCH, isUsdt, MAX_PAYEES, MAX_PRIVATE, readDeposit, paymentHash, safeTypedData, signedBy, type Payment } from './safe';

export type Entry =
  | { kind: 'open' }
  | { kind: 'join'; name: string }
  | { kind: 'safe'; safe: Address }
  | { kind: 'propose'; payment: Payment; note: string }
  | { kind: 'sign'; hash: Hex; sig: Hex }
  | { kind: 'refuse'; hash: Hex }
  | { kind: 'sent'; hash: Hex; tx: Hex };

type Signed = { by: Address; at: number; entry: Entry };

export type Slip = {
  hash: Hex; payment: Payment; note: string; by: Address; at: number;
  invalid?: boolean;
  sigs: { by: Address; sig: Hex; at: number }[]; sent: Hex[];
  /** Proposals and refusals of this slip, numbered by their place in the mailbox. */
  moves: { seq: number; by: Address; kind: 'propose' | 'refuse' }[];
};
export type Room = { opener?: Address; members: { address: Address; name: string }[]; safes: Address[]; slips: Slip[] };

export const emptyRoom = (): Room => ({ members: [], safes: [], slips: [] });

export async function pack(me: PrivateKeyAccount, roomId: string, entry: Entry): Promise<string> {
  const body = JSON.stringify({ by: me.address, at: Date.now(), entry } satisfies Signed);
  return JSON.stringify({ body, sig: await me.signMessage({ message: `Hushsign ${roomId}\n${body}` }) });
}

const amount = (v: unknown) => typeof v === 'string' && /^\d{1,60}$/.test(v);

/** The total and destination shown on a payroll slip must be the ones its list adds up to. */
const goodList = (p: Payment) => p.pays === undefined || (
  Array.isArray(p.pays) && p.pays.length > (p.notes ? 0 : 1) && p.pays.length <= MAX_PAYEES && isAddressEqual(p.to, BATCH) &&
  p.pays.every((x) => isAddress(x?.to) && amount(x.value) && (x.name === undefined || typeof x.name === 'string')) &&
  p.pays.reduce((n, x) => n + BigInt(x.value), 0n) === BigInt(p.value));

/** Each deposit must be for the amount and currency on its line. Who it is for is checked before signing. */
export function validPrivatePayment(p: Payment) {
  if (!Array.isArray(p.notes) || !p.pays || !amount(p.value) || !goodList(p) ||
    (p.token !== undefined && !isUsdt(p.token)) || p.notes.length > MAX_PRIVATE || p.notes.length !== p.pays.length) return false;
  const commitments = new Set<bigint>();
  const people = new Set<string>();
  return p.notes.every((n, i) => {
    const person = p.pays![i].to.toLowerCase();
    const d = isHex(n?.data) && isHash(n.secret) && isHash(n.deposit) ? readDeposit(n.data) : null;
    if (!d || d.value === 0n || people.has(person) || person === zeroAddress || commitments.has(d.commitment)) return false;
    people.add(person);
    commitments.add(d.commitment);
    return d.value === BigInt(p.pays![i].value) && Boolean(d.token) === Boolean(p.token);
  });
}

function wellFormed(e: Entry): boolean {
  switch (e?.kind) {
    case 'open': return true;
    case 'join': return typeof e.name === 'string';
    case 'safe': return isAddress(e.safe);
    case 'propose': {
      const p = e.payment;
      return typeof e.note === 'string' && isAddress(p?.safe) && isAddress(p.to) &&
        amount(p.value) && Number.isSafeInteger(p.nonce) && p.nonce >= 0 && (p.token === undefined || isUsdt(p.token)) &&
        (p.notes === undefined ? goodList(p) : validPrivatePayment(p));
    }
    case 'sign': return isHash(e.hash) && isHex(e.sig) && e.sig.length === 132;
    case 'refuse': return isHash(e.hash);
    case 'sent': return isHash(e.hash) && isHash(e.tx);
    default: return false;
  }
}

/** Rejects malformed entries and entries whose author did not sign them for this room. */
export async function unpack(roomId: string, text: string): Promise<Signed | null> {
  try {
    const { body, sig } = JSON.parse(text);
    const m = JSON.parse(body) as Signed;
    const ok = await verifyMessage({ address: m.by, message: `Hushsign ${roomId}\n${body}`, signature: sig });
    return ok && Number.isFinite(m.at) && wellFormed(m.entry) ? { ...m, by: getAddress(m.by) } : null;
  } catch {
    return null;
  }
}

const has = (list: Address[], a: Address) => list.some((x) => isAddressEqual(x, a));

/** Rebuilds the room. Raw Nym messages can arrive in any order, so slips are read before signatures. */
export async function buildRoom(all: Signed[]): Promise<Room> {
  const room = emptyRoom();
  room.opener = all.find((m) => m.entry.kind === 'open')?.by;
  for (const { by, entry: e } of all) {
    if (e.kind === 'join' && !has(room.members.map((m) => m.address), by)) {
      room.members.push({ address: by, name: e.name.slice(0, 40) });
    }
  }
  room.opener ??= room.members[0]?.address;
  for (const [seq, { by, at, entry: e }] of all.entries()) {
    if (e.kind === 'safe' && room.opener === by && !has(room.safes, e.safe)) room.safes.push(e.safe);
    if (e.kind === 'propose') {
      const hash = paymentHash(e.payment);
      let slip = room.slips.find((s) => s.hash === hash);
      if (!slip) {
        slip = { hash, payment: e.payment, note: e.note.slice(0, 280), by, at, sigs: [], sent: [], moves: [] };
        room.slips.push(slip);
      }
      slip.moves.push({ seq, by, kind: 'propose' });
    }
  }
  for (const [seq, { by, at, entry: e }] of all.entries()) {
    if (!('hash' in e)) continue;
    const slip = room.slips.find((s) => s.hash === e.hash);
    if (!slip) continue;
    if (e.kind === 'sign' && !has(slip.sigs.map((s) => s.by), by)) {
      if (await signedBy(slip.payment, e.sig, by)) slip.sigs.push({ by, sig: e.sig, at });
      else slip.invalid = true;
    }
    if (e.kind === 'refuse') slip.moves.push({ seq, by, kind: 'refuse' });
    if (e.kind === 'sent' && !slip.sent.includes(e.tx)) slip.sent.push(e.tx);
  }
  return room;
}

export const signPayment = (me: PrivateKeyAccount, p: Payment) => me.signTypedData(safeTypedData(p) as never);

export type SafeState = { owners: Address[]; threshold: number; nonce: number; balance: bigint; usdt?: bigint };

/**
 * Replays who claimed a payment number, in mailbox order, so every signer gets the same answer.
 * The first slip keeps the number until too many owners refuse it. A slip that lost the number
 * never gets it back by itself: its payment may already have been proposed again under another one.
 */
function claim(nonce: number, safe: SafeState, slips: Slip[]) {
  const moves = slips.filter((s) => s.payment.nonce === nonce)
    .flatMap((slip) => slip.moves.map((m) => ({ ...m, slip })))
    .filter((m) => has(safe.owners, m.by))
    .sort((x, y) => x.seq - y.seq);
  let holder: Slip | undefined;
  let refused: Address[] = [];
  const dead = new Set<Slip>();
  for (const { kind, by, slip } of moves) {
    if (kind === 'propose' && !holder) {
      holder = slip;
      refused = [];
      dead.delete(slip);
    } else if (kind === 'refuse' && slip === holder && !has(refused, by)) {
      refused.push(by);
      if (safe.owners.length - refused.length < safe.threshold) {
        dead.add(slip);
        holder = undefined;
      }
    }
  }
  return { holder, refused, dead };
}

export function nextNonce(safe: SafeState, slips: Slip[]) {
  let n = safe.nonce;
  while (claim(n, safe, slips).holder) n++;
  return n;
}

/** What the Safe holds in the currency of this payment. */
export const funds = (safe: SafeState, p: { token?: Address }) => (p.token ? safe.usdt ?? 0n : safe.balance);

export type SlipState = 'waiting' | 'ready' | 'queued' | 'paid' | 'closed' | 'refused' | 'replaced';

/** Only current owners count: anyone with the invite can post, but the Safe decides who signs. */
export function slipStatus(slip: Slip, safe: SafeState, slips: Slip[]): { state: SlipState; valid: Slip['sigs']; refused: Address[] } {
  const { holder, refused, dead } = claim(slip.payment.nonce, safe, slips);
  const valid = slip.sigs.filter((s) => has(safe.owners, s.by));
  const state = (): SlipState => {
    if (slip.payment.nonce < safe.nonce) return slip.sent.length ? 'paid' : 'closed';
    if (dead.has(slip)) return 'refused';
    if (holder !== slip) return 'replaced';
    if (slip.payment.nonce > safe.nonce) return 'queued';
    return valid.length >= safe.threshold ? 'ready' : 'waiting';
  };
  return { state: state(), valid, refused: holder === slip ? refused : [] };
}

/** What this person can do next with a slip, if anything. */
export function todo(slip: Slip, safe: SafeState, slips: Slip[], me: Address): 'sign' | 'send' | undefined {
  if (!has(safe.owners, me)) return undefined;
  const { state, valid, refused } = slipStatus(slip, safe, slips);
  if (state === 'ready') return 'send';
  const open = state === 'waiting' || (state === 'queued' && valid.length < safe.threshold);
  return open && !has(valid.map((s) => s.by), me) && !has(refused, me) ? 'sign' : undefined;
}
