import { fromB64, toB64 } from './seal';

export const supportsPasskeys = () => !!(window.isSecureContext && window.PublicKeyCredential &&
  typeof navigator.credentials?.create === 'function' && typeof navigator.credentials.get === 'function');

const random = () => crypto.getRandomValues(new Uint8Array(32));
const unsupported = 'This device can’t protect a wallet with a passkey. Use a password instead.';

export async function createPasskey(signal?: AbortSignal) {
  if (!supportsPasskeys()) throw new Error(unsupported);
  const name = `Hushsign · ${toB64(random()).slice(0, 6)}`;
  const credential = await navigator.credentials.create({ signal, publicKey: {
    challenge: random(), rp: { name: 'Hushsign' },
    user: { id: random(), name, displayName: name },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    extensions: { prf: {} }, timeout: 60000,
  } }) as PublicKeyCredential | null;
  if (!credential || credential.getClientExtensionResults().prf?.enabled === false) throw new Error(unsupported);
  return toB64(new Uint8Array(credential.rawId));
}

// Always perform an assertion before saving: some authenticators only evaluate PRF on get().
export async function passkeyKey(id: string, salt: Uint8Array<ArrayBuffer>, signal?: AbortSignal) {
  if (!supportsPasskeys()) throw new Error('Use a browser that supports your passkey or restore a backup.');
  const credential = await navigator.credentials.get({ signal, publicKey: {
    challenge: random(), userVerification: 'required', timeout: 60000,
    allowCredentials: [{ type: 'public-key', id: fromB64(id) }],
    extensions: { prf: { eval: { first: salt } } },
  } }) as PublicKeyCredential | null;
  const result = credential?.getClientExtensionResults().prf?.results?.first;
  if (!credential || toB64(new Uint8Array(credential.rawId)) !== id || result?.byteLength !== 32) {
    throw new Error('This passkey can’t unlock encrypted data on this device.');
  }
  return crypto.subtle.importKey('raw', result, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
