// Worklet bundle config, read by `wdk-worklet-bundler generate` (npm postinstall).
//
// WDK does not run in Hermes. The bundler packs these wallet modules into a
// separate Bare runtime (react-native-bare-kit) that the app talks to over RPC.
// The keys under `networks` must match the keys in src/config/wdk.ts.
//
// `allowedMethods` limits which account methods the app can call over that
// RPC bridge. Without it, any method is callable, including key export.
// Keep it to what the app calls; src/config/__tests__/wdkConfig.test.ts pins
// the exact list, so a wider permission fails a test. After editing, run
// `npx wdk-worklet-bundler generate` and cold-relaunch the app (the worklet
// does not hot reload).
/** @type {import('@tetherto/wdk-worklet-bundler').WdkBundleConfig} */
module.exports = {
  networks: {
    ethereum: { package: '@tetherto/wdk-wallet-evm' },
    bitcoin: { package: '@tetherto/wdk-wallet-btc' },
  },
  // Required by the worklet before WDK loads. bare-tls-socket-methods
  // (worklet/bare-tls-socket-methods, a `file:` dependency so the bundler
  // can resolve it) adds the socket methods Electrum over TLS needs.
  preloadModules: ['bare-tls-socket-methods'],
  allowedMethods: {
    ethereum: {
      methods: [
        'getAddress',
        'getBalance', // ETH balance
        'getTokenBalance', // USD₮ balance
        'getTokenBalances', // WDK's balance hooks batch token reads
        'quoteSendTransaction', // ETH send fee
        // General on-chain authority: it signs any call data (an ERC-20
        // approve() included). The app sends call data from one place only,
        // the Aave faucet mint, behind isAllowedContractCall
        // (src/wallet/faucet.ts). ETH sends use WDK's `send`, which takes no
        // data.
        'sendTransaction',
        'quoteTransfer', // USD₮ send fee
        'transfer', // USD₮ (ERC-20) send
        // Read-only: a transaction's finality, success and receipt logs.
        // Activity reads the receipt of our own pending sends until
        // Blockscout lists them (src/wallet/useActivity.ts).
        'getTransaction',
        // 'signTypedData' is left out on purpose: nothing calls it now, and
        // an EIP-712 signature can authorize spending off chain (an ERC-20
        // permit, for one). Payment proofs must restore it together with its guard:
        // every call behind isErc20PaymentTypedData
        // (src/wallet/erc20PaymentProof.ts).
      ],
    },
    bitcoin: {
      methods: [
        'getAddress',
        'getBalance',
        'quoteSendTransaction', // BTC send fee
        'sendTransaction', // BTC send
        'getTransfers', // BTC history
        'getMaxSpendable', // Max on the Send screen
      ],
    },
  },
};
