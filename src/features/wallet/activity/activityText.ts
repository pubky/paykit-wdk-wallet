// Words for an on-chain activity item, shared by the Wallet tab's rows and
// Activity detail. Pure, unit tested.
import { BTC_CHAIN } from '../../../config/btcChain';
import { AAVE_FAUCET_FUNDING, EVM_CHAIN } from '../../../config/evmChain';
import type { ActivityItem } from '../../../wallet';

const ZERO_ADDRESS = /^0x0{40}$/i;

/**
 * A USD₮ transfer from the zero address is a mint: the Aave faucet. Only on
 * a build funded by that faucet: USD₮0 on Arbitrum is minted from the zero
 * address too, when it is bridged in, and that is not a test-token mint.
 */
export function isFaucetMint(item: ActivityItem): boolean {
  return faucetMintSource(item) !== undefined;
}

/** Where a faucet mint came from, for Activity detail's "From" row; undefined for anything else. */
export function faucetMintSource(item: ActivityItem): string | undefined {
  if (!AAVE_FAUCET_FUNDING || item.asset !== 'usdt' || item.direction !== 'in') return undefined;
  const minted = item.id.endsWith(':local:faucet') || (item.counterpartyAddress !== undefined && ZERO_ADDRESS.test(item.counterpartyAddress));
  return minted ? `Aave’s ${AAVE_FAUCET_FUNDING.testNetwork} test-token faucet` : undefined;
}

/** "Sent", "Received", "Test USD₮ minted". */
export function activityTitle(item: ActivityItem): string {
  if (isFaucetMint(item)) return 'Test USD₮ minted';
  return item.direction === 'in' ? 'Received' : 'Sent';
}

/** "Pending", "Confirmed", "Failed". */
export function activityStatusWords(item: ActivityItem): string {
  if (item.status === 'pending') return 'Pending';
  if (item.status === 'failed') return 'Failed';
  return 'Confirmed';
}

/** "Bitcoin (Mutinynet)", "Ethereum (Sepolia)", or the build's networks (src/config/btcChain.ts, src/config/evmChain.ts). */
export function networkName(item: ActivityItem): string {
  return item.chain === 'bitcoin' ? BTC_CHAIN.networkLabel : EVM_CHAIN.networkLabel;
}
