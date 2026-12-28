import { decodeFunctionData, isAddressEqual, parseEventLogs, recoverAddress, size, slice, type Address, type Hex, type TransactionReceipt } from 'viem';
import { client, receiptReader, type ReadBatch } from './chain';
import { BATCH, isRealSafe, isUsdt, readBatch, readPrivate, readTransfer, type Note, type Payee, type Payment, paying, paymentHash, safeAbi, USDT } from './safe';

export type Proof = { safe: Address; to: Address; value: bigint; pays?: Payee[]; notes?: Note[]; token?: Address; signers: Address[]; threshold: number; owners: Address[]; block: bigint; batches: ReadBatch[] };

export async function knownSafe(address: Address, blockNumber?: bigint, rpc = client) {
  const [code, slot0] = await Promise.all([
    rpc.getCode({ address, blockNumber }),
    rpc.getStorageAt({ address, slot: '0x0', blockNumber }),
  ]);
  return isRealSafe(code, slot0);
}

/** What a Safe call pays, or null if it does anything else. */
export function readPayment(to: Address, value: bigint, data: Hex, operation: number): Omit<Payment, 'safe' | 'nonce'> | null {
  if (operation === 1) {
    const hidden = value === 0n && isAddressEqual(to, BATCH) ? readPrivate(data) : null;
    if (hidden) return { ...paying(hidden.pays, hidden.token), to: BATCH, value: hidden.pays.reduce((n, p) => n + BigInt(p.value), 0n).toString(), pays: hidden.pays, notes: hidden.notes };
    const batch = value === 0n && isAddressEqual(to, BATCH) ? readBatch(data) : null;
    return batch && { ...paying(batch.pays, batch.token), to: BATCH, pays: batch.pays };
  }
  if (operation !== 0) return null;
  if (data === '0x') return { to, value: value.toString() };
  const paid = value === 0n && isUsdt(to) ? readTransfer(data) : null;
  return paid && paying([paid], USDT);
}

/** Rebuilds the signed payment from chain data and recovers who signed it. Trusts nothing from the app. */
export async function verifyPayment(tx: Hex): Promise<Proof> {
  const batches: ReadBatch[] = [];
  const payment = receiptReader('Payment and receipt', batches);
  const [t, receipt] = await Promise.all([payment.getTransaction({ hash: tx }), payment.getTransactionReceipt({ hash: tx })]);
  if (receipt.status !== 'success' || !t.to) throw new Error('That transaction did not succeed.');
  const call = (() => {
    try { return decodeFunctionData({ abi: safeAbi, data: t.input }); } catch { return null; }
  })();
  if (call?.functionName !== 'execTransaction') throw new Error('That is not a Safe payment.');
  const [to, value, data, operation, , , , , , sigs] = call.args;
  const paid = readPayment(to, value, data, operation);
  if (!paid) throw new Error('That Safe transaction is not a payment in BNB or USDT.');
  const safe = t.to;
  if (!await knownSafe(safe, receipt.blockNumber, receiptReader('Safe contract', batches))) throw new Error('The sender is not a Safe 1.4.1 wallet, so this payment cannot be checked.');
  const done = parseEventLogs({ abi: safeAbi, logs: receipt.logs, eventName: 'ExecutionSuccess' })
    .find((l) => isAddressEqual(l.address, safe));
  if (!done) throw new Error('The Safe did not confirm this payment.');
  const at = { address: safe, abi: safeAbi } as const;
  // The signers as they were when it was paid: the team may have changed since.
  const then = { ...at, blockNumber: receipt.blockNumber } as const;
  const auth = receiptReader('Owners and threshold', batches);
  const [owners, threshold, next] = await Promise.all([
    auth.readContract({ ...then, functionName: 'getOwners' }),
    auth.readContract({ ...then, functionName: 'getThreshold' }),
    auth.readContract({ ...then, functionName: 'nonce' }),
  ]).catch(() => { throw new Error('This payment is too old for our BNB Chain node to check its signers.'); });
  let nonce = Number(next) - 1;
  while (nonce >= 0 && paymentHash({ ...paid, safe, nonce }) !== done.args.txHash) nonce--;
  if (nonce < 0) throw new Error('The signed payment does not match what was paid.');
  const signers: Address[] = [];
  for (let i = 0; i + 65 <= size(sigs); i += 65) {
    const who = await recoverAddress({ hash: done.args.txHash, signature: slice(sigs, i, i + 65) });
    if (owners.some((o) => isAddressEqual(o, who)) && !signers.some((s) => isAddressEqual(s, who))) signers.push(who);
  }
  if (signers.length < Number(threshold)) throw new Error('Not enough signers approved this payment.');
  return { ...paid, safe, value: BigInt(paid.value), signers, threshold: Number(threshold), owners: [...owners], block: receipt.blockNumber, batches };
}

/** A posted transaction ID alone isn't evidence that this slip was executed. */
export function executed(receipt: TransactionReceipt, safe: Address, hash: Hex) {
  return receipt.status === 'success' && parseEventLogs({
    abi: safeAbi, logs: receipt.logs, eventName: 'ExecutionSuccess',
  }).some((log) => isAddressEqual(log.address, safe) && log.args.txHash === hash);
}

export async function confirmsSlip(tx: Hex, safe: Address, hash: Hex) {
  const receipt = await client.getTransactionReceipt({ hash: tx });
  return executed(receipt, safe, hash) && knownSafe(safe, receipt.blockNumber);
}
