// Call data for the Aave Sepolia faucet: `mint(address token, address to, uint256 amount)`.
//
// WDK's EVM account can send a raw transaction with `data`, so the wallet
// mints its own test USD₮ instead of depending on a web faucet. The account
// needs a little Sepolia ETH for gas.
//
// Trust boundary: WDK's EVM `sendTransaction` (allowed in wdk.config.js)
// signs ANY call data, including an ERC-20 approve() that hands the
// wallet's tokens to someone else. This file is the only place that gives it
// call data, and isAllowedContractCall says exactly which call that is:
// the faucet's mint, with no ETH attached, and only on a build whose test
// USD₮ comes from the Aave faucet (Sepolia). On any other chain, nothing:
// what lives at the faucet's address there is unknown. useUsdtFaucet
// checks it before it signs. Plain ETH sends go through WDK's `send`,
// which takes no data. Paykit's USD₮ payments use `signTransaction` instead,
// with the call data of a transfer (src/paykit/method/usdt/transaction.ts).
import {
  AAVE_FAUCET_MAX_MINT_UNITS,
  AAVE_FAUCET_MINT_SELECTOR,
  AAVE_SEPOLIA_FAUCET,
  SEPOLIA_USDT,
} from '../config/chains';
import { AAVE_FAUCET_FUNDING } from '../config/evmChain';
import { encodeAddressWord, encodeUintWord } from './abiWords';
import { sameEvmAddress } from './addressFormat';

/** Default amount for "Get test USD₮": 1,000 USD₮ in micro-units. */
export const DEFAULT_FAUCET_MINT_UNITS = 1_000n * 10n ** 6n;

/** ABI-encode `mint(token, to, amount)` for the Aave faucet. */
export function encodeFaucetMint(token: string, to: string, amount: bigint): string {
  if (amount <= 0n || amount > AAVE_FAUCET_MAX_MINT_UNITS) {
    throw new Error('The faucet mints between 0 and 10,000 tokens per call');
  }
  return AAVE_FAUCET_MINT_SELECTOR + encodeAddressWord(token) + encodeAddressWord(to) + encodeUintWord(amount);
}

/** The transaction WDK sends to mint test USD₮ to `to`. */
export function usdtFaucetTransaction(to: string, amount: bigint = DEFAULT_FAUCET_MINT_UNITS) {
  return {
    to: AAVE_SEPOLIA_FAUCET,
    value: '0',
    data: encodeFaucetMint(SEPOLIA_USDT, to, amount),
  };
}

/**
 * The one contract call this app may sign: the Aave faucet's mint, sending
 * no ETH, on an Aave faucet build. Anything else with `data` is refused
 * (see the header).
 */
export function isAllowedContractCall(tx: { to: string; value: string; data: string }): boolean {
  return (
    AAVE_FAUCET_FUNDING !== undefined &&
    sameEvmAddress(tx.to, AAVE_SEPOLIA_FAUCET) &&
    tx.value === '0' &&
    tx.data.toLowerCase().startsWith(AAVE_FAUCET_MINT_SELECTOR) &&
    tx.data.length === AAVE_FAUCET_MINT_SELECTOR.length + 3 * 64
  );
}
