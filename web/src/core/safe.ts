import {
  concat, keccak256, slice, encodeFunctionData, hashTypedData, isAddressEqual, parseAbi, parseEventLogs,
  recoverAddress, size, zeroAddress, encodePacked, hexToBigInt, getAddress, decodeFunctionData, type Address, type Hex, type TransactionReceipt,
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
/** The longest list MegaFuel still pays gas for with four signatures. */
export const MAX_PAYEES = 12;
const batchAbi = parseAbi(['function multiSend(bytes transactions) payable']);

export type Payee = { to: Address; value: string; name?: string };
/** With `pays`, `to` is the batch contract and `value` is the total. */
export type Payment = { safe: Address; to: Address; value: string; nonce: number; pays?: Payee[] };

export const paying = (payees: Payee[]): Pick<Payment, 'to' | 'value' | 'pays'> => payees.length === 1
  ? { to: payees[0].to, value: payees[0].value }
  : { to: BATCH, value: payees.reduce((n, p) => n + BigInt(p.value), 0n).toString(), pays: payees };

/** What the Safe is asked to do. Only a payroll uses a delegate call, and only to the batch contract. */
function order(p: Payment) {
  if (!p.pays) return { to: p.to, value: BigInt(p.value), data: '0x' as Hex, operation: 0 };
  const packed = concat(p.pays.map((x) => encodePacked(
    ['uint8', 'address', 'uint256', 'uint256'], [0, x.to, BigInt(x.value), 0n])));
  return { to: BATCH, value: 0n, data: encodeFunctionData({ abi: batchAbi, args: [packed] }), operation: 1 };
}

/** Reads the payees back from a batch, or null if it does anything besides paying people. */
export function readBatch(data: Hex): Payee[] | null {
  try {
    const [packed] = decodeFunctionData({ abi: batchAbi, data }).args;
    const pays: Payee[] = [];
    for (let i = 0; i < size(packed); i += 85) {
      const row = slice(packed, i, i + 85, { strict: true });
      if (hexToBigInt(slice(row, 0, 1)) || hexToBigInt(slice(row, 53))) return null;
      pays.push({ to: getAddress(slice(row, 1, 21)), value: hexToBigInt(slice(row, 21, 53)).toString() });
    }
    return pays.length ? pays : null;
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
