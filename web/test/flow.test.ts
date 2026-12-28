// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, erc20Abi, getAddress, hashTypedData, keccak256, parseAbi,
  parseTransaction, recoverAddress, recoverTransactionAddress, slice, toHex, type Address, type Hex,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { BATCH, readBatch, readTransfer, safeAbi, safeTypedData, USDT } from '../src/core/safe';
import { newSecret } from '../src/core/seal';
import { lockWallet, protectWallet, savedRooms, saveRoom } from '../src/core/local';
import { slipStatus } from '../src/core/room';
import { checkRoom, useRoom } from '../src/useRoom';

/** The mailbox: it keeps sealed messages in order and knows nothing about them. */
const box: { room: string; data: string }[] = [];
let mailDown = false;
const factoryAbi = parseAbi([
  'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address)',
  'event ProxyCreation(address indexed proxy, address singleton)',
]);

type Safe = { owners: Address[]; threshold: bigint; nonce: bigint };
const safes = new Map<Address, Safe>();
const bnb = new Map<Address, bigint>();
const usdt = new Map<Address, bigint>();
const receipts = new Map<Hex, object>();
const move = (coins: Map<Address, bigint>, from: Address, to: Address, value: bigint) => {
  if ((coins.get(from) ?? 0n) < value) throw new Error('balance too low');
  coins.set(from, coins.get(from)! - value);
  coins.set(to, (coins.get(to) ?? 0n) + value);
};

/** Follows the Safe contract: owners' signatures in ascending order over the exact transaction and number. */
async function execute(address: Address, data: Hex) {
  const safe = safes.get(address)!;
  const { functionName, args } = decodeFunctionData({ abi: safeAbi, data });
  if (functionName !== 'execTransaction') throw new Error('unexpected call');
  const [to, value, inner, operation] = args;
  const typed = safeTypedData({ safe: address, to, value: '0', nonce: 0 });
  const hash = hashTypedData({ ...typed, message: { ...typed.message, to, value, data: inner, operation, nonce: safe.nonce } } as never);
  let last = 0n;
  for (let i = 0; i < Number(safe.threshold); i++) {
    const who = await recoverAddress({ hash, signature: slice(args[9], i * 65, i * 65 + 65, { strict: true }) });
    if (!safe.owners.includes(who) || BigInt(who) <= last) throw new Error('GS026');
    last = BigInt(who);
  }
  safe.nonce++;
  if (operation === 1) {
    if (to !== BATCH) throw new Error('unexpected delegate call');
    const { pays, token } = readBatch(inner)!;
    for (const p of pays) move(token ? usdt : bnb, address, p.to, BigInt(p.value));
  } else if (to === USDT) {
    const p = readTransfer(inner)!;
    move(usdt, address, p.to, BigInt(p.value));
  } else move(bnb, address, to, value);
  return [{ address, topics: encodeEventTopics({ abi: safeAbi, eventName: 'ExecutionSuccess', args: { txHash: hash } }), data: toHex(0, { size: 32 }) }];
}

function create(factory: Address, data: Hex) {
  const { args } = decodeFunctionData({ abi: factoryAbi, data });
  const setup = decodeFunctionData({ abi: safeAbi, data: args![1] as Hex });
  const [owners, threshold] = setup.args as unknown as [Address[], bigint];
  const address = getAddress(slice(keccak256(data), 12));
  safes.set(address, { owners, threshold, nonce: 0n });
  return [{ address: factory, topics: encodeEventTopics({ abi: factoryAbi, eventName: 'ProxyCreation', args: { proxy: address } }),
    data: encodeAbiParameters([{ type: 'address' }], [args![0] as Address]) }];
}

function read(to: Address, data: Hex) {
  if (to === USDT) {
    const { args } = decodeFunctionData({ abi: erc20Abi, data });
    return encodeFunctionResult({ abi: erc20Abi, functionName: 'balanceOf', result: usdt.get(args![0] as Address) ?? 0n });
  }
  const safe = safes.get(to)!;
  const { functionName } = decodeFunctionData({ abi: safeAbi, data });
  const result = functionName === 'getOwners' ? safe.owners : functionName === 'getThreshold' ? safe.threshold : safe.nonce;
  return encodeFunctionResult({ abi: safeAbi, functionName: functionName as 'nonce', result: result as bigint });
}

