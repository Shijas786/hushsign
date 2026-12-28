import { createPublicClient, custom, erc20Abi, keccak256, size, toHex, type Address, type Hex, type TransactionReceipt } from 'viem';
import { bscTestnet } from 'viem/chains';
import type { PrivateKeyAccount } from 'viem/accounts';
import { askChain, type Ask, type RpcResult } from './net';
import { safeAbi, USDT } from './safe';
import { relayGasPrice } from './pool';
import type { SafeState } from './room';

const NAMES: Record<string, string> = {
  eth_call: 'Read the Safe', eth_getBalance: 'Read a balance', eth_estimateGas: 'Estimate gas',
  eth_sendRawTransaction: 'Send a transaction to BNB Chain', eth_getTransactionReceipt: 'Check a transaction',
  pm_isSponsorable: 'Ask MegaFuel to pay the gas', pm_sendRawTransaction: 'Send a gas-free transaction',
};
type Queued = { method: string; params: unknown[]; done: (r: RpcResult) => void; fail: (e: unknown) => void };
export type ReadBatch = { what: string; count: number; ms: number };
type Trace = { what: string; batches: ReadBatch[] };

/** Calls made together share one Nym message. Answers too long for one message are asked for in halves. */
function flush(queue: Queued[], signal?: AbortSignal, trace?: Trace, via?: Ask, most = 8) {
  while (queue.length) {
    const batch = queue.splice(0, most);
    const what = trace?.what ?? NAMES[batch[0].method] ?? 'Ask BNB Chain';
    const start = performance.now();
    askChain(what, batch.map(({ method, params }) => ({ method, params })), signal, via).then(
      (rs) => {
        trace?.batches.push({ what, count: batch.length, ms: Math.round(performance.now() - start) });
        batch.forEach((q, i) => q.done(rs[i]));
      },
      (e) => {
        const half = Math.ceil(batch.length / 2);
        if (batch.length > 1 && /answer is too large/.test(String(e))) flush(batch, signal, trace, via, half);
        else batch.forEach((q) => q.fail(e));
      },
    );
  }
}

function batchRequests(signal?: AbortSignal, trace?: Trace, via?: Ask) {
  const queue: Queued[] = [];
  return async ({ method, params }: { method: string; params?: unknown[] }) => {
    const r = await new Promise<RpcResult>((done, fail) => {
      if (!queue.length) setTimeout(() => flush(queue, signal, trace, via), 5);
      queue.push({ method, params: params ?? [], done, fail });
    });
    if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
    return r.result;
  };
}

export const request = batchRequests();
const reader = (request: ReturnType<typeof batchRequests>) =>
  createPublicClient({ chain: bscTestnet, transport: custom({ request }, { retryCount: 0 }) });
export const client = reader(request);
/** Reads through another Nym identity. */
export const clientVia = (via: Ask) => reader(batchRequests(undefined, undefined, via));
/** Separate queues keep unrelated room polls out of a receipt's measurements. */
export const receiptReader = (what: string, batches: ReadBatch[]) => reader(batchRequests(undefined, {what, batches}));

export async function readSafe(safe: Address, signal?: AbortSignal): Promise<SafeState> {
  // A stopped inbox scan must never cancel another tab or action's batch.
  const rpc = signal ? reader(batchRequests(signal)) : client;
  const at = { address: safe, abi: safeAbi } as const;
  const [owners, threshold, nonce, balance, usdt] = await Promise.all([
    rpc.readContract({ ...at, functionName: 'getOwners' }),
    rpc.readContract({ ...at, functionName: 'getThreshold' }),
    rpc.readContract({ ...at, functionName: 'nonce' }),
    rpc.getBalance({ address: safe }),
    rpc.readContract({ address: USDT, abi: erc20Abi, functionName: 'balanceOf', args: [safe] }),
  ]);
  return { owners: [...owners], threshold: Number(threshold), nonce: Number(nonce), balance, usdt };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** MegaFuel approves larger transactions but then refuses to send them. */
const MAX_FREE_BYTES = 2048;

/** Free gas is optional: if MegaFuel says no or is down, the browser wallet pays as usual. */
const isFree = (tx: object) => request({ method: 'pm_isSponsorable', params: [tx] })
  .then((r) => (r as { sponsorable?: boolean } | null)?.sponsorable === true, () => false);

/** Signs in the page, so only the finished transaction leaves the browser. */
export async function send(me: PrivateKeyAccount, call: { to: Address; data?: Hex; value?: bigint }, allowSponsor = true, onSent?: (tx: Hex) => void): Promise<TransactionReceipt> {
  const [nonce, gasPrice, gas] = await Promise.all([
    client.getTransactionCount({ address: me.address, blockTag: 'pending' }),
    client.getGasPrice(),
    client.estimateGas({ account: me.address, ...call }),
  ]);
  const limit = (gas * 12n) / 10n;
  const sponsored = allowSponsor && await isFree({
    from: me.address, to: call.to, data: call.data ?? '0x', value: toHex(call.value ?? 0n), gas: toHex(limit),
  });
  const sign = (price: bigint) => me.signTransaction({
    ...call, chainId: bscTestnet.id, nonce, gasPrice: price, gas: limit, type: 'legacy',
  });
  const paidPrice = relayGasPrice(gasPrice);
  let raw = await sign(sponsored ? 0n : paidPrice);
  const free = sponsored && size(raw) <= MAX_FREE_BYTES;
  if (sponsored && !free) raw = await sign(paidPrice);
  const hash = keccak256(raw);
  try {
    if (free) await request({ method: 'pm_sendRawTransaction', params: [raw] });
    else await client.sendRawTransaction({ serializedTransaction: raw });
  } catch (e) {
    // A resent message can reach the chain twice; the second copy is refused but the first counts.
    if (!(await client.getTransaction({ hash }).catch(() => null))) throw e;
  }
  onSent?.(hash);
  for (let i = 0; i < 40; i++) {
    const receipt = await client.getTransactionReceipt({ hash }).catch(() => null);
    if (receipt?.status === 'reverted') throw new Error('BNB Chain rejected the transaction.');
    if (receipt) return receipt;
    await pause(2000);
  }
  throw new Error('BNB Chain has not confirmed the transaction yet. Check again before sending it twice.');
}
