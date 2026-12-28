import './buffer';
import {
  BN254_SCALAR_MODULUS, CryptoService, DEFAULT_CIRCUIT_MANIFEST, EvmContextHashService, MerkleService, PoolSessionBuilder, PoseidonHashService, ViemRPCInteractor,
  type PoolSessionBuilderConfig,
} from '@0xbow/privacy-pools-v2-sdk';
import {
  bytesToHex, createPublicClient, custom, isAddressEqual, isHash, keccak256, numberToHex, parseAbi, parseEventLogs, toFunctionSelector, zeroAddress,
  type Address, type Hex, type RpcLog,
} from 'viem';
import { bscTestnet } from 'viem/chains';
import type { PrivateKeyAccount } from 'viem/accounts';
import { client, clientVia, request, send } from './chain';
import { newLine, poolGet, poolRelay, siteFile, type Ask } from './net';
import { ASP_REGISTRY, ENTRYPOINT, KEYSTORE, NATIVE, POOL, POOL_BLOCK, RELAY, relayFee, relayGasPrice, tooSmall } from './pool';
import { randomHex } from './seal';
import { readDeposit, type Note, type Payee, type Payment } from './safe';
import { validPrivatePayment } from './room';
import { STEPS, type Stage } from './steps';

/** Private payouts through Privacy Pools v2. Loaded only when needed: the proving code is large. */
export type Received = { commitment: Hex; label: Hex; value: bigint; token?: Address; approved: boolean; approvalUnavailable?: boolean };

const logs: RpcLog[] = [];
const leaves: Hex[] = [];
let aspKey: Hex | undefined;
let last = 0;
let reading: Promise<void> | undefined;

/** Everyone downloads all of the pool's records, so our service cannot tell whose note you look for. */
const readPool = () => (reading ??= (async () => {
  for (;;) {
    const r = await poolGet(last);
    for (const { seq, id, data } of r.items ?? []) {
      if (id === 'log') logs.push(JSON.parse(data));
      if (id === 'leaf') leaves.push(data as Hex);
      if (id === 'key') aspKey = data as Hex;
      last = seq;
    }
    if (!r.more || !r.items?.length) return;
  }
})().finally(() => { reading = undefined; }));

/** Starts the download early, while someone is still filling in a form. */
export const warm = () => void readPool().catch(() => {});

type LogFilter = { address?: Address | Address[]; fromBlock?: Hex; toBlock?: Hex; topics?: (Hex | Hex[] | null)[] };
const within = (n: bigint, f: LogFilter) =>
  (!f.fromBlock?.startsWith('0x') || n >= BigInt(f.fromBlock)) && (!f.toBlock?.startsWith('0x') || n <= BigInt(f.toBlock));
const matches = (l: RpcLog, f: LogFilter) =>
  within(BigInt(l.blockNumber!), f) &&
  (!f.address || [f.address].flat().some((a) => isAddressEqual(a, l.address))) &&
  (f.topics ?? []).every((t, i) => !t || [t].flat().some((x) => x.toLowerCase() === l.topics[i]?.toLowerCase()));

const poolAbi = parseAbi([
  'event Deposited(uint256 outputCommitment, address indexed asset, uint256 depositedValue, address indexed caller)',
  'event Transacted(uint256[] outputCommitments, uint256[] nullifierHashes, address indexed asset, uint256 withdrawnValue, address indexed caller)',
  'event Ragequit(address indexed ragequitter, address indexed asset, uint256 value, uint256 commitment, uint256 nullifierHash, uint256 label)',
  'function commitments(uint256) view returns (uint256)',
  'function spentNullifiers(uint256) view returns (uint256)',
]);

