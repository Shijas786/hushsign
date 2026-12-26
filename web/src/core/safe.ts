import {
  concat, keccak256, slice, encodeFunctionData, hashTypedData, isAddressEqual, parseAbi, parseEventLogs,
  recoverAddress, size, zeroAddress, encodePacked, hexToBigInt, getAddress, decodeFunctionData, erc20Abi, isAddress, type Address, type Hex, type TransactionReceipt,
} from 'viem';

export const CHAIN_ID = 97;
const FACTORY: Address = '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67';
const SINGLETON: Address = '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762';
const FALLBACK: Address = '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99';

/** The Safe 1.4.1 contracts a real wallet can point at, and the code every 1.4.1 wallet shares. */
const SINGLETONS: Address[] = [SINGLETON, '0x41675C099F32341bf84BFc5382aF534df5C7461a'];
const WALLET_CODE: Hex = '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c';
export const isRealSafe = (code: Hex | undefined, slot0: Hex | undefined) =>
  Boolean(code && slot0 && keccak256(code) === WALLET_CODE &&
    SINGLETONS.some((s) => isAddressEqual(s, slice(slot0, 12))));

export const safeAbi = parseAbi([
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function nonce() view returns (uint256)',
  'event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)',
]);
const factoryAbi = parseAbi([
  'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address)',
  'event ProxyCreation(address indexed proxy, address singleton)',
]);

/** Safe's own contract for sending several payments in one transaction: all of them arrive, or none. */
export const BATCH: Address = '0x9641d764fc13c8B624c04430C7356C1C7C8102e2';
export const MAX_PAYEES = 12;
/** USDT on BSC testnet, with 18 decimals like BNB. It is the only token the app can sign for. */
export const USDT: Address = '0x337610d27c682E347C9cD60BD4b3b107C9d34dDd';
export const isUsdt = (a: unknown) => typeof a === 'string' && isAddress(a) && isAddressEqual(a, USDT);
const batchAbi = parseAbi(['function multiSend(bytes transactions) payable']);

export type Payee = { to: Address; value: string; name?: string };
/** With `pays`, `to` is the batch contract and `value` is the total. Without `token`, the payment is in BNB. */
export type Payment = { safe: Address; to: Address; value: string; nonce: number; pays?: Payee[]; token?: Address };
export const unit = (p: { token?: Address }) => (p.token ? 'USDT' : 'BNB');

export const paying = (payees: Payee[], token?: Address): Pick<Payment, 'to' | 'value' | 'pays' | 'token'> => ({
  ...(payees.length === 1 ? { to: payees[0].to, value: payees[0].value }
    : { to: BATCH, value: payees.reduce((n, p) => n + BigInt(p.value), 0n).toString(), pays: payees }),
  ...(token && { token }),
});

/** The longest payroll MegaFuel still pays gas for: a USDT row takes more bytes than a BNB row. */
export const freePayees = (token?: Address) => (token ? 6 : MAX_PAYEES);

const TRANSFER_BYTES = 68;
const transfer = (to: Address, value: string) =>
  encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, BigInt(value)] });

/** Reads a token transfer back, or null if the call does anything else. */
export function readTransfer(data: Hex): Payee | null {
  try {
    const call = decodeFunctionData({ abi: erc20Abi, data });
    if (call.functionName !== 'transfer') return null;
    const [to, amount] = call.args;
    const value = amount.toString();
    return transfer(to, value) === data.toLowerCase() ? { to: getAddress(to), value } : null;
  } catch {
    return null;
  }
}

/** What the Safe is asked to do. Only a payroll uses a delegate call, and only to the batch contract. */
function order(p: Payment) {
  if (!p.pays) {
    return p.token ? { to: p.token, value: 0n, data: transfer(p.to, p.value), operation: 0 }
      : { to: p.to, value: BigInt(p.value), data: '0x' as Hex, operation: 0 };
  }
  const packed = concat(p.pays.map((x) => encodePacked(
    ['uint8', 'address', 'uint256', 'uint256', 'bytes'],
    p.token ? [0, p.token, 0n, BigInt(TRANSFER_BYTES), transfer(x.to, x.value)] : [0, x.to, BigInt(x.value), 0n, '0x'])));
  return { to: BATCH, value: 0n, data: encodeFunctionData({ abi: batchAbi, args: [packed] }), operation: 1 };
}

