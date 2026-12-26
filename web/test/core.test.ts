import { expect, test, vi } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { newSecret, open, roomKeys, seal } from '../src/core/seal';
import { buildRoom, nextNonce, pack, signPayment, slipStatus, unpack } from '../src/core/room';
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
  expect(slipStatus(one.slips[0], safe, one.slips)).toMatchObject({ state: 'waiting', valid: [{ by: a.address }] });
  const two = await buildRoom([await sign(b), await sign(a), propose]);
  expect(slipStatus(two.slips[0], safe, two.slips).state).toBe('ready');
  expect(slipStatus(two.slips[0], { ...safe, nonce: 5 }, two.slips).state).toBe('closed');
});

test('a signature for a changed amount is ignored', async () => {
  const sig = await signPayment(a, { ...payment, value: '1' });
  const room = await buildRoom([
    { by: a.address, at: 1, entry: { kind: 'propose', payment, note: '' } },
    { by: a.address, at: 1, entry: { kind: 'sign', hash: paymentHash(payment), sig } },
  ]);
  expect(room.slips[0].sigs).toHaveLength(0);
  expect(room.slips[0].invalid).toBe(true);
});

const propose = (by: typeof a, p: Payment) => ({ by: by.address, at: 1, entry: { kind: 'propose' as const, payment: p, note: '' } });

test('malformed entries are dropped even when signed', async () => {
  const bad = [null, { kind: 'propose' }, { kind: 'sign', hash: 1 }, { kind: 'propose', note: '', payment: { ...payment, value: 'x' } }];
  for (const entry of bad) expect(await unpack('r', await pack(a, 'r', entry as never))).toBeNull();
});

test('one payment holds each number, and a refused one frees it', async () => {
  const later = { ...payment, value: '2' };
  const queued = { ...payment, nonce: 5 };
  const entries = [propose(a, payment), propose(b, later), propose(a, queued)];
  const room = await buildRoom(entries);
  expect(room.slips.map((s) => slipStatus(s, safe, room.slips).state)).toEqual(['waiting', 'replaced', 'queued']);
  expect(nextNonce(safe, room.slips)).toBe(6);
  const no = await buildRoom([propose(a, payment), propose(a, queued), { by: b.address, at: 2, entry: { kind: 'refuse', hash: paymentHash(payment) } }]);
  expect(slipStatus(no.slips[0], safe, no.slips).state).toBe('refused');
  expect(nextNonce(safe, no.slips)).toBe(4);
});

test('a slip from someone who is not an owner cannot hold a number', async () => {
  const room = await buildRoom([propose(stranger, payment)]);
  expect(slipStatus(room.slips[0], safe, room.slips).state).toBe('replaced');
  expect(nextNonce(safe, room.slips)).toBe(4);
});

const refuse = (by: typeof a, p: Payment) => ({ by: by.address, at: 2, entry: { kind: 'refuse' as const, hash: paymentHash(p) } });

test('a slip that lost its number never comes back, so its new copy cannot be paid twice', async () => {
  const lost = { ...payment, value: '2' };
  const room = await buildRoom([propose(a, payment), propose(b, lost), propose(b, { ...lost, nonce: 5 }), refuse(a, payment)]);
  expect(room.slips.map((s) => slipStatus(s, safe, room.slips).state)).toEqual(['refused', 'replaced', 'queued']);
  expect(nextNonce(safe, room.slips)).toBe(4);
});

test('a refused payment can be proposed again unchanged', async () => {
  const room = await buildRoom([propose(a, payment), refuse(b, payment), propose(a, payment)]);
  expect(room.slips).toHaveLength(1);
  expect(slipStatus(room.slips[0], safe, room.slips)).toMatchObject({ state: 'waiting', refused: [] });
});

test('the opener keeps the room even if someone else joins first', async () => {
  const join = (by: typeof a) => ({ by: by.address, at: 1, entry: { kind: 'join' as const, name: 'x' } });
  const link = (by: typeof a, s: string) => ({ by: by.address, at: 1, entry: { kind: 'safe' as const, safe: s as `0x${string}` } });
  const mine = payment.safe;
  const room = await buildRoom([{ by: a.address, at: 1, entry: { kind: 'open' } }, join(b), link(b, stranger.address), join(a), link(a, mine)]);
  expect(room.opener).toBe(a.address);
  expect(room.safes).toEqual([mine]);
});

test('a paid stamp requires an exact success event from a genuine Safe at the payment block', async () => {
  const { encodeAbiParameters, encodeEventTopics } = await import('viem');
  const { client } = await import('../src/core/chain');
  const safeModule = await import('../src/core/safe');
  const { confirmsSlip } = await import('../src/core/verify');
  const hash = paymentHash(payment);
  const tx = paymentHash({ ...payment, nonce: 2 });
  const code = vi.spyOn(client, 'getCode').mockResolvedValue('0x1234');
  const storage = vi.spyOn(client, 'getStorageAt').mockResolvedValue('0x');
  vi.spyOn(client, 'getTransactionReceipt').mockResolvedValue({
    blockNumber: 42n,
    status: 'success',
    logs: [{
      address: payment.safe,
      topics: encodeEventTopics({ abi: safeModule.safeAbi, eventName: 'ExecutionSuccess', args: { txHash: hash } }),
      data: encodeAbiParameters([{type:'uint256'}], [0n]),
    }],
  } as never);
  try {
    expect(await confirmsSlip(tx, payment.safe, hash)).toBe(false);
    expect(code).toHaveBeenCalledWith({address: payment.safe, blockNumber: 42n});
    expect(storage).toHaveBeenCalledWith({address: payment.safe, blockNumber: 42n, slot: '0x0'});
    vi.spyOn(safeModule, 'isRealSafe').mockReturnValue(true);
    expect(await confirmsSlip(tx, payment.safe, hash)).toBe(true);
    expect(await confirmsSlip(tx, stranger.address, hash)).toBe(false);
    expect(await confirmsSlip(tx, payment.safe, paymentHash({...payment, nonce: 3}))).toBe(false);
  } finally { vi.restoreAllMocks(); }
});