/** When each note was made and spent, read from the records everyone downloads. */
function noteTimes() {
  const [made, spent] = [new Map<bigint, Hex>(), new Map<bigint, Hex>()];
  for (const l of parseEventLogs({ abi: poolAbi, logs: logs.filter((x) => isAddressEqual(x.address, POOL)) })) {
    const at = (l as unknown as { blockTimestamp?: Hex }).blockTimestamp ?? '0x';
    if (l.eventName === 'Deposited') made.set(l.args.outputCommitment, at);
    if (l.eventName === 'Ragequit') spent.set(l.args.nullifierHash, at);
    if (l.eventName === 'Transacted') {
      l.args.outputCommitments.forEach((c) => made.set(c, at));
      l.args.nullifierHashes.forEach((n) => spent.set(n, at));
    }
  }
  return { made, spent };
}

/** Asking a node about one note would tell our service whose it is, so these calls are answered in the browser. */
function answerHere(call: { to?: Address; data?: Hex }): Hex | undefined {
  if (!call.to || !call.data || !isAddressEqual(call.to, POOL)) return;
  const selector = call.data.slice(0, 10);
  const { made, spent } = noteTimes();
  const times = selector === toFunctionSelector(poolAbi[3]) ? made : selector === toFunctionSelector(poolAbi[4]) ? spent : undefined;
  if (!times) return;
  const at = times.get(BigInt(`0x${call.data.slice(10)}`)) ?? '0x0';
  if (at === '0x') throw new Error('The pool’s records are incomplete. Check again in a minute.');
  return numberToHex(BigInt(at), { size: 32 });
}

/** Event logs and note lookups come from the records above. Everything else is an ordinary request through Nym. */
export const poolClient = createPublicClient({
  chain: bscTestnet,
  transport: custom({
    async request({ method, params }: { method: string; params?: unknown[] }) {
      if (method === 'eth_getLogs') return logs.filter((l) => matches(l, params![0] as LogFilter));
      return (method === 'eth_call' ? answerHere(params![0] as object) : undefined) ?? request({ method, params });
    },
  }, { retryCount: 0 }),
});

const hashing = PoseidonHashService.create();
const registryAbi = parseAbi(['function latestASPRoot() view returns (uint256)']);
const approvedRoot = () => client.readContract({ address: ASP_REGISTRY, abi: registryAbi, functionName: 'latestASPRoot' });

/** The approved list as published on chain. Our copy can be a deposit or two ahead of it. */
export async function approvedLeaves(): Promise<Hex[]> {
  const merkle = new MerkleService({ hashService: await hashing });
  const root = await approvedRoot();
  if (!root) return [];
  for (let n = leaves.length; n > 0 && n > leaves.length - 20; n--) {
    const list = leaves.slice(0, n);
    if (BigInt(await merkle.computeRoot(list)) === root) return list;
  }
  throw new Error('The approval list is out of date. Check again in a minute.');
}

const approvals = {
  getRoot: async () => numberToHex(await approvedRoot(), { size: 32 }),
  getLeaves: approvedLeaves,
  getLabelStatus: async (label: Hex) => {
    const leaf = BigInt((await hashing).hash([label]));
    return { status: (await approvedLeaves()).some((l) => BigInt(l) === leaf) ? 'approved' as const : 'pending' as const };
  },
  getASPPublicKey: async () => {
    if (!aspKey) throw new Error('Private payouts are offline.');
    return aspKey;
  },
  getEventSnapshot: async () => { throw new Error('Read from the logs instead.'); },
  getNoteEvents: async () => { throw new Error('Read from the logs instead.'); },
};

/** A changed proving file could leak secrets, so each one must match the hash pinned in the SDK. */
const files = new Map<string, Promise<Uint8Array>>();
function provingFile(circuit: string, kind: 'wasm' | 'provingKey' | 'verificationKey') {
  const path = `/pool/${circuit}.${{ wasm: 'wasm', provingKey: 'zkey', verificationKey: 'json' }[kind]}`;
  if (!files.has(path)) {
    const load = siteFile(path).then(async (bytes) => {
      const hash = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))).slice(2);
      if (hash !== DEFAULT_CIRCUIT_MANIFEST[circuit]?.[`${kind}Sha256`]) throw new Error('A proving file is not the official one, so it was not used.');
      return bytes;
    });
    load.catch(() => files.delete(path));
    files.set(path, load);
  }
  return files.get(path)!;
}
const circuits = {
  getWasm: (c: string) => provingFile(c, 'wasm'),
  getProvingKey: (c: string) => provingFile(c, 'provingKey'),
  getVerificationKey: (c: string) => provingFile(c, 'verificationKey'),
};