/** Reads the payees back from a batch, or null if it does anything besides paying people in one currency. */
export function readBatch(data: Hex): { pays: Payee[]; token?: Address } | null {
  try {
    const [packed] = decodeFunctionData({ abi: batchAbi, data }).args;
    const token = hexToBigInt(slice(packed, 53, 85)) ? USDT : undefined;
    const length = token ? 85 + TRANSFER_BYTES : 85;
    const pays: Payee[] = [];
    for (let i = 0; i < size(packed); i += length) {
      const row = slice(packed, i, i + length, { strict: true });
      const to = getAddress(slice(row, 1, 21));
      const value = hexToBigInt(slice(row, 21, 53));
      if (hexToBigInt(slice(row, 0, 1)) || hexToBigInt(slice(row, 53, 85)) !== BigInt(length - 85)) return null;
      const paid = !token ? { to, value: value.toString() } : isUsdt(to) && !value ? readTransfer(slice(row, 85)) : null;
      if (!paid) return null;
      pays.push(paid);
    }
    return pays.length ? { pays, ...(token && { token }) } : null;
  } catch {
    return null;
  }
}

const field = (type: string, name: string) => ({ type, name });
export const safeTypedData = (p: Payment) => ({
  domain: { chainId: CHAIN_ID, verifyingContract: p.safe },
  types: {
    SafeTx: [
      field('address', 'to'), field('uint256', 'value'), field('bytes', 'data'),
      field('uint8', 'operation'), field('uint256', 'safeTxGas'), field('uint256', 'baseGas'),
      field('uint256', 'gasPrice'), field('address', 'gasToken'),
      field('address', 'refundReceiver'), field('uint256', 'nonce'),
    ],
  },
  primaryType: 'SafeTx' as const,
  message: {
    ...order(p), safeTxGas: 0n, baseGas: 0n,
    gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: BigInt(p.nonce),
  },
});

export const paymentHash = (p: Payment): Hex => hashTypedData(safeTypedData(p) as never);

export async function signedBy(p: Payment, sig: Hex, who: Address) {
  try {
    return isAddressEqual(await recoverAddress({ hash: paymentHash(p), signature: sig }), who);
  } catch {
    return false;
  }
}

export function createSafeCall(owners: Address[], threshold: number, salt: bigint) {
  const init = encodeFunctionData({
    abi: safeAbi, functionName: 'setup',
    args: [owners, BigInt(threshold), zeroAddress, '0x', FALLBACK, zeroAddress, 0n, zeroAddress],
  });
  return {
    to: FACTORY,
    data: encodeFunctionData({
      abi: factoryAbi, functionName: 'createProxyWithNonce', args: [SINGLETON, init, salt],
    }),
  };
}

export function createdSafe(receipt: TransactionReceipt): Address {
  const logs = parseEventLogs({ abi: factoryAbi, logs: receipt.logs, eventName: 'ProxyCreation' });
  const log = logs.find((l) => isAddressEqual(l.address, FACTORY));
  if (!log) throw new Error('The transaction did not create a Safe.');
  return log.args.proxy;
}

/** Safe requires signatures in ascending owner order. */
export function executeCall(p: Payment, sigs: { by: Address; sig: Hex }[]) {
  const { to, value, data, operation } = order(p);
  const sorted = [...sigs].sort((a, b) => (a.by.toLowerCase() < b.by.toLowerCase() ? -1 : 1));
  return {
    to: p.safe,
    data: encodeFunctionData({
      abi: safeAbi, functionName: 'execTransaction',
      args: [to, value, data, operation, 0n, 0n, 0n, zeroAddress, zeroAddress, concat(sorted.map((s) => s.sig))],
    }),
  };
}
