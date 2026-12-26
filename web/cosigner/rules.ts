import { isAddressEqual, parseEther, type Address } from 'viem';
import { slipStatus, type Room, type SafeState, type Slip } from '../src/core/room';

/** What the Safe is given, and the most our signer will approve. */
export const ALLOWANCE = parseEther('0.00001');

/** Our signer only works in a new two-person Safe shared with the visitor who opened the room. */
export const isOurSafe = (room: Room, safe: SafeState, me: Address) =>
  Boolean(room.opener) && safe.threshold === 2 && safe.owners.length === 2 &&
  [room.opener!, me].every((a) => safe.owners.some((o) => isAddressEqual(o, a)));

/** The payment to approve next: small, from this Safe, and already signed by the visitor. */
export const toSign = (room: Room, address: Address, safe: SafeState, me: Address): Slip | undefined =>
  room.slips.find((s) => {
    const { state, valid } = slipStatus(s, safe, room.slips);
    return state === 'waiting' && isAddressEqual(s.payment.safe, address) && !s.payment.pays && !s.payment.token && BigInt(s.payment.value) <= ALLOWANCE &&
      valid.some((v) => isAddressEqual(v.by, room.opener!)) && !valid.some((v) => isAddressEqual(v.by, me));
  });
