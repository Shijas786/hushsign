import { readFile } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { encodeFunctionData, erc20Abi, isAddressEqual, parseEther, parseEventLogs, size, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

/**
 * Pays two people privately on the real BSC testnet, with the pool service running beside it.
 * Use LIVE_KEY (a funded test wallet), LIVE_FUEL and LIVE_POLICY (MegaFuel), DATA_DIR (the service's data),
 * LIVE_ROLES (JSON array of three test keys: second signer, two payees) and LIVE_DEST (a separate address).
 * Set LIVE_USDT=1 for a bank funded with test USDT.
 */
const { LIVE_KEY, LIVE_FUEL, LIVE_POLICY = '', DATA_DIR } = process.env;
const NODE = 'https://bsc-testnet-rpc.publicnode.com';
const db = LIVE_KEY ? new (process.getBuiltinModule('node:sqlite') as { DatabaseSync: typeof DatabaseSync }).DatabaseSync(`${DATA_DIR}/mailbox.db`) : undefined!;

/** What our service can tie to the visitor, because it did not go through the withdrawal's own Nym identity. */
const visit: string[] = [];
const own = async () => ({});
vi.mock('../src/core/net', () => ({
  newLine: () => ({ open: async () => {}, ask: own, close: () => {} }),
  askChain: (_: string, calls: { method: string; params: unknown[] }[], _signal?: AbortSignal, via?: unknown) => (via === own || visit.push(JSON.stringify(calls)), Promise.all(calls.map(async (c) => {
    const sponsor = c.method.startsWith('pm_');
    const r = await fetch(sponsor ? LIVE_FUEL! : NODE, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(sponsor && { 'X-MegaFuel-Policy-Uuid': LIVE_POLICY }) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...c, method: c.method.replace('pm_send', 'eth_send') }),
    });
    return r.json();
  }))),
  poolGet: async (after: number) => ({ items: db.prepare('SELECT seq, kind id, data FROM pool WHERE seq > ? ORDER BY seq').all(after) }),
  poolRelay: async (id: string, data: string) => {
    db.prepare('INSERT OR IGNORE INTO relays(id, data) VALUES (?, ?)').run(id, data);
    return db.prepare('SELECT state, tx FROM relays WHERE id = ?').get(id);
  },
  siteFile: async (path: string) => new Uint8Array(await readFile(`public${path}`)),
}));