/** The private account comes from the wallet key, so a wallet backup restores it too. */
async function keysOf(me: PrivateKeyAccount) {
  const signature = await me.signMessage({ message: 'Hushsign private account on BSC testnet\nOnly sign this in Hushsign.' });
  return new CryptoService().deriveKeysFromSignature({
    signature, signerAddress: me.address, revocableKeyIndex: '0x0', addressHash: keccak256(me.address),
  });
}

async function session(me: PrivateKeyAccount) {
  await readPool();
  const keys = await keysOf(me);
  const config: PoolSessionBuilderConfig = {
    chainId: bscTestnet.id, rpcUrl: 'https://nym.invalid', ownerAddress: me.address, deploymentBlock: numberToHex(POOL_BLOCK),
    deployment: { poolAddress: POOL, entrypointAddress: ENTRYPOINT, keystoreAddress: KEYSTORE, aspRegistryAddress: ASP_REGISTRY, relaySwapsAddress: zeroAddress },
    protocolKeys: { ...keys, revocableKeyIndex: '0x0' },
  };
  return PoolSessionBuilder.fromConfig(config)
    .withRpcInteractor(new ViemRPCInteractor({ publicClient: poolClient as never }))
    .withAspDataProvider(approvals as never)
    .withRelayerInteractor({ getRelayers: async () => [] } as never)
    .withCircuitArtifacts(circuits as never)
    .create();
}

const keystoreAbi = parseAbi(['function viewingKeys(address) view returns (bytes32)']);
/** Whether this person can be paid privately. */
export const isSetUp = async (who: Address) =>
  BigInt(await client.readContract({ address: KEYSTORE, abi: keystoreAbi, functionName: 'viewingKeys', args: [who] })) !== 0n;

/** Publishes this wallet's public keys once. MegaFuel pays the gas. */
export async function setUp(me: PrivateKeyAccount, stage?: Stage) {
  stage?.(STEPS.pool.doing);
  const s = await session(me);
  stage?.(STEPS.keys.doing);
  const r = await s.prepareRegisterKeystore();
  for (const tx of [r.keystoreCalldata, r.viewingKeyCalldata]) {
    if (!tx) continue;
    const { doing } = tx === r.viewingKeyCalldata ? STEPS.viewing : STEPS.account;
    stage?.(doing);
    await send(me, { to: tx.to as Address, data: tx.data as Hex }, true, (hash) => stage?.(doing, hash));
  }
}

/** Builds one pool deposit per person. The proofs are made in this browser. */
export async function makeNotes(me: PrivateKeyAccount, payees: Payee[], token?: Address, stage?: Stage): Promise<Note[]> {
  stage?.(STEPS.payees.doing);
  const ready = await Promise.all(payees.map((p) => isSetUp(p.to)));
  const missing = payees.filter((_, i) => !ready[i]).map((p) => p.name || `${p.to.slice(0, 6)}…${p.to.slice(-4)}`);
  if (missing.length) throw new Error(`${missing.join(', ')} can’t be paid privately yet. Ask them to open Private pay and turn it on.`);
  if (payees.some(({ value }) => tooSmall(BigInt(value), relayFee(BigInt(value), relayGasPrice(0n), token)))) {
    throw new Error('The minimum withdrawal fee would take over 90% of a payment. Increase it or choose Public.');
  }
  stage?.(STEPS.pool.doing);
  const s = await session(me);
  stage?.(STEPS.notes.doing);
  const notes: Note[] = [];
  for (const [i, p] of payees.entries()) {
    stage?.(`Note ${i + 1} of ${payees.length}`);
    const params = { tokenId: token ?? NATIVE, value: numberToHex(BigInt(p.value)) };
    const { depositTx, pendingNote } = isAddressEqual(p.to, me.address)
      ? await s.prepareDeposit(params as never)
      : await s.prepareDepositFor({
        ...params, discoveryData: { evmAddress: p.to, noteSecret: `0x0000${randomHex(30)}` },
      } as never);
    notes.push({ data: depositTx.data.toLowerCase() as Hex, secret: numberToHex(BigInt(pendingNote.noteSecret), { size: 32 }), deposit: numberToHex(BigInt(pendingNote.depositSecret!), { size: 32 }) });
  }
  return notes;
}

