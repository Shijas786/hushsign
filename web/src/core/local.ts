import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { Hex } from 'viem';

const KEY = 'hushsign.key';
const ROOMS = 'hushsign.rooms';

export type SavedRoom = { secret: string; name: string; opened?: boolean; trial?: boolean };

export function me() {
  let k = localStorage.getItem(KEY) as Hex | null;
  if (!k) localStorage.setItem(KEY, (k = generatePrivateKey()));
  return privateKeyToAccount(k);
}
export const savedRooms = (): SavedRoom[] => JSON.parse(localStorage.getItem(ROOMS) ?? '[]');
export function saveRoom(r: SavedRoom) {
  localStorage.setItem(ROOMS, JSON.stringify([r, ...savedRooms().filter((x) => x.secret !== r.secret)]));
}

export type Wallet = { key: Hex; rooms: SavedRoom[] };
export const exportWallet = (): Wallet => {
  me();
  return { key: localStorage.getItem(KEY) as Hex, rooms: savedRooms() };
};
/** Replaces the signing key, and keeps the rooms already saved here. */
export function importWallet({ key, rooms }: Wallet) {
  privateKeyToAccount(key);
  for (const r of [...rooms].reverse()) {
    if (/^[\w-]{43}$/.test(r?.secret)) saveRoom({ secret: r.secret, name: String(r.name), opened: !!r.opened, trial: !!r.trial });
  }
  localStorage.setItem(KEY, key);
}
