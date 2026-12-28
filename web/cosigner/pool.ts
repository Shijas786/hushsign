import { DatabaseSync } from 'node:sqlite';
import { CryptoService, MerkleService, PoseidonHashService } from '@0xbow/privacy-pools-v2-sdk';
import {
  createWalletClient, decodeEventLog, fallback, http, keccak256, numberToHex, parseAbi, parseTransaction, publicActions, size, slice, stringToHex, concat,
  TransactionReceiptNotFoundError,
  type Hex, type RpcLog,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';
import { ASP_REGISTRY, KEYSTORE, POOL, POOL_BLOCK, RELAY, relayGasPrice } from '../src/core/pool';
import { coversGas } from './fees';

/**
 * Runs the pool's two services on BSC testnet: it approves deposits and submits withdrawals.
 * It also keeps the pool's public event logs, so the app never has to ask a BNB node for them.
 */
const NODES = (process.env.BSC_NODES ?? 'https://bsc-testnet-rpc.publicnode.com,https://data-seed-prebsc-1-s1.bnbchain.org:8545').split(',');
const STEP = 5_000n;
const MAX_GAS = 2_000_000n;
const MAX_RELAY_BYTES = 8 * 1024;
const RELAYS_PER_DAY = 200;
/** relay(proof, params, notes), the only call our key will submit for someone else. */
const RELAY_CALL = '0xace97342';

const key = process.env.POOL_KEY as Hex;
const me = privateKeyToAccount(key);
const chain = createWalletClient({ account: me, chain: bscTestnet, transport: fallback(NODES.map((n) => http(n))) }).extend(publicActions);
const db = new DatabaseSync(`${process.env.DATA_DIR ?? 'data'}/mailbox.db`);
db.exec(`PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS pool(seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(kind, id));
  CREATE TABLE IF NOT EXISTS pool_state(name TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS relays(id TEXT PRIMARY KEY, data TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'new', tx TEXT, raw TEXT, at INTEGER NOT NULL DEFAULT (unixepoch()));`);

const registryAbi = parseAbi([
  'event LabelRegistered(bytes ciphertext)',
  'error ASPRegistry_EmptyAssociationSet()',
  'function updateASPRoot(uint256 root, bytes cid)',
  'function latestASPRoot() view returns (uint256)',
]);
const depositedAbi = parseAbi(['event Deposited(uint256 outputCommitment, address indexed asset, uint256 depositedValue, address indexed caller)']);

const crypto = new CryptoService();
const hashes = await PoseidonHashService.create();
const merkle = new MerkleService({ hashService: hashes });
const X25519_BASE = `0x09${'00'.repeat(31)}`;
const reading = keccak256(concat([key, stringToHex('hushsign approval service')]));
const save = (kind: string, id: string, data: string) =>
  db.prepare('INSERT OR IGNORE INTO pool(kind, id, data) VALUES (?, ?, ?)').run(kind, id, data);
const state = (name: string) => (db.prepare('SELECT value FROM pool_state WHERE name = ?').get(name) as { value: string } | undefined)?.value;
const keep = (name: string, value: string) => db.prepare('INSERT OR REPLACE INTO pool_state(name, value) VALUES (?, ?)').run(name, value);

/** The leaf for a deposit, if the note it describes is one the pool really holds. */
function leafOf(ciphertext: Hex, deposited: Set<bigint>): Hex | undefined {
  try {
    const shared = crypto.ecdh(reading, slice(ciphertext, 0, 32));
    const note = JSON.parse(new TextDecoder().decode(crypto.decrypt(slice(ciphertext, 32), shared)));
    const pre = hashes.hash([note.noteAddressHash, note.tokenId, note.value, '0x0']);
    const label = hashes.hash([pre, note.depositSecret]);
    return deposited.has(BigInt(hashes.hash([pre, label]))) ? hashes.hash([label]) : undefined;
  } catch {
    return undefined;
  }
}

/** Only finalized blocks are read, so nothing stored here can be undone. */
async function index() {
  const { number: last } = await chain.getBlock({ blockTag: 'finalized' });
  for (let from = BigInt(state('block') ?? POOL_BLOCK); from <= last; ) {
    const to = from + STEP - 1n < last ? from + STEP - 1n : last;
    const logs = await (chain.request as (r: object) => Promise<unknown>)({
      method: 'eth_getLogs',
      params: [{ address: [POOL, KEYSTORE, ASP_REGISTRY], fromBlock: numberToHex(from), toBlock: numberToHex(to) }],
    }) as RpcLog[];
    // The app needs each note's time, and not every node puts it in the log.
    for (const l of logs as (RpcLog & { blockTimestamp?: Hex })[]) {
      l.blockTimestamp ??= numberToHex((await chain.getBlock({ blockNumber: BigInt(l.blockNumber!) })).timestamp);
    }
    const deposited = new Set<bigint>();
    for (const l of logs) {
      try { deposited.add(decodeEventLog({ abi: depositedAbi, data: l.data, topics: l.topics as [Hex] }).args!.outputCommitment); } catch { /* another event */ }
    }
    db.exec('BEGIN');
    for (const l of logs) {
      if (l.address.toLowerCase() !== ASP_REGISTRY.toLowerCase()) {
        save('log', `${l.blockNumber}:${l.logIndex}`, JSON.stringify(l));
        continue;
      }
      try {
        const e = decodeEventLog({ abi: registryAbi, data: l.data, topics: l.topics as [Hex] });
        const leaf = e.eventName === 'LabelRegistered' && leafOf(e.args!.ciphertext, deposited);
        if (leaf) save('leaf', leaf, leaf);
      } catch { /* another event */ }
    }
    keep('block', String(to + 1n));
    db.exec('COMMIT');
    from = to + 1n;
  }
}

/** Every valid deposit is approved: this pool only holds test money. */
async function approve() {
  const leaves = (db.prepare("SELECT data FROM pool WHERE kind = 'leaf' ORDER BY seq").all() as { data: Hex }[]).map((r) => r.data);
  if (!leaves.length || state('approved') === `finalized:${leaves.length}`) return;
  const root = BigInt(await merkle.computeRoot(leaves));
  const at = { address: ASP_REGISTRY, abi: registryAbi } as const;
  const current = await chain.readContract({ ...at, functionName: 'latestASPRoot' }).catch((error: Error) => {
    if (error.message.includes('ASPRegistry_EmptyAssociationSet')) return 0n;
    throw error;
  });
  if (current !== root) {
    const gasPrice = relayGasPrice(await chain.getGasPrice());
    const hash = await chain.writeContract({ ...at, functionName: 'updateASPRoot', gasPrice, type: 'legacy', args: [root, stringToHex(`hushsign-testnet-association-set-${leaves.length}`.padEnd(46, '-'))] });
    const { status } = await chain.waitForTransactionReceipt({ hash, pollingInterval: 1000, timeout: 60_000 });
    if (status !== 'success') throw new Error('the approval list was not updated');
  }
  // A receipt can disappear before finality. Keep checking until this root is final.
  const finalized = await chain.readContract({ ...at, functionName: 'latestASPRoot', blockTag: 'finalized' });
  if (finalized === root) keep('approved', `finalized:${leaves.length}`);
}

/** Submits a withdrawal for a payee, who needs no BNB and never appears as the sender. */
async function relay({ id, data, raw }: { id: string; data: Hex; raw: Hex | null }) {
  const done = (value: string, tx: string | null = null) =>
    db.prepare("UPDATE relays SET state = ?, tx = coalesce(?, tx), data = '', raw = NULL WHERE id = ?").run(value, tx, id);
  let signed = raw;
  if (!signed) {
    const { n } = db.prepare('SELECT count(*) n FROM relays WHERE tx IS NOT NULL AND at > unixepoch() - 86400').get() as { n: number };
    if (n >= RELAYS_PER_DAY) return done('busy');
    if (size(data) > MAX_RELAY_BYTES || !data.startsWith(RELAY_CALL)) return done('refused');
    const gasPrice = relayGasPrice(await chain.getGasPrice());
    let paid = false;
    try { paid = coversGas(data, gasPrice, me.address); } catch { return done('refused'); }
    if (!paid) return done('fee');
    const gas = await chain.estimateGas({ to: RELAY, data }).catch((e: Error) => {
      if (/revert/i.test(e.message)) return MAX_GAS + 1n;
      throw e;
    });
    if (gas > MAX_GAS) return done('refused');
    signed = await chain.signTransaction(await chain.prepareTransactionRequest({ to: RELAY, data, gas: (gas * 12n) / 10n, type: 'legacy', gasPrice }));
    db.prepare("UPDATE relays SET raw = ?, tx = ?, state = 'sent' WHERE id = ?").run(signed, keccak256(signed), id);
  }
  const hash = keccak256(signed);
  if (raw) {
    // An approval may have mined at this nonce while the worker was offline.
    const count = await chain.getTransactionCount({ address: me.address, blockTag: 'finalized' });
    try {
      const receipt = await chain.getTransactionReceipt({ hash });
      return done(receipt.status === 'success' ? 'done' : 'failed', hash);
    } catch (error) {
      if (!(error instanceof TransactionReceiptNotFoundError)) throw error;
      if (count > parseTransaction(raw).nonce!) return done('failed', hash);
    }
  }
  await chain.sendRawTransaction({ serializedTransaction: signed });
  if (raw) return;
  const receipt = await chain.waitForTransactionReceipt({ hash, pollingInterval: 1000, timeout: 60_000 });
  if (receipt.transactionHash === hash) done(receipt.status === 'success' ? 'done' : 'failed', hash);
}

save('key', 'asp', crypto.ecdh(reading, X25519_BASE));
db.exec("UPDATE relays SET data = '', raw = NULL WHERE state NOT IN ('new', 'sent') AND data != ''");
console.log('pool service:', me.address);
for (;;) {
  const jobs = [index, approve, async () => {
    // Keep status and transaction hashes for polling and the daily limit, not a permanent history.
    db.exec("DELETE FROM relays WHERE state NOT IN ('new', 'sent') AND at <= unixepoch() - 86400");
    const waiting = db.prepare("SELECT id, data, raw FROM relays WHERE state IN ('new', 'sent') ORDER BY at").all() as Parameters<typeof relay>[0][];
    for (const job of waiting) await relay(job).catch((e) => console.error('withdrawal:', e.name));
  }];
  for (const job of jobs) await job().catch((e) => {
    if (db.isTransaction) db.exec('ROLLBACK');
    console.error('pool:', (e as Error).message.split('\n')[0]);
  });
  await new Promise((r) => setTimeout(r, 1500));
}
