import { DatabaseSync } from 'node:sqlite';
import { createWalletClient, fallback, http, parseEther, publicActions, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';
import { buildRoom, pack, signPayment, unpack, type Entry, type SafeState } from '../src/core/room';
import { isRealSafe, safeAbi } from '../src/core/safe';
import { open, randomHex, roomKeys, seal, type RoomKeys } from '../src/core/seal';
import { ALLOWANCE, isOurSafe, toSign } from './rules';

/** The second signer for visitors who try Hushsign alone. It reads only the rooms they hand to it. */
const NODES = (process.env.BSC_NODES ?? 'https://bsc-testnet-rpc.publicnode.com,https://data-seed-prebsc-1-s1.bnbchain.org:8545').split(',');
const VISIT_SECS = 30 * 60;
const VISIT_GAS = 500_000n;
const MAX_GAS_GIFT = parseEther('0.0001');

const me = privateKeyToAccount(process.env.COSIGNER_KEY as Hex);
const chain = createWalletClient({ account: me, chain: bscTestnet, transport: fallback(NODES.map((n) => http(n))) }).extend(publicActions);
const db = new DatabaseSync(`${process.env.DATA_DIR ?? 'data'}/mailbox.db`);
db.exec('PRAGMA busy_timeout = 5000');

type Entries = NonNullable<Awaited<ReturnType<typeof unpack>>>[];
type Visit = { keys: RoomKeys; seen: number; log: Entries };
const visits = new Map<string, Visit>();

const post = async (k: RoomKeys, entry: Entry) => {
  db.prepare('INSERT INTO items(room, id, data) VALUES (?, ?, ?)').run(k.id, randomHex(16), await seal(k, await pack(me, k.id, entry)));
};

/**
 * Each gift is recorded before it is sent, so a restart can never pay twice.
 * It is offered again only if its transaction number is still unused, because then at most one of the two can land.
 */
async function give(secret: string, gift: 'gas' | 'fund', to: Address, value: bigint) {
  const mark = (from: number, sent: number) =>
    db.prepare(`UPDATE tries SET ${gift} = ? WHERE secret = ? AND ${gift} = ?`).run(sent, secret, from).changes;
  if (!db.prepare(`SELECT 1 FROM tries WHERE secret = ? AND ${gift} = 0`).get(secret)) return;
  const count = () => chain.getTransactionCount({ address: me.address, blockTag: 'pending' });
  const nonce = await count();
  const serializedTransaction = await chain.signTransaction(
    await chain.prepareTransactionRequest({ to, value, nonce, type: 'legacy' }));
  if (!mark(0, 1)) return;
  let hash: Hex;
  try {
    hash = await chain.sendRawTransaction({ serializedTransaction });
  } catch (e) {
    if ((await count()) === nonce) mark(1, 0);
    throw e;
  }
  await chain.waitForTransactionReceipt({ hash, pollingInterval: 1000 });
}

async function readSafe(address: Address): Promise<SafeState | undefined> {
  const at = { address, abi: safeAbi } as const;
  const [code, slot] = await Promise.all([chain.getCode({ address }), chain.getStorageAt({ address, slot: '0x0' })]);
  if (!isRealSafe(code, slot)) return;
  const [owners, threshold, nonce, balance] = await Promise.all([
    chain.readContract({ ...at, functionName: 'getOwners' }),
    chain.readContract({ ...at, functionName: 'getThreshold' }),
    chain.readContract({ ...at, functionName: 'nonce' }),
    chain.getBalance({ address }),
  ]);
  return { owners: [...owners], threshold: Number(threshold), nonce: Number(nonce), balance };
}

async function serve(secret: string) {
  let v = visits.get(secret);
  if (!v) visits.set(secret, (v = { keys: await roomKeys(secret), seen: 0, log: [] }));
  const rows = db.prepare('SELECT seq, data FROM items WHERE room = ? AND seq > ? ORDER BY seq').all(v.keys.id, v.seen) as { seq: number; data: string }[];
  for (const { seq, data } of rows) {
    const text = await open(v.keys, data).catch(() => '');
    const entry = text && (await unpack(v.keys.id, text));
    if (entry) v.log.push(entry);
    v.seen = seq;
  }
  const room = await buildRoom(v.log);
  if (!room.opener || !room.members.some((m) => m.address === room.opener)) return;
  const gas = (await chain.getGasPrice()) * VISIT_GAS;
  if (!room.members.some((m) => m.address === me.address)) {
    if ((await chain.getBalance({ address: me.address })) < 2n * MAX_GAS_GIFT) throw new Error('our signer is out of test BNB');
    await post(v.keys, { kind: 'join', name: 'Hushsign' });
  }
  await give(secret, 'gas', room.opener, gas < MAX_GAS_GIFT ? gas : MAX_GAS_GIFT);
  const address = room.safes[0];
  if (!address) return;
  const safe = await readSafe(address);
  if (!safe || !isOurSafe(room, safe, me.address)) return;
  await give(secret, 'fund', address, ALLOWANCE);
  const slip = toSign(room, address, safe, me.address);
  if (slip) await post(v.keys, { kind: 'sign', hash: slip.hash, sig: await signPayment(me, slip.payment) });
}

console.log('second signer:', me.address);
for (;;) {
  const active = db.prepare('SELECT secret FROM tries WHERE at > unixepoch() - ? ORDER BY at').all(VISIT_SECS) as { secret: string }[];
  for (const secret of visits.keys()) if (!active.some((a) => a.secret === secret)) visits.delete(secret);
  for (const { secret } of active) await serve(secret).catch((e) => console.error('visit failed:', (e as Error).message.split('\n')[0]));
  await new Promise((r) => setTimeout(r, 1500));
}