async function node(method: string, params: never[]): Promise<unknown> {
  switch (method) {
    case 'eth_call': return read(getAddress((params[0] as { to: string }).to), (params[0] as { data: Hex }).data);
    case 'eth_getBalance': return toHex(bnb.get(getAddress(params[0])) ?? 0n);
    case 'eth_getTransactionCount': return '0x0';
    case 'eth_gasPrice': case 'eth_estimateGas': return '0x186a0';
    case 'pm_isSponsorable': return { sponsorable: true };
    case 'pm_sendRawTransaction': {
      const raw = params[0] as Hex;
      const tx = parseTransaction(raw);
      const to = getAddress(tx.to!);
      const logs = safes.has(to) ? await execute(to, tx.data!) : create(to, tx.data!);
      const shape = { blockNumber: '0x1', blockHash: keccak256('0x01'), transactionIndex: '0x0', logIndex: '0x0', transactionHash: keccak256(raw) };
      receipts.set(keccak256(raw), { ...shape, status: '0x1', type: '0x0', from: await recoverTransactionAddress({ serializedTransaction: raw as never }), logs: logs.map((l) => ({ ...shape, ...l })) });
      return keccak256(raw);
    }
    case 'eth_getTransactionReceipt': return receipts.get(params[0]) ?? null;
    default: throw new Error(method);
  }
}

vi.mock('../src/core/net', () => ({
  mailPut: async (room: string, data: string) => {
    if (mailDown) throw new Error('Hushsign did not answer through Nym. Nothing was sent another way.');
    box.push({ room, data });
  },
  mailGet: async (room: string, after: number) => ({
    items: box.map((m, i) => ({ ...m, seq: i + 1 })).filter((m) => m.room === room && m.seq > after),
  }),
  askChain: (_: string, calls: { method: string; params: never[] }[]) => Promise.all(calls.map(async ({ method, params }) => {
    try { return { result: await node(method, params) }; } catch (e) { return { error: { code: -32000, message: (e as Error).message } }; }
  })),
}));

type Model = ReturnType<typeof useRoom>;
const pages: (() => void)[] = [];