/**
 * Checks that every deposit really is for the person and amount on the slip. The pool only stores a
 * commitment, so each signer rebuilds it here from the slip instead of trusting whoever proposed it.
 */
export async function notesMatch(p: Payment): Promise<boolean> {
  if (!validPrivatePayment(p)) return false;
  const hashes = await hashing;
  const contexts = new EvmContextHashService();
  const hash = (x: (Hex | bigint)[]) => BigInt(hashes.hash(x.map((v) => numberToHex(BigInt(v), { size: 32 }))));
  return p.notes!.every((n, i) => {
    const { to, value } = p.pays![i];
    const base = hash([hash([to, n.secret]), p.token ?? NATIVE, BigInt(value), 0n]);
    const found = readDeposit(n.data);
    return found?.commitment === hash([base, hash([base, n.deposit])]) &&
      found.context === BigInt(contexts.computeDepositContext(found.noteData)) % BN254_SCALAR_MODULUS &&
      found.value === BigInt(value) && Boolean(found.token) === Boolean(p.token);
  });
}

/** Notes this tab has taken out. The pool's records follow a few seconds later. */
const taken = new Set<Hex>();

/** Private notes this wallet can take out. */
export async function received(me: PrivateKeyAccount): Promise<Received[]> {
  // A full withdrawal leaves a change note worth nothing.
  const notes = (await (await session(me)).discoverNotes({ fromBlock: numberToHex(POOL_BLOCK) })).filter((n) => BigInt(n.value) > 0n);
  const { privateNullifyingKey } = await keysOf(me);
  const hashes = await hashing;
  const { spent } = noteTimes();
  const unspent = notes.filter((n) => !taken.has(n.commitment as Hex) && !spent.has(BigInt(hashes.hash([privateNullifyingKey as Hex, n.commitment as Hex]))));
  if (!unspent.length) return [];
  // A missing or stale association set must not disable the public emergency exit.
  const approved = await approvedLeaves().then((list) => new Set(list.map(BigInt)), () => undefined);
  return unspent.map((n) => ({
    commitment: n.commitment as Hex, label: n.label as Hex, value: BigInt(n.value),
    ...(BigInt(n.tokenId) !== BigInt(NATIVE) && { token: numberToHex(BigInt(n.tokenId), { size: 20 }) }),
    approved: approved?.has(BigInt(hashes.hash([n.label as Hex]))) ?? false,
    approvalUnavailable: !approved,
  }));
}

const RELAY_CALL = '0xace97342';
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const REASONS: Record<string, string> = {
  fee: 'The network fee changed. Your money is still in the pool. Check the new fee and try again.',
  busy: 'Our relayer has reached today’s limit. Your money is still in the pool. Try again tomorrow.',
  refused: 'The pool refused this withdrawal. Your money is still in the pool. Refresh and try again.',
  failed: 'BNB Chain rejected the withdrawal. Your money is still in the pool. Refresh and try again.',
};

/** Another tab or device can take a note out while this page still lists it. */
const spentElsewhere = (e: unknown): never => {
  throw /is not ACTIVE/.test(String(e)) ? new Error('This payment was already withdrawn. Check again to update the list.', { cause: e }) : e;
};

