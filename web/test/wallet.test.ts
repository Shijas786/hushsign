// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { exportWallet, lockWallet, markDelivered, me, protectWallet, savedRooms, saveRoom, saveWithdrawal, unlockWallet, walletState, withdrawals } from '../src/core/local';
import { makeBackup, readBackup } from '../src/core/backup';
import { newSecret } from '../src/core/seal';

beforeEach(() => {
  lockWallet();
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

test('encrypts the same signer and room links on migration, unlock and restore', async () => {
  const key = `0x${'01'.repeat(32)}`;
  const room = { secret: newSecret(), name: 'January payroll', opened: true };
  localStorage.setItem('hushsign.key', key);
  localStorage.setItem('hushsign.rooms', JSON.stringify([room]));
  expect(walletState()).toBe('legacy');
  await protectWallet('test password');
  expect((await exportWallet()).key).toEqual(key);
  const address = me().address;
  expect(walletState()).toBe('password');
  const second = { secret: newSecret(), name: 'February payroll' };
  await saveRoom(second);
  expect(localStorage.length).toBe(1);
  for (const value of [key, room.secret, second.secret, second.name, address, 'test password']) {
    expect(localStorage.getItem('hushsign.vault')).not.toContain(value);
  }
  lockWallet();
  expect(me).toThrow('Unlock');
  await expect(unlockWallet('wrong password')).rejects.toThrow('Wrong password');
  expect(me).toThrow('Unlock');
  await unlockWallet('test password');
  expect(savedRooms().map(r => r.secret)).toEqual([second.secret, room.secret]);
  const text = await makeBackup('backup password', await exportWallet());
  lockWallet();
  localStorage.clear();
  await protectWallet('backup password', await readBackup(text, 'backup password'));
  expect(me().address).toBe(address);
  expect(savedRooms()).toHaveLength(2);
});

async function roomFromAnotherTab() {
  device();
  await protectWallet(undefined, {key: `0x${'01'.repeat(32)}`, rooms: []});
  const empty = localStorage.getItem('hushsign.vault')!;
  const room = { secret: newSecret(), name: 'Signing room', trial: true, opened: true };
  await saveRoom(room);
  const updated = localStorage.getItem('hushsign.vault')!;
  localStorage.setItem('hushsign.vault', empty);
  await unlockWallet();
  localStorage.setItem('hushsign.vault', updated);
  expect(savedRooms()).toHaveLength(0);
  return room;
}

test('includes rooms added in another tab in backups', async () => {
  const room = await roomFromAnotherTab();
  expect((await exportWallet()).rooms).toEqual([room]);
});

test('keeps withdrawal links encrypted and separates different wallets on restore', async () => {
  const room = await roomFromAnotherTab();
  const tx = `0x${'ab'.repeat(32)}` as const;
  await saveWithdrawal({tx, kind:'Private withdrawal'});
  await saveRoom({...room, pending:[{kind:'sent',tx,hash:tx}]});
  expect(localStorage.getItem('hushsign.vault')).not.toContain(tx);
  await unlockWallet();
  expect(withdrawals()[0].tx).toBe(tx);
  expect(savedRooms()[0].pending?.[0].kind).toBe('sent');
  await protectWallet('backup password', {key:`0x${'02'.repeat(32)}`, rooms:[]});
  expect(savedRooms()).toEqual([]);
  expect(withdrawals()).toEqual([]);
});

test('restoring while unlocked preserves rooms saved by another tab', async () => {
  const room = await roomFromAnotherTab();
  await protectWallet('backup password', { key: `0x${'01'.repeat(32)}`, rooms: [] });
  expect(savedRooms()).toEqual([room]);
});

test('a later tab can post its receipt without losing the first one', async () => {
  const room = await roomFromAnotherTab();
  const first = {kind:'sent', tx:`0x${'ab'.repeat(32)}`, hash:`0x${'12'.repeat(32)}`} as const;
  const second = {...first, tx:`0x${'bc'.repeat(32)}`, hash:`0x${'34'.repeat(32)}`} as const;
  const before = localStorage.getItem('hushsign.vault')!;
  await saveRoom({...room, pending:[first]});
  const after = localStorage.getItem('hushsign.vault')!;
  localStorage.setItem('hushsign.vault', before);
  await unlockWallet();
  localStorage.setItem('hushsign.vault', after);
  await saveRoom({...room, pending:[second]});
  await markDelivered(room.secret, second);
  await unlockWallet();
  expect(savedRooms()[0].pending).toEqual([first]);
});

test('restoring the same room combines undelivered receipts without duplicating them', async () => {
  const room = await roomFromAnotherTab();
  const first = {kind:'sent', tx:`0x${'ab'.repeat(32)}`, hash:`0x${'12'.repeat(32)}`} as const;
  const second = {...first, tx:`0x${'bc'.repeat(32)}`, hash:`0x${'34'.repeat(32)}`} as const;
  await saveRoom({...room, pending:[first]});
  await protectWallet('backup password', {key:(await exportWallet()).key, rooms:[{...room, pending:[first, second]}]});
  expect(savedRooms()[0].pending).toEqual([first, second]);
  await markDelivered(room.secret, first);
  expect(savedRooms()[0].pending).toEqual([second]);
});

test('renaming a room from another tab preserves its opener and automated signer', async () => {
  const room = await roomFromAnotherTab();
  await saveRoom({ secret: room.secret, name: 'Safe' });
  await unlockWallet();
  expect(savedRooms()).toEqual([{ ...room, name: 'Safe' }]);
});

function device() {
  const rawId = new Uint8Array([1, 2, 3]).buffer;
  const result = crypto.getRandomValues(new Uint8Array(32));
  const create = vi.fn(async () => ({ rawId, getClientExtensionResults: () => ({prf: {enabled: true}}) }));
  const get = vi.fn(async () => ({ rawId, getClientExtensionResults: () => ({prf: {results: {first: result}}}) }));
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PublicKeyCredential', class {});
  vi.stubGlobal('navigator', {credentials: {create, get}});
  return { create, get, result };
}

test('requires the same verified passkey on reload and never replaces an existing vault silently', async () => {
  const { create, get, result } = device();
  await protectWallet();
  expect(create).toHaveBeenCalledWith(expect.objectContaining({publicKey: expect.objectContaining({
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  })}));
  expect(get).toHaveBeenCalledWith(expect.objectContaining({publicKey: expect.objectContaining({
    userVerification: 'required', allowCredentials: [expect.objectContaining({type: 'public-key'})],
  })}));
  const address = me().address;
  expect(walletState()).toBe('passkey');
  lockWallet();
  await expect(protectWallet('replacement')).rejects.toThrow('changed');
  await unlockWallet();
  expect(me().address).toBe(address);
  lockWallet();
  result.fill(0);
  await expect(unlockWallet()).rejects.toThrow('Could not open');
  expect(me).toThrow('Unlock');
});

test('cancellation and missing PRF leave the device untouched', async () => {
  const {create, get} = device();
  create.mockRejectedValueOnce(new DOMException('Cancelled', 'NotAllowedError'));
  await expect(protectWallet()).rejects.toThrow('Cancelled');
  get.mockResolvedValueOnce({ rawId: new Uint8Array([1,2,3]).buffer, getClientExtensionResults: () => ({} as never) });
  await expect(protectWallet()).rejects.toThrow('passkey');
  expect(localStorage.length).toBe(0);
  expect(me).toThrow('Unlock');
});

test('keeps a legacy wallet when encryption cannot be saved', async () => {
  const key = `0x${'01'.repeat(32)}`;
  localStorage.setItem('hushsign.key', key);
  const store = localStorage;
  vi.stubGlobal('localStorage', {
    getItem: store.getItem.bind(store),
    setItem() { throw new Error('Storage full'); },
  });
  await expect(protectWallet('test password')).rejects.toThrow('Storage full');
  expect(store.getItem('hushsign.key')).toBe(key);
  expect(me).toThrow('Unlock');
});

test('leaving setup cancels the pending wallet write', async () => {
  const controller = new AbortController();
  const pending = protectWallet('test password', undefined, controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(walletState()).toBe('new');
  expect(me).toThrow('Unlock');
});
