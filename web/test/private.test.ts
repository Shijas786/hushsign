import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, numberToHex, parseAbi, zeroAddress, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { BN254_SCALAR_MODULUS, EvmContextHashService, PoseidonHashService } from '@0xbow/privacy-pools-v2-sdk';
import { NATIVE, POOL, RELAY, relayFee, relayGasPrice, tooSmall } from '../src/core/pool';
import { coversGas, payoutAbi, relayAbi } from '../cosigner/fees';
import { BATCH, executeCall, paymentHash, readDeposit, safeAbi, USDT, type Payment } from '../src/core/safe';
import { pack, signPayment, unpack } from '../src/core/room';
import { readPayment } from '../src/core/verify';
import { decodeFunctionData } from 'viem';

const net = vi.hoisted(() => ({ down: false, answer: '0x' + '0'.repeat(64), relay: '', asked: 0, pool: undefined as object[] | undefined }));
vi.mock('../src/core/net', () => ({
  askChain: async (_: string, calls: unknown[]) => {
    if (net.down) throw new Error('Nym did not connect. Nothing was sent.');
    net.asked++;
    return calls.map(() => ({ result: net.answer }));
  },
  poolGet: async () => {
    if (!net.pool) throw new Error('Private payouts are offline.');
    return { items: net.pool };
  },
  newLine: () => ({ open: async () => {}, ask: async () => ({}), close: () => {} }),
  poolRelay: async () => {
    if (!net.relay) throw new Error('Private payouts are offline.');
    return { state: net.relay, tx: word(42) };
  },
  siteFile: async () => new Uint8Array([1]),
}));
const { approvedLeaves, isSetUp, makeNotes, notesMatch, poolClient, received, submitWithdrawal } = await import('../src/core/private');

const abi = parseAbi([
  'struct Proof { uint256[2] pA; uint256[2][2] pB; uint256[2] pC; uint256[4] pubSignals; }',
  'struct NoteData { bytes32 hint; bytes data; }',
  'function deposit(Proof proof, NoteData noteData, bytes aspCiphertext) payable',
]);
const via = async () => ({}) as never;
const person = () => privateKeyToAccount(generatePrivateKey());
const [a, b] = [person(), person()];
const word = (n: number) => numberToHex(n, { size: 32 });

/** A deposit with a real commitment. Only the pool contract checks the proof, so it is left empty. */
async function note(to: Address, value: bigint, token?: Address, seed = 1) {
  const h = await PoseidonHashService.create();
  const hash = (x: (Hex | bigint)[]) => BigInt(h.hash(x.map((v) => numberToHex(BigInt(v), { size: 32 }))));
  const [secret, deposit] = [word(seed), word(seed + 100)];
  const base = hash([hash([to, secret]), token ?? NATIVE, value, 0n]);
  const noteData = { hint: word(0), data: '0x12' as const };
  const context = BigInt(new EvmContextHashService().computeDepositContext(noteData)) % BN254_SCALAR_MODULUS;
  const data = encodeFunctionData({ abi, args: [
    { pA: [0n, 0n], pB: [[0n, 0n], [0n, 0n]], pC: [0n, 0n], pubSignals: [hash([base, hash([base, deposit])]), BigInt(token ?? NATIVE), value, context] },
    noteData, '0x34',
  ] });
  return { data, secret, deposit };
}
async function slip(token?: Address): Promise<Payment> {
  const pays = [{ to: a.address, value: '5' }, { to: b.address, value: '7' }];
  return { safe: a.address, to: BATCH, value: '12', nonce: 0, pays, ...(token && { token }), notes: [await note(a.address, 5n, token, 1), await note(b.address, 7n, token, 2)] };
}
const accepted = async (p: Payment) => Boolean(await unpack('r', await pack(a, 'r', { kind: 'propose', note: '', payment: p })));

let bnb: Payment;
let usdt: Payment;
beforeAll(async () => { [bnb, usdt] = [await slip(), await slip(USDT)]; });
beforeEach(() => { net.down = false; net.relay = ''; });

test('a private slip is accepted when each note is for the person and amount shown', async () => {
  for (const p of [bnb, usdt]) {
    expect(await accepted(p)).toBe(true);
    expect(await notesMatch(p)).toBe(true);
  }
});

