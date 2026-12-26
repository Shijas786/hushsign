import { expect, test, vi } from 'vitest';
import { decodeFunctionData, size } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { newSecret, open, roomKeys, seal } from '../src/core/seal';
import { buildRoom, nextNonce, pack, signPayment, slipStatus, todo, unpack } from '../src/core/room';
import { makeBackup, readBackup } from '../src/core/backup';
import { readPayment } from '../src/core/verify';
import { readList } from '../src/core/list';
import { executeCall, MAX_PAYEES, paymentHash, paying, readBatch, safeAbi, USDT, type Payment } from '../src/core/safe';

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

const payees = [{ to: a.address, value: '5', name: 'Ana' }, { to: b.address, value: '7' }];
const payroll: Payment = { safe: a.address, nonce: 4, ...paying(payees) };

test('a payroll call pays exactly the people on the list', () => {
  const { args } = decodeFunctionData({ abi: safeAbi, data: executeCall(payroll, [{ by: a.address, sig: '0x12' }]).data });
  expect(args![3]).toBe(1);
  expect(readBatch(args![2] as `0x${string}`)).toEqual({ pays: payees.map(({ to, value }) => ({ to, value })) });
  expect(paymentHash({ ...payroll, pays: [payees[1], payees[0]] })).not.toBe(paymentHash(payroll));
  expect(readBatch('0x1234')).toBeNull();
});

test('a payroll whose total or destination does not match its list is dropped', async () => {
  const send = async (p: Payment) => unpack('r', await pack(a, 'r', { kind: 'propose', note: '', payment: p }));
  expect(await send(payroll)).not.toBeNull();
  expect(await send({ ...payroll, value: '1' })).toBeNull();
  expect(await send({ ...payroll, to: b.address })).toBeNull();
  expect(await send({ ...payroll, pays: [] })).toBeNull();
});

test('the longest payroll fits in one mailbox message', async () => {
  const list = Array.from({ length: MAX_PAYEES }, () => ({ to: person().address, value: '123456789012345678901', name: '名'.repeat(24) }));
  const keys = await roomKeys(newSecret());
  const text = await pack(a, keys.id, { kind: 'propose', note: '名'.repeat(280), payment: { ...payroll, ...paying(list) } });
  expect((await seal(keys, text)).length).toBeLessThanOrEqual(8 * 1024);
});

test('the longest payroll with four signatures is small enough for free gas', () => {
  const list = Array.from({ length: MAX_PAYEES }, () => ({ to: person().address, value: '1' }));
  const sigs = Array.from({ length: 4 }, () => ({ by: person().address, sig: `0x${'11'.repeat(65)}` as const }));
  const envelope = 120;
  expect(size(executeCall({ ...payroll, ...paying(list) }, sigs).data) + envelope).toBeLessThanOrEqual(2048);
});

test('a pasted list is read without guessing amounts', () => {
  const [x, y] = [a.address, b.address];
  expect(readList(`Name,Address,Amount\nAna,${x},0.5\n${y}\t2\tBen`)).toEqual([
    { name: 'Ana', to: x, amount: '0.5' }, { name: 'Ben', to: y, amount: '2' }]);
  expect(readList(`Ana, ${x}, 1,000`)![0].amount).toBe('');
  for (const line of [`Ana,${x},-0,01`, `Ana,${x},0,01`, `${x},1,000`, `Ana\t${x}\t0,01`, `Ana\t${x}\t-5`]) {
    expect(readList(line)![0].amount).toBe('');
  }
  expect(readList(x)).toBeNull();
});

test('a pasted row with a missing or short address is kept, so nobody is left out', () => {
  expect(readList(`Ana,${a.address},1\nBen,,2\nLena,0x1234,3`)).toEqual([
    { name: 'Ana', to: a.address, amount: '1' }, { name: 'Ben', to: '', amount: '2' }, { name: 'Lena', to: '0x1234', amount: '3' }]);
});

const read = (p: Payment) => {
  const { args } = decodeFunctionData({ abi: safeAbi, data: executeCall(p, [{ by: a.address, sig: '0x12' }]).data });
  return readPayment(...(args!.slice(0, 4) as Parameters<typeof readPayment>));
};

test('every kind of payment reads back from its transaction as it was signed', () => {
  for (const token of [undefined, USDT]) {
    for (const list of [payees.slice(0, 1), payees]) {
      const p: Payment = { safe: a.address, nonce: 4, ...paying(list, token) };
      const back = read(p)!;
      expect(back.token).toBe(token);
      expect(back.value).toBe(p.value);
      expect(paymentHash({ ...back, safe: p.safe, nonce: p.nonce })).toBe(paymentHash(p));
    }
  }
  const usdt: Payment = { safe: a.address, nonce: 4, ...paying(payees.slice(0, 1), USDT) };
  expect(paymentHash(usdt)).not.toBe(paymentHash({ ...usdt, token: undefined }));
});

test('a call to another token, or one that also does something else, is not a payment', () => {
  const { args } = decodeFunctionData({ abi: safeAbi, data: executeCall(
    { safe: a.address, nonce: 4, ...paying(payees.slice(0, 1), USDT) }, [{ by: a.address, sig: '0x12' }]).data });
  const data = args![2] as `0x${string}`;
  expect(readPayment(USDT, 0n, data, 0)).not.toBeNull();
  expect(readPayment(b.address, 0n, data, 0)).toBeNull();
  expect(readPayment(USDT, 1n, data, 0)).toBeNull();
  expect(readPayment(USDT, 0n, data, 1)).toBeNull();
  expect(readPayment(USDT, 0n, `${data}00`, 0)).toBeNull();
  expect(readPayment(USDT, 0n, data.replace('0xa9059cbb', '0x095ea7b3') as `0x${string}`, 0)).toBeNull();
});

test('a request in an unknown token is dropped', async () => {
  const send = (token: unknown) => pack(a, 'r', { kind: 'propose', note: '', payment: { ...payment, token } as Payment }).then((t) => unpack('r', t));
  expect(await send(USDT)).not.toBeNull();
  expect(await send(b.address)).toBeNull();
  expect(await send(null)).toBeNull();
});

test('a slip waits only for owners who can still act on it', async () => {
  const hash = paymentHash(payment);
  const base = [
    { by: a.address, at: 1, entry: { kind: 'propose', payment, note: '' } as const },
    { by: a.address, at: 2, entry: { kind: 'sign', hash, sig: await signPayment(a, payment) } as const },
  ];
  const room = await buildRoom(base);
  const next = (r: typeof room, who: typeof a) => todo(r.slips[0], safe, r.slips, who.address);
  expect([next(room, a), next(room, b), next(room, stranger)]).toEqual([undefined, 'sign', undefined]);
  const full = await buildRoom([...base, { by: b.address, at: 3, entry: { kind: 'sign', hash, sig: await signPayment(b, payment) } }]);
  expect(next(full, b)).toBe('send');
});

test('a backup opens only with its password', async () => {
  const wallet = { key: generatePrivateKey(), rooms: [{ secret: newSecret(), name: 'Team' }] };
  const file = await makeBackup('correct horse', wallet);
  expect(file).not.toContain(wallet.key.slice(2));
  expect(file).not.toContain(wallet.rooms[0].secret);
  expect(await readBackup(file, 'correct horse')).toEqual(wallet);
  await expect(readBackup(file, 'wrong horse')).rejects.toThrow('Wrong password');
  await expect(readBackup('{}', 'x')).rejects.toThrow('not a Hushsign backup');
});
