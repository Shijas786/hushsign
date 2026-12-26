import { getAddress, isAddress, isAddressEqual, isHash, isHex, verifyMessage, type Address, type Hex } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { paymentHash, safeTypedData, signedBy, type Payment } from './safe';

export type Entry =
  | { kind: 'join'; name: string }
  | { kind: 'safe'; safe: Address }
  | { kind: 'propose'; payment: Payment; note: string }
  | { kind: 'sign'; hash: Hex; sig: Hex }
  | { kind: 'refuse'; hash: Hex }
  | { kind: 'sent'; hash: Hex; tx: Hex };

type Signed = { by: Address; at: number; entry: Entry };

export type Slip = {
  hash: Hex; payment: Payment; note: string; by: Address; at: number;
  sigs: { by: Address; sig: Hex; at: number }[]; refused: Address[]; sent: Hex[];
};
export type Room = { members: { address: Address; name: string }[]; safes: Address[]; slips: Slip[] };

export const emptyRoom = (): Room => ({ members: [], safes: [], slips: [] });

export async function pack(me: PrivateKeyAccount, roomId: string, entry: Entry): Promise<string> {
  const body = JSON.stringify({ by: me.address, at: Date.now(), entry } satisfies Signed);
  return JSON.stringify({ body, sig: await me.signMessage({ message: `Hushsign ${roomId}\n${body}` }) });
}

function wellFormed(e: Entry): boolean {
  switch (e?.kind) {
    case 'join': return typeof e.name === 'string';
    case 'safe': return isAddress(e.safe);
    case 'propose': {
      const p = e.payment;
      return typeof e.note === 'string' && isAddress(p?.safe) && isAddress(p.to) &&
        typeof p.value === 'string' && /^\d{1,60}$/.test(p.value) && Number.isSafeInteger(p.nonce) && p.nonce >= 0;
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
  for (const { by, entry: e } of all) {
    if (e.kind === 'join' && !has(room.members.map((m) => m.address), by)) {
      room.members.push({ address: by, name: e.name.slice(0, 40) });
    }
  }
  for (const { by, at, entry: e } of all) {
    if (e.kind === 'safe' && room.members[0]?.address === by && !has(room.safes, e.safe)) room.safes.push(e.safe);
    if (e.kind === 'propose') {
      const hash = paymentHash(e.payment);
      if (!room.slips.some((s) => s.hash === hash)) {
        room.slips.push({ hash, payment: e.payment, note: e.note.slice(0, 280), by, at, sigs: [], refused: [], sent: [] });
      }
    }
  }
  for (const { by, at, entry: e } of all) {
    if (!('hash' in e)) continue;
    const slip = room.slips.find((s) => s.hash === e.hash);
    if (!slip) continue;
    if (e.kind === 'sign' && !has(slip.sigs.map((s) => s.by), by) && (await signedBy(slip.payment, e.sig, by))) {
      slip.sigs.push({ by, sig: e.sig, at });
    }
    if (e.kind === 'refuse' && !has(slip.refused, by)) slip.refused.push(by);
    if (e.kind === 'sent' && !slip.sent.includes(e.tx)) slip.sent.push(e.tx);
  }
  return room;
}

export const signPayment = (me: PrivateKeyAccount, p: Payment) => me.signTypedData(safeTypedData(p) as never);

export type SafeState = { owners: Address[]; threshold: number; nonce: number; balance: bigint };

/** Refused by so many owners that it can no longer reach the threshold. */
const isDead = (slip: Slip, safe: SafeState) =>
  safe.owners.filter((o) => !has(slip.refused, o)).length < safe.threshold;

/** Mailbox order is the same for everyone, so all signers agree which slip holds a payment number. */
const holder = (nonce: number, safe: SafeState, slips: Slip[]) =>
  slips.find((s) => s.payment.nonce === nonce && has(safe.owners, s.by) && !isDead(s, safe));

export function nextNonce(safe: SafeState, slips: Slip[]) {
  let n = safe.nonce;
  while (holder(n, safe, slips)) n++;
  return n;
}

export type SlipState = 'waiting' | 'ready' | 'queued' | 'paid' | 'closed' | 'refused' | 'replaced';

/** Only current owners count: anyone with the invite can post, but the Safe decides who signs. */
export function slipStatus(slip: Slip, safe: SafeState, slips: Slip[]): { state: SlipState; valid: Slip['sigs'] } {
  const valid = slip.sigs.filter((s) => has(safe.owners, s.by));
  const state = (): SlipState => {
    if (slip.payment.nonce < safe.nonce) return slip.sent.length ? 'paid' : 'closed';
    if (isDead(slip, safe)) return 'refused';
    if (holder(slip.payment.nonce, safe, slips) !== slip) return 'replaced';
    if (slip.payment.nonce > safe.nonce) return 'queued';
    return valid.length >= safe.threshold ? 'ready' : 'waiting';
  };
  return { state: state(), valid };
}