/** Opens the room as one signer, with that person's own key in browser storage. */
async function openAs(secret: string, opened = false) {
  const key = generatePrivateKey();
  lockWallet();
  localStorage.clear();
  await protectWallet('test password', { key, rooms: [{ secret, name: '', opened }] });
  const seen = {} as { r: Model };
  const Page = () => { seen.r = useRoom(secret); return null; };
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(createElement(Page)));
  pages.push(() => root.unmount());
  await until(() => seen.r.loaded && (!opened || !!seen.r.room.opener));
  return { seen, address: privateKeyToAccount(key).address, do: async <T,>(f: (r: Model) => Promise<T>) => {
    let out: Promise<T>;
    await act(async () => { out = run(f(seen.r)); await out.catch(() => {}); });
    return out!;
  } };
}
const tick = async () => {
  await new Promise((r) => setImmediate(r));
  vi.advanceTimersByTime(100);
};
async function run<T>(p: Promise<T>) {
  let ended = false;
  p.catch(() => {}).finally(() => { ended = true; });
  while (!ended) await tick();
  return p;
}
async function until(ok: () => boolean) {
  for (let i = 0; i < 2000 && !ok(); i++) await act(tick);
  expect(ok()).toBe(true);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  box.length = 0;
  mailDown = false;
  for (const m of [safes, bnb, usdt, receipts]) m.clear();
});
afterEach(async () => {
  await act(async () => pages.splice(0).forEach((close) => close()));
  for (let i = 0; i < 20; i++) await tick();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const person = () => privateKeyToAccount(generatePrivateKey()).address;

async function team() {
  const secret = newSecret();
  const ana = await openAs(secret, true);
  const ben = await openAs(secret);
  await ana.do((r) => r.join('Ana'));
  await ben.do((r) => r.join('Ben'));
  await until(() => ana.seen.r.room.members.length === 2);
  const safe = await ana.do((r) => r.createSafe(2));
  await until(() => !!ana.seen.r.safe && !!ben.seen.r.safe);
  return { ana, ben, safe, secret };
}
const last = (p: { seen: { r: Model } }) => p.seen.r.room.slips.at(-1)!;
const state = (p: { seen: { r: Model } }) => slipStatus(last(p), p.seen.r.safe!, p.seen.r.room.slips).state;

test('inbox only reads open requests for this owner and checks the saved Safe', async () => {
  const { ana, ben, safe, secret } = await team();
  usdt.set(safe, 100n);
  await ana.do(r => r.propose([{to:person(), value:'23'}], '', undefined, USDT));
  await ana.do(r => r.sign(last(ana)));
  const before = box.length;
  const scan = (address: Address, expected = safe) => ana.do(() => checkRoom(secret, expected, address, new AbortController().signal));
  expect(await scan(ben.address)).toEqual([{hash:last(ana).hash, nonce:0, currency:'USDT', value:'23', signed:1, threshold:2}]);
  expect(await scan(ana.address)).toEqual([]);
  expect(await scan(person())).toEqual([]);
  await expect(scan(ben.address,person())).rejects.toThrow('Room unavailable');
  expect(box).toHaveLength(before);
  await ben.do(r => r.refuse(last(ana)));
  expect(await scan(ben.address)).toEqual([]);
});

test('two people open a room, create a Safe and pay a payroll in each currency', async () => {
  const { ana, ben, safe } = await team();
  expect(new Set(safes.get(safe)!.owners)).toEqual(new Set([ana.address, ben.address]));

  for (const token of [undefined, USDT]) {
    const coins = token ? usdt : bnb;
    const people = [{ to: person(), value: '5', name: 'Marco' }, { to: person(), value: '7' }, { to: person(), value: '9' }];
    await expect(ana.do((r) => r.propose(people, 'December', undefined, token))).rejects.toThrow('Not enough');
    coins.set(safe, 100n);
    const count = ben.seen.r.room.slips.length;
    await ana.do((r) => r.propose(people, 'December', undefined, token));
    await until(() => ben.seen.r.room.slips.length > count);
    expect(last(ben)).toMatchObject({ note: 'December' });

    await ana.do((r) => r.sign(last(ana)));
    await expect(ana.do((r) => r.pay(last(ana)))).rejects.toThrow('not ready');
    expect(coins.get(safe)).toBe(100n);

    await until(() => last(ben).sigs.length === 1);
    await ben.do((r) => r.sign(last(ben)));
    await ben.do((r) => r.pay(last(ben)));
    expect(people.map((p) => coins.get(p.to))).toEqual([5n, 7n, 9n]);
    expect(coins.get(safe)).toBe(79n);

    await until(() => last(ana).sent.length === 1);
    await expect(ana.do((r) => r.pay(last(ana)))).rejects.toThrow('not ready');
    expect(coins.get(safe)).toBe(79n);
  }
});

test('does not sign a stale request after another owner has refused it', async () => {
  const { ana, ben, safe } = await team();
  bnb.set(safe, 100n);
  await ana.do(r => r.propose([{to:person(),value:'5'}], ''));
  await until(() => !!last(ben));
  const old = last(ben);
  await ana.do(r => r.refuse(last(ana)));
  await expect(ben.do(r => r.sign(old))).rejects.toThrow('no longer awaiting');
  expect(last(ben).sigs).toHaveLength(0);
});

test('a conflicting Safe can be dismissed without replacing the room Safe', async () => {
  const secret = newSecret();
  const ana = await openAs(secret, true);
  await ana.do(r => r.join('Ana'));
  const other = person();
  await ana.do(() => saveRoom({secret, name:'Payroll', pending:[{kind:'safe', safe:other}]}));
  const safe = await ana.do(r => r.createSafe(1));
  expect(ana.seen.r.pending).toEqual({kind:'safe', safe:other});
  await expect(ana.do(r => r.sync())).rejects.toThrow('another Safe');
  await ana.do(r => r.dismissConflict!());
  expect(savedRooms()[0].pending).toBeUndefined();
  expect(ana.seen.r.pending).toBeUndefined();
  expect(ana.seen.r.address).toBe(safe);
  expect(ana.seen.r.room.safes).toEqual([safe]);
});

test('retries only the room update when delivery fails after chain confirmation', async () => {
  const { ana, ben, safe } = await team();
  bnb.set(safe, 100n);
  const to = person();
  await ana.do(r => r.propose([{to,value:'5'}], ''));
  await ana.do(r => r.sign(last(ana)));
  await until(() => last(ben)?.sigs.length === 1);
  await ben.do(r => r.sign(last(ben)));
  mailDown = true;
  const tx = await ben.do(r => r.pay(last(ben)));
  expect(ben.seen.r.pending).toMatchObject({kind:'sent',tx});
  expect(bnb.get(to)).toBe(5n);
  await expect(ben.do(r => r.pay(last(ben)))).rejects.toThrow('Sync');
  mailDown = false;
  await ben.do(r => r.sync());
  expect(ben.seen.r.pending).toBeUndefined();
  expect(bnb.get(to)).toBe(5n);
  await until(() => last(ana).sent.includes(tx));
});

test('the mailbox never holds a readable name, note or address', async () => {
  const { ana, safe } = await team();
  bnb.set(safe, 10n);
  const to = person();
  await ana.do((r) => r.propose([{ to, value: '5' }], 'Logo design'));
  const stored = box.map((m) => m.data + atob(m.data.replace(/-/g, '+').replace(/_/g, '/'))).join();
  for (const word of ['Ana', 'Logo design', to, safe, ana.address]) expect(stored).not.toContain(word);
});

test('if Nym drops while signing, nothing is signed until the person tries again', async () => {
  const { ana, ben, safe } = await team();
  bnb.set(safe, 10n);
  await ana.do((r) => r.propose([{ to: person(), value: '5' }], ''));
  await until(() => ben.seen.r.room.slips.length === 1);
  mailDown = true;
  await expect(ben.do((r) => r.sign(last(ben)))).rejects.toThrow('Nothing was sent another way');
  expect(last(ben).sigs).toEqual([]);
  mailDown = false;
  await ben.do((r) => r.sign(last(ben)));
  await until(() => last(ana).sigs.length === 1);
  expect(state(ana)).toBe('waiting');
});

test('only the person who opened the room can create its Safe', async () => {
  const secret = newSecret();
  const ana = await openAs(secret, true);
  const ben = await openAs(secret);
  await ana.do((r) => r.join('Ana'));
  await ben.do((r) => r.join('Ben'));
  await expect(ben.do((r) => r.createSafe(1))).rejects.toThrow('Only the person who opened');
  expect(safes.size).toBe(0);
});

test('a tampered private slip never gets a signature or a mailbox entry', async () => {
  const { ana, ben, safe } = await team();
  bnb.set(safe, 10n);
  const people = [{ to: person(), value: '5' }, { to: person(), value: '3' }];
  await ana.do((r) => r.propose(people, 'Payroll'));
  await until(() => ben.seen.r.room.slips.length === 1);
  const slip = last(ben);
  const before = box.length;
  const notes = people.map(() => ({ data: '0x1234' as Hex, secret: keccak256('0x01'), deposit: keccak256('0x02') }));
  await expect(ben.do((r) => r.sign({ ...slip, payment: { ...slip.payment, notes } }))).rejects.toThrow('private note');
  await expect(ben.do((r) => r.sign({ ...slip, hash: keccak256('0x00') }))).rejects.toThrow('no longer matches');
  expect(box).toHaveLength(before);
  expect(last(ben).sigs).toEqual([]);
});
