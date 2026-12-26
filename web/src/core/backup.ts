import { isHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { exportWallet, importWallet, type Wallet } from './local';
import { fromB64, toB64 } from './seal';

const ROUNDS = 600_000;
type File = { hushsign: 1; address: string; salt: string; iv: string; data: string };

async function lock(password: string, salt: Uint8Array<ArrayBuffer>) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ROUNDS }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** The signing key and the room links, readable only with the password. */
export async function makeBackup(password: string, wallet = exportWallet()): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new TextEncoder().encode(JSON.stringify(wallet));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await lock(password, salt), body));
  const file: File = {
    hushsign: 1, address: privateKeyToAccount(wallet.key).address, salt: toB64(salt), iv: toB64(iv), data: toB64(data),
  };
  return JSON.stringify(file, null, 2);
}

export async function readBackup(text: string, password: string): Promise<Wallet> {
  let file: File;
  try {
    file = JSON.parse(text);
    if (file.hushsign !== 1 || ![file.salt, file.iv, file.data].every((x) => typeof x === 'string')) throw 0;
  } catch {
    throw new Error('That is not a Hushsign backup file.');
  }
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(file.iv) }, await lock(password, fromB64(file.salt)), fromB64(file.data));
    const wallet = JSON.parse(new TextDecoder().decode(plain)) as Wallet;
    if (!isHex(wallet.key) || !Array.isArray(wallet.rooms)) throw 0;
    return wallet;
  } catch {
    throw new Error('Wrong password, or the file is damaged.');
  }
}

export const restoreBackup = async (text: string, password: string) => importWallet(await readBackup(text, password));
