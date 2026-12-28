import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { isAddress, isHash, type Address, type Hex } from 'viem';
import { passwordKey } from './backup';
import { createPasskey, passkeyKey } from './passkey';
import { fromB64, toB64 } from './seal';

const KEY = 'hushsign.key';
const ROOMS = 'hushsign.rooms';
const VAULT = 'hushsign.vault';

export type RoomUpdate = {kind: 'safe'; safe: Address} | {kind: 'sent'; hash: Hex; tx: Hex};
export type SavedRoom = { secret: string; name: string; opened?: boolean; trial?: boolean; safe?: Address; pending?: RoomUpdate[] };
export type Withdrawal = { tx: Hex; kind: 'Private withdrawal' | 'Public exit' };

export type Wallet = { key: Hex; rooms: SavedRoom[]; withdrawals?: Withdrawal[] };
type Vault = { salt: string; credential?: string; iv: string; data: string };
type Session = { wallet: Wallet; encryption: CryptoKey; record: string };
let session: Session | undefined;

export function walletState() {
  try {
    const text = localStorage.getItem(VAULT);
    if (!text) return localStorage.getItem(KEY) ? 'legacy' : 'new';
    const vault: Vault = JSON.parse(text);
    if (!vault.salt || !vault.iv || !vault.data) return 'damaged';
    return vault.credential ? 'passkey' : 'password';
  } catch { return 'damaged'; }
}

export const unlocked = () => !!session;
export const lockWallet = () => { session = undefined; };
export function me() {
  if (!session) throw new Error('Unlock your wallet first.');
  return privateKeyToAccount(session.wallet.key);
}
export const savedRooms = () => session?.wallet.rooms ?? [];
export const withdrawals = () => session?.wallet.withdrawals ?? [];

function cleanHistory(list: Withdrawal[] = []) {
  return list.filter(w => isHash(w?.tx) && ['Private withdrawal', 'Public exit'].includes(w.kind));
}

const reference = (entry: RoomUpdate) => entry.kind === 'safe' ? entry.safe : entry.tx;

function mergeUpdates(current: RoomUpdate[] = [], incoming: RoomUpdate[] = []) {
  const entries = new Map<string, RoomUpdate>();
  for (const entry of [...current, ...incoming]) {
    if (entry?.kind === 'safe' && isAddress(entry.safe) ||
        entry?.kind === 'sent' && isHash(entry.hash) && isHash(entry.tx)) {
      entries.set(reference(entry), entry);
    }
  }
  return entries.size ? [...entries.values()] : undefined;
}

function cleanRooms(rooms: SavedRoom[]) {
  return rooms.filter(r => /^[\w-]{43}$/.test(r?.secret)).map(r => ({
    secret: r.secret, name: String(r.name), opened: !!r.opened, trial: !!r.trial,
    ...(r.safe && isAddress(r.safe) && { safe: r.safe }),
    pending: mergeUpdates([], Array.isArray(r.pending) ? r.pending : r.pending ? [r.pending] : []),
  }));
}

async function sealWallet(wallet: Wallet, encryption: CryptoKey, {salt, credential}: Pick<Vault, 'salt' | 'credential'>) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new TextEncoder().encode(JSON.stringify(wallet));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, encryption, body);
  return JSON.stringify({ salt, credential, iv: toB64(iv), data: toB64(new Uint8Array(data)) });
}

async function openWallet(text: string, encryption: CryptoKey) {
  const vault: Vault = JSON.parse(text);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(vault.iv) }, encryption, fromB64(vault.data));
  const wallet: Wallet = JSON.parse(new TextDecoder().decode(plain));
  privateKeyToAccount(wallet.key);
  return { key: wallet.key, rooms: cleanRooms(wallet.rooms), withdrawals: cleanHistory(wallet.withdrawals) };
}

const exclusive = <T>(run: () => Promise<T>) => navigator.locks ? navigator.locks.request(VAULT, run) : run();
const changed = 'Your wallet changed in another tab. Reload before continuing.';
const updates = new Set<() => void>();
export function watchWallet(listener: () => void) {
  updates.add(listener);
  return () => { updates.delete(listener); };
}

export async function exportWallet() {
  const current = session;
  if (!current) throw new Error('Unlock your wallet first.');
  return exclusive(async () => {
    const record = localStorage.getItem(VAULT);
    if (!record || session !== current) throw new Error(changed);
    if (current.record !== record) {
      const wallet = await openWallet(record, current.encryption);
      if (session !== current || localStorage.getItem(VAULT) !== record) throw new Error(changed);
      current.wallet = wallet;
      current.record = record;
    }
    return current.wallet;
  });
}

