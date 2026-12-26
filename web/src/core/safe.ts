import {
  concat, keccak256, slice, encodeFunctionData, hashTypedData, isAddressEqual, parseAbi, parseEventLogs,
  recoverAddress, zeroAddress, type Address, type Hex, type TransactionReceipt,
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

export type Payment = { safe: Address; to: Address; value: string; nonce: number };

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
    to: p.to, value: BigInt(p.value), data: '0x' as Hex, operation: 0, safeTxGas: 0n, baseGas: 0n,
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
  const sorted = [...sigs].sort((a, b) => (a.by.toLowerCase() < b.by.toLowerCase() ? -1 : 1));
  return {
    to: p.safe,
    data: encodeFunctionData({
      abi: safeAbi, functionName: 'execTransaction',
      args: [p.to, BigInt(p.value), '0x', 0, 0n, 0n, 0n, zeroAddress, zeroAddress, concat(sorted.map((s) => s.sig))],
    }),
  };
}
