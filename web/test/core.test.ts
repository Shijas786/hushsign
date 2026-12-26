import { expect, test } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { newSecret, open, roomKeys, seal } from '../src/core/seal';
import { buildRoom, pack, signPayment, slipStatus, unpack } from '../src/core/room';
import { paymentHash, type Payment } from '../src/core/safe';

const person = () => privateKeyToAccount(generatePrivateKey());
const [a, b, stranger] = [person(), person(), person()];
const payment: Payment = { safe: a.address, to: b.address, value: '1000', nonce: 4 };
const safe = { owners: [a.address, b.address], threshold: 2, nonce: 4, balance: 0n };

test('only the invite secret opens a sealed message', async () => {
  const room = await roomKeys(newSecret());
  const sealed = await seal(room, 'pay the designer');
  expect(await open(room, sealed)).toBe('pay the designer');
  await expect(open(await roomKeys(newSecret()), sealed)).rejects.toThrow();
  expect((await seal(room, 'x')).length).toBe((await seal(room, 'x'.repeat(400))).length);
});

test('an entry cannot be altered or replayed into another room', async () => {
  const text = await pack(a, 'room1', { kind: 'join', name: 'Ana' });
  expect((await unpack('room1', text))?.by).toBe(a.address);
  expect(await unpack('room2', text)).toBeNull();
  expect(await unpack('room1', text.replace('Ana', 'Bob'))).toBeNull();
});

test('signatures count in any order, once each, and only from owners', async () => {
  const hash = paymentHash(payment);
  const sign = async (p: typeof a) => ({ by: p.address, at: 1, entry: { kind: 'sign' as const, hash, sig: await signPayment(p, payment) } });
  const propose = { by: a.address, at: 1, entry: { kind: 'propose' as const, payment, note: '' } };
  const one = await buildRoom([await sign(a), await sign(a), await sign(stranger), propose]);
  expect(slipStatus(one.slips[0], safe)).toMatchObject({ state: 'waiting', valid: [{ by: a.address }] });
  const two = await buildRoom([await sign(b), await sign(a), propose]);
  expect(slipStatus(two.slips[0], safe).state).toBe('ready');
  expect(slipStatus(two.slips[0], { ...safe, nonce: 5 }).state).toBe('closed');
});

test('a signature for a changed amount is ignored', async () => {
  const sig = await signPayment(a, { ...payment, value: '1' });
  const room = await buildRoom([
    { by: a.address, at: 1, entry: { kind: 'propose', payment, note: '' } },
    { by: a.address, at: 1, entry: { kind: 'sign', hash: paymentHash(payment), sig } },
  ]);
  expect(room.slips[0].sigs).toHaveLength(0);
});
