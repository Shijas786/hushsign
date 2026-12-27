import type { Address } from 'viem';
import relay from './relay.json';

/** Privacy Pools v2 on BSC testnet. There is no official deployment there, so these are 0xbow's contracts deployed by us. */
export const POOL: Address = '0x88c0f90Cf67C3b12379b94534CCe203ACdB6a010';
export const ENTRYPOINT: Address = '0x050B4F67F1dD4Dff0B0afF8498499Fc6bfd7b95b';
export const KEYSTORE: Address = '0xfF6CD5C7e9A488C081924342257fE0496D1cAA83';
export const ASP_REGISTRY: Address = '0x423C9244ba78c9E1A29C50e41B0A277B855802ef';
export const RELAY = relay.contract as Address;
export const POOL_BLOCK = 150808086n;
/** How the pool names BNB. */
export const NATIVE: Address = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';

/** Fixed gas budget for a single-note proof, not the transaction's final gas used. */
const RELAY_GAS = 1_000_000n;
/** BSC testnet nodes alternate between 0.05 and 0.1 gwei while the proof is built. */
export const relayGasPrice = (price: bigint) => price < 100_000_000n ? 100_000_000n : price;
/** Fixed testnet tariff, rounded up from 12.37 test USDT per test BNB. */
export const USDT_PER_BNB = 13n;
export const relayFee = (value: bigint, gasPrice: bigint, token?: string) =>
  value / 1000n + RELAY_GAS * gasPrice * (token ? USDT_PER_BNB : 1n);

/** Never leave a payee with less than a tenth of their note. */
export const tooSmall = (value: bigint, fee: bigint) => fee * 10n > value * 9n;