const until = async <T,>(f: () => Promise<T>, ok: (v: T) => boolean) => {
  for (let i = 0; i < 40; i++) {
    const v = await f();
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error('timed out');
};

test.runIf(LIVE_KEY)('a Safe pays two people privately on BSC testnet', async () => {
  const { client, send } = await import('../src/core/chain');
  const { exit, isSetUp, makeNotes, notesMatch, received, setUp, withdraw, withdrawalFee } = await import('../src/core/private');
  const { createdSafe, createSafeCall, executeCall, paying, BATCH, USDT } = await import('../src/core/safe');
  const { signPayment } = await import('../src/core/room');
  const { verifyPayment } = await import('../src/core/verify');
  const bank = privateKeyToAccount(LIVE_KEY as Hex);
  const [second, ann, bob] = (JSON.parse(process.env.LIVE_ROLES!) as Hex[]).map((key) => privateKeyToAccount(key));
  const fresh = process.env.LIVE_DEST as Address;
  const token = process.env.LIVE_USDT === '1' ? USDT : undefined;
  const balance = (address: Address) => token ? client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [address] }) : client.getBalance({ address });
  const before = await balance(fresh);

  const safe = createdSafe(await send(bank, createSafeCall([bank.address, second.address], 2, BigInt(Date.now()))));
  await Promise.all([ann, bob].map(async (a) => { if (!await isSetUp(a.address)) await setUp(a); }));
  expect(await isSetUp(ann.address) && await isSetUp(bob.address)).toBe(true);
  console.log('payees set up; safe', safe);
  await until(async () => (db.prepare("SELECT count(*) n FROM pool WHERE data LIKE ?").get(`%${bob.address.slice(2).toLowerCase()}%`) as { n: number }).n, (n) => n >= 2);

  const pays = [{ to: ann.address, value: parseEther(token ? '0.003' : '0.0003').toString() }, { to: bob.address, value: parseEther(token ? '0.0015' : '0.00015').toString() }];
  const total = BigInt(pays[0].value) + BigInt(pays[1].value);
  // Exercise both SDK paths: the first payee prepares the batch, the Safe funds it.
  const notes = await makeNotes(ann, pays, token, console.log);
  const payment = { ...paying(pays, token), to: BATCH as Address, safe, nonce: 0, notes };
  expect(await notesMatch(payment)).toBe(true);
  expect(await notesMatch({ ...payment, pays: [{ ...pays[0], to: bank.address }, pays[1]] })).toBe(false);
  expect(await notesMatch({ ...payment, pays: [{ ...pays[0], value: '1' }, pays[1]] })).toBe(false);
  console.log('slip size', JSON.stringify(payment).length);

  const sigs = await Promise.all([bank, second].map(async (a) => ({ by: a.address, sig: await signPayment(a, payment) })));
  await send(bank, token ? { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [safe, total] }) } : { to: safe, value: total });
  await expect(send(bank, executeCall(payment, sigs.slice(0, 1)))).rejects.toThrow();
  const paid = await send(bank, executeCall(payment, sigs));
  const tx = await client.getTransaction({ hash: paid.transactionHash });
  const seen = (tx.input + JSON.stringify(paid.logs.map((l) => [l.topics, l.data]))).toLowerCase();
  for (const p of pays) expect(seen).not.toContain(p.to.slice(2).toLowerCase());
  console.log('paid', paid.transactionHash, 'gas', paid.gasUsed, 'bytes', size(tx.input));
  const proof = await verifyPayment(paid.transactionHash);
  expect([proof.signers.length, proof.value, proof.notes?.length]).toEqual([2, total, 2]);

  const find = async (a: typeof ann, i: number) => {
    const { readDeposit } = await import('../src/core/safe');
    const commitment = readDeposit(notes[i].data)!.commitment;
    return (await received(a)).find((n) => BigInt(n.commitment) === commitment);
  };
  const hers = (await until(() => find(ann, 0), (n) => !!n?.approved))!;
  expect(hers.value).toBe(BigInt(pays[0].value));
  expect(hers.token?.toLowerCase()).toBe(token?.toLowerCase());
  await expect(withdraw(ann, hers, fresh, 1n)).rejects.toThrow('fee changed');
  const fee = await withdrawalFee(hers);
  console.log(token ?? 'BNB', 'fee', fee, 'of', hers.value);
  visit.length = 0;
  const out = await withdraw(ann, hers, fresh, fee, console.log);
  const asked = visit.join().toLowerCase();
  expect(asked).not.toContain(out.slice(2));
  expect(asked).not.toContain(fresh.slice(2).toLowerCase());
  expect(await balance(fresh) - before).toBe(hers.value - fee);
  const sent = await client.getTransaction({ hash: out });
  if (token) {
    const receipt = await client.getTransactionReceipt({ hash: out });
    const transfers = parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: receipt.logs })
      .filter((l) => l.address.toLowerCase() === token.toLowerCase());
    expect(transfers.some(({ args }) => isAddressEqual(args.to, sent.from) && args.value === fee)).toBe(true);
  }
  for (const a of [safe, ann.address]) expect((sent.input + sent.from).toLowerCase()).not.toContain(a.slice(2).toLowerCase());
  console.log('withdrawn', out);
  await until(() => find(ann, 0), (n) => !n);

  const his = (await find(bob, 1))!;
  if (await client.getBalance({ address: bob.address }) < parseEther('0.0001')) {
    await send(bank, { to: bob.address, value: parseEther('0.0003') });
  }
  console.log('exited', await exit(bob, his, console.log));
  await until(() => find(bob, 1), (n) => !n);
}, 600_000);
