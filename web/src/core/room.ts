import { getAddress, isAddress, isAddressEqual, verifyMessage, type Address, type Hex } from 'viem';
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

/** Rejects entries whose author did not sign them for this room. */
export async function unpack(roomId: string, text: string): Promise<Signed | null> {
  try {
    const { body, sig } = JSON.parse(text);
    const m = JSON.parse(body) as Signed;
    const ok = await verifyMessage({ address: m.by, message: `Hushsign ${roomId}\n${body}`, signature: sig });
    return ok && m.entry ? { ...m, by: getAddress(m.by) } : null;
  } catch {
    return null;
  }
}

const has = (list: Address[], a: Address) => list.some((x) => isAddressEqual(x, a));

/** Rebuilds the room. Raw Nym messages can arrive in any order, so slips are read before signatures. */
export async function buildRoom(all: Signed[]): Promise<Room> {
  const room = emptyRoom();
  for (const { by, at, entry: e } of all) {
    if (e.kind === 'join' && !has(room.members.map((m) => m.address), by)) {
      room.members.push({ address: by, name: String(e.name).slice(0, 40) });
    }
    if (e.kind === 'safe' && isAddress(e.safe) && !has(room.safes, e.safe)) room.safes.push(e.safe);
    if (e.kind === 'propose') {
      try {
        const p = e.payment;
        const hash = paymentHash(p);
        if (!room.slips.some((s) => s.hash === hash)) {
          room.slips.push({ hash, payment: p, note: String(e.note).slice(0, 280), by, at, sigs: [], refused: [], sent: [] });
        }
      } catch { /* malformed payment */ }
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

/** Only current owners count: anyone with the invite can post, but the Safe decides who signs. */
export function slipStatus(slip: Slip, safe: SafeState) {
  const valid = slip.sigs.filter((s) => has(safe.owners, s.by));
  const ready = valid.length >= safe.threshold;
  if (slip.payment.nonce < safe.nonce) return { state: 'closed' as const, valid };
  if (slip.payment.nonce > safe.nonce) return { state: 'queued' as const, valid };
  return { state: ready ? ('ready' as const) : ('waiting' as const), valid };
}