test('a private slip with a changed person, amount, currency, order or secret is caught before signing', async () => {
  for (const p of [bnb, usdt]) {
    const [x, y] = p.pays!;
    const [m, n] = p.notes!;
    const changed: Payment[] = [
      { ...p, pays: [{ ...x, to: zeroAddress }, y] },
      { ...p, pays: [y, x] },
      { ...p, notes: [n, m] },
      { ...p, notes: [m, m] },
      { ...p, notes: [m, m], pays: [x, x], value: '10' },
      { ...p, value: '13' },
      { ...p, to: b.address },
      { ...p, pays: [{ ...x, value: '6' }, { ...y, value: '6' }] },
      { ...p, token: p.token ? undefined : USDT },
      { ...p, notes: [{ ...m, secret: word(9) }, n] },
      { ...p, notes: [{ ...m, deposit: word(9) }, n] },
      { ...p, notes: [m] },
      { ...p, notes: [] },
    ];
    for (const c of changed) expect(await notesMatch(c)).toBe(false);
  }
});

test('the discovery data must match the proof context, even with the right commitment', async () => {
  const [m, n] = bnb.notes!;
  const [proof, noteData, asp] = decodeFunctionData({ abi, data: m.data }).args;
  for (const [changed, encrypted] of [['0x13', asp], ['0x', asp], [noteData.data, '0x']] as const) {
    const data = encodeFunctionData({ abi, args: [proof, { ...noteData, data: changed }, encrypted] });
    expect(await notesMatch({ ...bnb, notes: [{ ...m, data }, n] })).toBe(false);
  }
});

test('a slip whose deposits do not add up, or are not deposits, is dropped', async () => {
  const [m, n] = bnb.notes!;
  for (const p of [
    { ...bnb, value: '13' }, { ...bnb, notes: [m] }, { ...bnb, notes: [n, m] }, { ...bnb, notes: [null, n] }, { ...bnb, token: USDT }, { ...bnb, to: a.address },
    { ...bnb, notes: [{ ...m, data: '0x1234' }, n] }, { ...bnb, notes: [{ ...m, data: `${m.data}00` }, n] },
  ]) expect(await accepted(p as Payment)).toBe(false);
});

test('a private payroll reads back from its transaction with the amounts but not the people', async () => {
  for (const p of [bnb, usdt]) {
    const sigs = await Promise.all([a, b].map(async (x) => ({ by: x.address, sig: await signPayment(x, p) })));
    const { data } = executeCall(p, sigs);
    const [to, value, inner, operation] = decodeFunctionData({ abi: safeAbi, data: data! }).args as unknown as [Address, bigint, Hex, number];
    const found = readPayment(to, value, inner, operation)!;
    expect(found).toMatchObject({ value: '12', pays: [{ to: zeroAddress, value: '5' }, { to: zeroAddress, value: '7' }] });
    expect(found.token).toBe(p.token);
    expect(paymentHash({ ...found, safe: p.safe, nonce: 0 })).toBe(paymentHash(p));
    for (const x of [a, b]) expect(inner.toLowerCase()).not.toContain(x.address.slice(2).toLowerCase());
    expect(readPayment(to, value, `${inner}00`, operation)).toBeNull();
  }
  expect(readDeposit('0x1234')).toBeNull();
});

test('someone who has not turned on private pay is named, and no note is made', async () => {
  net.answer = word(0);
  await expect(makeNotes(a, [{ to: b.address, value: '1', name: 'Ben' }])).rejects.toThrow('Ben can’t be paid privately yet');
});

test('if the pool service or Nym is down, private pay stops', async () => {
  net.answer = word(1);
  await expect(makeNotes(a, [{ to: b.address, value: '1' }])).rejects.toThrow('minimum withdrawal fee');
  await expect(makeNotes(a, [{ to: b.address, value: '1000000000000000' }])).rejects.toThrow('offline');
  await expect(received(a)).rejects.toThrow('offline');
  net.down = true;
  await expect(isSetUp(a.address)).rejects.toThrow('Nothing was sent');
});

test('the relayer takes 0.1% plus gas', () => {
  expect(relayFee(10n ** 18n, 0n)).toBe(10n ** 15n);
  expect(relayGasPrice(50_000_000n)).toBe(100_000_000n);
  expect(relayGasPrice(125_000_000n)).toBe(125_000_000n);
  expect(relayFee(0n, 10n ** 8n)).toBe(10n ** 14n);
  expect(relayFee(3n * 10n ** 15n, 10n ** 8n, USDT)).toBe(1303000000000000n);
  expect(tooSmall(100n, 90n)).toBe(false);
  expect(tooSmall(100n, 91n)).toBe(true);
  expect(tooSmall(100n, 100n)).toBe(true);
});

