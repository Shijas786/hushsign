const enc = new TextEncoder();
const dec = new TextDecoder();

export const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
export const randomHex = (bytes: number) => toHex(crypto.getRandomValues(new Uint8Array(bytes)));

export const toB64 = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64 = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export type RoomKeys = { secret: string; id: string; key: CryptoKey };

export const newSecret = () => toB64(crypto.getRandomValues(new Uint8Array(32)));

/** One invite secret gives a public room id for the mailbox and a separate key it never sees. */
export async function roomKeys(secret: string): Promise<RoomKeys> {
  const raw = fromB64(secret);
  if (raw.length !== 32) throw new Error('This invite link is incomplete.');
  const base = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const hkdf = (info: string) => ({
    name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(info),
  });
  const id = new Uint8Array(await crypto.subtle.deriveBits(hkdf('hushsign/room-id'), base, 256));
  const key = await crypto.subtle.deriveKey(
    hkdf('hushsign/room-key'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
  return { secret, id: toHex(id), key };
}

/** Pads to 512-byte steps so the mailbox cannot tell message kinds apart by exact size. */
export async function seal(room: RoomKeys, text: string): Promise<string> {
  const body = enc.encode(text);
  const padded = new Uint8Array(Math.ceil((body.length + 4) / 512) * 512);
  new DataView(padded.buffer).setUint32(0, body.length);
  padded.set(body, 4);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(room.id) }, room.key, padded),
  );
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return toB64(out);
}

export async function open(room: RoomKeys, sealed: string): Promise<string> {
  const b = fromB64(sealed);
  const p = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b.slice(0, 12), additionalData: enc.encode(room.id) }, room.key, b.slice(12),
  ));
  return dec.decode(p.slice(4, 4 + new DataView(p.buffer).getUint32(0)));
}