/** The fee comes out of the withdrawal, so the payee needs no BNB. */
export const withdrawalFee = async (note: Received) => relayFee(note.value, relayGasPrice(await client.getGasPrice()), note.token);

/** Pays a whole note, less the fee, to any address. Our relayer sends it, so the payee's wallet never appears. */
export async function withdraw(me: PrivateKeyAccount, note: Received, to: Address, fee: bigint, stage?: Stage): Promise<Hex> {
  if (!note.approved) throw new Error('Wait for the pool to approve this payment.');
  if (isAddressEqual(to, zeroAddress) || isAddressEqual(to, me.address)) throw new Error('Use a new destination address.');
  if (tooSmall(note.value, fee)) throw new Error('The fee would take too much of this payment.');
  stage?.(STEPS.pool.doing);
  let retryingOwn = false;
  let relaying = false;
  const own = newLine((v) => { if (v === 'failed') retryingOwn = true; if (v === 'connecting' && retryingOwn && relaying) stage?.('That gateway didn’t answer. Trying another.'); });
  // Connects while the proof is made. A failure here is retried when the withdrawal is sent.
  own.open().catch(() => {});
  try {
    const s = await session(me);
    await s.discoverNotes({ fromBlock: numberToHex(POOL_BLOCK) });
    stage?.(STEPS.proof.doing);
    const { transactTx } = await s.prepareWithdraw({
      inputCommitments: [note.commitment], tokenId: note.token ?? NATIVE, amount: numberToHex(note.value - fee), feeAmount: numberToHex(fee), feeRecipient: zeroAddress,
      recipientAddress: to, processorAddress: RELAY,
    } as never).catch(spentElsewhere);
    const data: Hex = `${RELAY_CALL}${(transactTx as { data: Hex }).data.slice(10)}`;
    relaying = true;
    stage?.(STEPS.relay.doing);
    if (retryingOwn) stage?.('That gateway didn’t answer. Trying another.');
    const tx = await submitWithdrawal(data, own.ask, (hash) => stage?.(STEPS.confirm.doing, hash));
    taken.add(note.commitment);
    return tx;
  } finally {
    own.close();
  }
}

export async function submitWithdrawal(data: Hex, via: Ask, onReceived?: (tx?: Hex) => void): Promise<Hex> {
  const chain = clientVia(via);
  const id = randomHex(16);
  for (let i = 0; i < 40; i++) {
    const { state, tx } = await poolRelay(id, data, via);
    if (state === 'done' && tx && isHash(tx)) {
      onReceived?.(tx);
      const [sent, receipt] = await Promise.all([chain.getTransaction({ hash: tx }), chain.getTransactionReceipt({ hash: tx })]);
      if (receipt.status !== 'success' || !sent.to || !isAddressEqual(sent.to, RELAY) || sent.input !== data) {
        throw new Error('The withdrawal receipt does not match. Check your private pay again.');
      }
      return tx;
    }
    if (state && REASONS[state]) throw new Error(REASONS[state]);
    if (!i || (tx && isHash(tx))) onReceived?.(tx && isHash(tx) ? tx : undefined);
    await pause(3000);
  }
  throw new Error('BNB Chain has not confirmed the withdrawal yet. Refresh before trying again.');
}

/** The pool's emergency exit bypasses approval and the relayer, but shows this wallet's address. */
export async function exit(me: PrivateKeyAccount, note: Received, stage?: Stage): Promise<Hex> {
  stage?.(STEPS.pool.doing);
  const s = await session(me);
  await s.discoverNotes({ fromBlock: numberToHex(POOL_BLOCK) });
  stage?.(STEPS.proof.doing);
  const { ragequitTx } = await s.prepareRageQuit({ commitment: note.commitment }).catch(spentElsewhere);
  stage?.(STEPS.exit.doing);
  const { transactionHash } = await send(me, { to: POOL, data: ragequitTx.data as Hex }, false, (hash) => stage?.(STEPS.exit.doing, hash));
  taken.add(note.commitment);
  return transactionHash;
}