test('stale and unavailable approval roots never count as approval', async () => {
  net.answer = word(42);
  await expect(approvedLeaves()).rejects.toThrow('out of date');
  net.down = true;
  await expect(approvedLeaves()).rejects.toThrow('Nothing was sent');
});

test('only a current fee in the right asset, paid to the submitting relayer, can pass', () => {
  const price = relayGasPrice(0n);
  const value = 10n ** 18n;
  for (const asset of [NATIVE, USDT]) {
    const quote = relayFee(value, price, asset === USDT ? USDT : undefined);
    const call = (fee = quote, processor = RELAY, to = zeroAddress as Address, token = asset, gift = 0n) =>
      encodeFunctionData({ abi: relayAbi, args: [
        { pA: [0n, 0n], pB: [[0n, 0n], [0n, 0n]], pC: [0n, 0n], pubSignals: [[], [], [], [], [], [value], [BigInt(token)]] },
        { processor, data: encodeAbiParameters(payoutAbi, [b.address, to, fee, gift]) }, [],
      ] });
    expect(coversGas(call(), price, a.address)).toBe(true);
    expect(coversGas(call(quote, RELAY, a.address), price, a.address)).toBe(true);
    const at = (gas: bigint) => relayFee(value, gas, asset === USDT ? USDT : undefined);
    expect(coversGas(call(), price * 3n / 2n, a.address)).toBe(true);
    expect(coversGas(call(), price * 2n, a.address)).toBe(false);
    expect(coversGas(call(at(price * 3n / 2n)), price, a.address)).toBe(true);
    for (const invalid of [call(quote - 1n), call(at(price * 2n)), call(quote, b.address), call(quote, RELAY, b.address),
      call(quote, RELAY, zeroAddress, b.address), call(quote, RELAY, zeroAddress, asset, 1n)]) {
      expect(coversGas(invalid, price, a.address)).toBe(false);
    }
  }
});

test('reports a missing relay, stale fee, refused proof or reverted withdrawal without a success receipt', async () => {
  for (const [state, reason] of [['', 'offline'], ['fee', 'fee changed'], ['refused', 'pool refused'], ['failed', 'Chain rejected'], ['busy', 'limit']]) {
    net.relay = state;
    await expect(submitWithdrawal('0xab', via)).rejects.toThrow(reason);
  }
});

test('a relay success message cannot override a reverted, substituted or misdirected transaction', async () => {
  const chain = await import('../src/core/chain');
  net.relay = 'done';
  const [tx, receipt] = [vi.fn(), vi.fn()];
  const line = vi.spyOn(chain, 'clientVia').mockReturnValue({ getTransaction: tx, getTransactionReceipt: receipt } as never);
  try {
    for (const [to, input, status] of [[RELAY, '0xab', 'reverted'], [a.address, '0xab', 'success'], [RELAY, '0xcd', 'success']] as const) {
      tx.mockResolvedValueOnce({ to, input } as never);
      receipt.mockResolvedValueOnce({ status } as never);
      await expect(submitWithdrawal('0xab', via)).rejects.toThrow('receipt does not match');
    }
  } finally {
    line.mockRestore();
  }
});

test('looking up a note never tells the service which note it is', async () => {
  const events = parseAbi([
    'event Transacted(uint256[] outputCommitments, uint256[] nullifierHashes, address indexed asset, uint256 withdrawnValue, address indexed caller)',
    'function commitments(uint256) view returns (uint256)', 'function spentNullifiers(uint256) view returns (uint256)',
  ]);
  const log = {
    address: POOL, blockNumber: '0x1', blockTimestamp: '0x64', logIndex: '0x0', transactionHash: word(1),
    topics: encodeEventTopics({ abi: events, eventName: 'Transacted', args: { asset: a.address, caller: b.address } }),
    data: encodeAbiParameters([{ type: 'uint256[]' }, { type: 'uint256[]' }, { type: 'uint256' }], [[7n], [8n], 5n]),
  };
  net.pool = [{ seq: 1, id: 'log', data: JSON.stringify(log) }];
  net.answer = word(0);
  await received(a).catch(() => {});
  net.asked = 0;
  const read = (functionName: 'commitments' | 'spentNullifiers', n: bigint) => poolClient.readContract({ address: POOL, abi: events, functionName, args: [n] });
  expect(await Promise.all([read('commitments', 7n), read('spentNullifiers', 8n), read('commitments', 8n), read('spentNullifiers', 7n)])).toEqual([100n, 100n, 0n, 0n]);
  expect(net.asked).toBe(0);
});
