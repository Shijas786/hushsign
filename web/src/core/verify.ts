import { decodeFunctionData, isAddressEqual, parseEventLogs, recoverAddress, size, slice, type Address, type Hex } from 'viem';
import { client } from './chain';
import { BATCH, isRealSafe, readBatch, type Payee, paymentHash, safeAbi } from './safe';

export type Proof = { safe: Address; to: Address; value: bigint; pays?: Payee[]; signers: Address[]; threshold: number; owners: Address[]; block: bigint };

export async function knownSafe(address: Address, blockNumber?: bigint) {
  const [code, slot0] = await Promise.all([
    client.getCode({ address, blockNumber }),
    client.getStorageAt({ address, slot: '0x0', blockNumber }),
  ]);
  return isRealSafe(code, slot0);
}

/** Rebuilds the signed payment from chain data and recovers who signed it. Trusts nothing from the app. */
export async function verifyPayment(tx: Hex): Promise<Proof> {
  const [t, receipt] = await Promise.all([client.getTransaction({ hash: tx }), client.getTransactionReceipt({ hash: tx })]);
  if (receipt.status !== 'success' || !t.to) throw new Error('That transaction did not succeed.');
  const call = (() => {
    try { return decodeFunctionData({ abi: safeAbi, data: t.input }); } catch { return null; }
  })();
  if (call?.functionName !== 'execTransaction') throw new Error('That is not a Safe payment.');
  const [to, value, data, operation, , , , , , sigs] = call.args;
  const pays = operation === 1 && value === 0n && isAddressEqual(to, BATCH) ? readBatch(data) ?? undefined : undefined;
  if (!pays && (data !== '0x' || operation !== 0)) throw new Error('That Safe transaction is not a plain payment.');
  const safe = t.to;
  if (!await knownSafe(safe, receipt.blockNumber)) throw new Error('The sender is not a Safe 1.4.1 wallet, so this payment cannot be checked.');
  const done = parseEventLogs({ abi: safeAbi, logs: receipt.logs, eventName: 'ExecutionSuccess' })
    .find((l) => isAddressEqual(l.address, safe));
  if (!done) throw new Error('The Safe did not confirm this payment.');
  const at = { address: safe, abi: safeAbi } as const;
  // The signers as they were when it was paid: the team may have changed since.
  const then = { ...at, blockNumber: receipt.blockNumber } as const;
  const [owners, threshold, next] = await Promise.all([
    client.readContract({ ...then, functionName: 'getOwners' }),
    client.readContract({ ...then, functionName: 'getThreshold' }),
    client.readContract({ ...then, functionName: 'nonce' }),
  ]).catch(() => { throw new Error('This payment is too old for our BNB Chain node to check its signers.'); });
  const total = pays ? pays.reduce((n, p) => n + BigInt(p.value), 0n) : value;
  const base = { safe, to, value: total.toString(), pays };
  let nonce = Number(next) - 1;
  while (nonce >= 0 && paymentHash({ ...base, nonce }) !== done.args.txHash) nonce--;
  if (nonce < 0) throw new Error('The signed payment does not match what was paid.');
  const signers: Address[] = [];
  for (let i = 0; i + 65 <= size(sigs); i += 65) {
    const who = await recoverAddress({ hash: done.args.txHash, signature: slice(sigs, i, i + 65) });
    if (owners.some((o) => isAddressEqual(o, who)) && !signers.some((s) => isAddressEqual(s, who))) signers.push(who);
  }
  if (signers.length < Number(threshold)) throw new Error('Not enough signers approved this payment.');
  return { safe, to, value: total, pays, signers, threshold: Number(threshold), owners: [...owners], block: receipt.blockNumber };
}

/** A posted transaction ID alone isn't evidence that this slip was executed. */
export async function confirmsSlip(tx: Hex, safe: Address, hash: Hex) {
  const receipt = await client.getTransactionReceipt({ hash: tx });
  return receipt.status === 'success' && parseEventLogs({
    abi: safeAbi, logs: receipt.logs, eventName: 'ExecutionSuccess',
  }).some((log) => isAddressEqual(log.address, safe) && log.args.txHash === hash)
    && knownSafe(safe, receipt.blockNumber);
}