/** A fresh vault or a migration encrypts the same signing key used by Safe and Private pay. */
export async function protectWallet(password?: string, restored?: Wallet, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const previous = localStorage.getItem(VAULT);
  const legacy = localStorage.getItem(KEY) as Hex | null;
  if (previous !== null && !restored) throw new Error(changed);
  if (password !== undefined && password.length < 10) throw new Error('Use at least 10 characters.');
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const credential = password === undefined ? await createPasskey(signal) : undefined;
  const encryption = password === undefined ? await passkeyKey(credential!, salt, signal) : await passwordKey(password, salt);
  const current = previous && session ? await exportWallet() : undefined;
  const same = restored && restored.key === current?.key;
  const rooms = same ? current.rooms
    : legacy && !previous && (!restored || restored.key === legacy) ? cleanRooms(JSON.parse(localStorage.getItem(ROOMS) ?? '[]')) : [];
  const imported = cleanRooms(restored?.rooms ?? []);
  const history = same ? current.withdrawals ?? [] : [];
  const wallet = {
    key: restored?.key ?? legacy ?? generatePrivateKey(),
    rooms: [
      ...rooms.map(room => {
        const backup = imported.find(r => r.secret === room.secret);
        return backup ? { ...room, safe: room.safe ?? backup.safe, pending: mergeUpdates(room.pending, backup.pending) } : room;
      }),
      ...imported.filter(r => !rooms.some(i => i.secret === r.secret)),
    ],
    withdrawals: [...history, ...cleanHistory(restored?.withdrawals).filter(w => !history.some(i => i.tx === w.tx))],
  };
  const record = await sealWallet(wallet, encryption, { salt: toB64(salt), credential });
  const verified = await openWallet(record, encryption);
  await exclusive(async () => {
    signal?.throwIfAborted();
    if (localStorage.getItem(VAULT) !== previous || localStorage.getItem(KEY) !== legacy) throw new Error(changed);
    localStorage.setItem(VAULT, record);
    localStorage.removeItem(KEY);
    localStorage.removeItem(ROOMS);
    session = { wallet: verified, encryption, record };
  });
}

export async function unlockWallet(password?: string, signal?: AbortSignal) {
  const record = localStorage.getItem(VAULT);
  if (!record) throw new Error(changed);
  const { salt, credential }: Vault = JSON.parse(record);
  const encryption = credential ? await passkeyKey(credential, fromB64(salt), signal) : await passwordKey(password ?? '', fromB64(salt));
  const wallet = await openWallet(record, encryption).catch(() => {
    throw new Error(credential ? 'Could not open this wallet. Check your passkey or restore a backup.' : 'Wrong password or damaged wallet.');
  });
  signal?.throwIfAborted();
  if (localStorage.getItem(VAULT) !== record) throw new Error(changed);
  session = { wallet, encryption, record };
}

async function updateWallet(change: (latest: Wallet) => Wallet) {
  const current = session;
  if (!current) throw new Error('Unlock your wallet first.');
  await exclusive(async () => {
    const record = localStorage.getItem(VAULT);
    if (!record || session !== current) throw new Error(changed);
    const latest = record === current.record ? current.wallet : await openWallet(record, current.encryption);
    const wallet = change(latest);
    const next = await sealWallet(wallet, current.encryption, JSON.parse(record));
    if (session !== current || localStorage.getItem(VAULT) !== record) throw new Error(changed);
    localStorage.setItem(VAULT, next);
    current.record = next;
    current.wallet = wallet;
    updates.forEach(notify => notify());
  });
}

export const saveRoom = (room: SavedRoom) => updateWallet(latest => {
  const existing = latest.rooms.find(r => r.secret === room.secret);
  const pending = mergeUpdates(existing?.pending, room.pending);
  return { ...latest, rooms: [{ ...existing, ...room, pending }, ...latest.rooms.filter(r => r.secret !== room.secret)] };
});

export const markDelivered = (secret: string, entry: RoomUpdate) => updateWallet(latest => ({
  ...latest,
  rooms: latest.rooms.map(room => {
    if (room.secret !== secret || !room.pending) return room;
    const rest = room.pending.filter(item => reference(item) !== reference(entry));
    return { ...room, pending: rest.length ? rest : undefined };
  }),
}));

export const saveWithdrawal = (entry: Withdrawal) => updateWallet(latest => ({
  ...latest, withdrawals: [entry, ...(latest.withdrawals ?? []).filter(w => w.tx !== entry.tx)],
}));

export function walletChanged(event: StorageEvent) {
  if (event.key === null || event.key === KEY) return true;
  if (event.key !== VAULT) return false;
  try {
    return !event.newValue || !event.oldValue || JSON.parse(event.newValue).salt !== JSON.parse(event.oldValue).salt;
  } catch {
    return true;
  }
}
