// Chain constants for the test networks the wallet uses, plus Arbitrum
// One's chain id and token, which the local fork keeps.
//
// This file has no imports on purpose: pure logic (amount formatting,
// endpoint payload checks, faucet call data) imports it and is unit tested
// in Node, where the WDK native modules do not exist.
// src/config/wdk.ts builds the WDK runtime configuration from these values,
// and src/config/btcChain.ts and src/config/evmChain.ts pick which Bitcoin
// and EVM networks are active.

/**
 * Bitcoin on Mutinynet, a signet with 30 s blocks.
 *
 * Mutinynet's Electrum TLS port (50002) has an expired certificate, so we use
 * plain TCP on 50001. That is fine for public testnet data, never for mainnet.
 */
export const MUTINYNET_ELECTRUM = {
  host: 'electrum.mutinynet.com',
  port: 50001,
  protocol: 'tcp',
} as const;

/**
 * Bitcoin regtest on Bitkit's staging stack (Blocktank): the network a stock
 * Bitkit iOS Debug build uses. Blocks are mined on demand. This Electrum
 * server has a valid TLS certificate. The esplora API has the fee rate and a
 * transaction's status like Mutinynet's (see MUTINYNET_API), but answers 404 to
 * `/tx/<txid>/outspend/<vout>` and `/address/<address>/txs/chain/<txid>`.
 * docs/BITKIT-DEMO.md says what that means for payments.
 */
export const BITKIT_REGTEST_ELECTRUM = {
  host: 'electrs.bitkit.stag0.blocktank.to',
  port: 9999,
  protocol: 'tls',
} as const;
export const BITKIT_REGTEST_API = 'https://mempool.bitkit.stag0.blocktank.to/api';
export const BITKIT_REGTEST_EXPLORER = 'https://mempool.bitkit.stag0.blocktank.to';

/** Fallback if Mutinynet is down: Bitcoin testnet4 over Electrum TLS. */
export const TESTNET4_ELECTRUM = {
  host: 'mempool.space',
  port: 40002,
  protocol: 'tls',
} as const;

/** Ethereum Sepolia. */
export const SEPOLIA_CHAIN_ID = 11155111;
/**
 * The RPC needs two things, and some public ones lack one of them:
 * - It keeps old receipts: a payee can check a payment long after it was made.
 * - It takes a broadcast right after a burst of reads, which is how we pay.
 * This one had receipts that were 40 days old, and took such broadcasts, when
 * checked on 2027-01-01.
 */
export const SEPOLIA_RPC = 'https://rpc.sepolia.ethpandaops.io';

/** Aave's test USDT on Sepolia (6 decimals). Anyone can mint it through the Aave faucet. */
export const SEPOLIA_USDT = '0xaA8E23Fb1079EA71e0a56F48a2aA51851D8433D0';

/**
 * Arbitrum One, the chain Bitkit's USD₮ runs on. The local fork
 * (EXPO_PUBLIC_EVM_CHAIN=arbitrum-fork) is Anvil forking it on this
 * computer, so it keeps the same chain id and token.
 */
export const ARBITRUM_ONE_CHAIN_ID = 42161;
export const ARBITRUM_FORK_RPC = 'http://127.0.0.1:18545';

/** USD₮0 on Arbitrum One (6 decimals). */
export const ARBITRUM_USDT0 = '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9';

/**
 * Aave V3 Sepolia faucet. `mint(address token, address to, uint256 amount)` is
 * permissionless on Sepolia; one call mints at most 10,000 tokens. The caller
 * pays gas in Sepolia ETH.
 */
export const AAVE_SEPOLIA_FAUCET = '0xC959483DBa39aa9E78757139af0e9a2EDEb3f42D';
export const AAVE_FAUCET_MINT_SELECTOR = '0xc6c3bbe6';
export const AAVE_FAUCET_MAX_MINT_UNITS = 10_000n * 10n ** 6n;

/**
 * Public faucets, opened from You > Test funds. Both need a person (a login
 * or a captcha), which is why the app links to them instead of calling them.
 * Sepolia ETH pays gas for USD₮ transfers and the "Get test USD₮" mint.
 */
export const SEPOLIA_ETH_FAUCET_URL = 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia';
export const MUTINYNET_FAUCET_URL = 'https://faucet.mutinynet.com';

/** Block explorers, for links the user can open. */
export const MUTINYNET_EXPLORER = 'https://mutinynet.com';
export const SEPOLIA_EXPLORER = 'https://sepolia.etherscan.io';

/**
 * Mutinynet's keyless esplora API (the mempool.space software). WDK has no
 * call for the current fee rate or a transaction's block time, so the
 * wallet reads both here: `/v1/fees/recommended` and `/tx/<txid>/status`.
 */
export const MUTINYNET_API = 'https://mutinynet.com/api';

/**
 * Keyless Blockscout API for Sepolia. WDK's EVM module has no history call,
 * so the wallet reads EVM activity from here (fetchEvmActivity in src/wallet/useActivity.ts).
 */
export const SEPOLIA_BLOCKSCOUT_API = 'https://eth-sepolia.blockscout.com/api/v2';
