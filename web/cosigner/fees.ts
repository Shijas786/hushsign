import { decodeAbiParameters, decodeFunctionData, isAddressEqual, parseAbi, parseAbiParameters, zeroAddress, type Address, type Hex } from 'viem';
import { NATIVE, RELAY, relayFee, tooSmall } from '../src/core/pool';
import { USDT } from '../src/core/safe';

export const relayAbi = parseAbi([
  'struct Proof { uint256[2] pA; uint256[2][2] pB; uint256[2] pC; uint256[][] pubSignals; }',
  'struct Params { address processor; bytes data; }',
  'struct NoteData { bytes32 hint; bytes data; }',
  'function relay(Proof proof, Params params, NoteData[] notes) payable',
]);
export const payoutAbi = parseAbiParameters('address recipient, address feeRecipient, uint256 feeAmount, uint256 nativeGas');

/** The fee and net amount are bound into the proof. Never adjust a stale quote on the user's behalf. */
export function coversGas(data: Hex, gasPrice: bigint, relayer: Address) {
  const [proof, params] = decodeFunctionData({ abi: relayAbi, data }).args;
  const [recipient, feeTo, fee, gift] = decodeAbiParameters(payoutAbi, params.data);
  const [value] = proof.pubSignals[5];
  const [asset] = proof.pubSignals[6];
  if (asset !== BigInt(NATIVE) && asset !== BigInt(USDT)) return false;
  return !isAddressEqual(recipient, zeroAddress) && isAddressEqual(params.processor, RELAY) && gift === 0n &&
    (isAddressEqual(feeTo, zeroAddress) || isAddressEqual(feeTo, relayer)) &&
    !tooSmall(value, fee) && fee === relayFee(value, gasPrice, asset === BigInt(USDT) ? USDT : undefined);
}
