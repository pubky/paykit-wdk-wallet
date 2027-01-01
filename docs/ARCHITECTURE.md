# Architecture

The app has one engine and one UI:

- **Tether WDK** holds the keys and moves the money. It runs in a separate
  Bare JavaScript runtime (a "worklet") that the app talks to over RPC.
- The **React Native UI** talks to it through a small service layer,
  `src/wallet`.

Paykit 0.2 is not here yet. [PLAN.md](PLAN.md) says which PR adds what.

## Data flow

```text
  React Native (Hermes)
  ┌────────────────────────────────────────────────────────────┐
  │ Screens          src/features/<feature>/*Screen.tsx        │
  │    │ built from  src/ui (tokens, Text, Button, Row, ...)   │
  │    ▼                                                       │
  │ Wallet service   src/wallet (hooks and pure helpers)       │
  │    │                    │                                  │
  │    ▼                    └─▶ fetch: esplora (fee rates and  │
  │ wdk-react-native-core       block times), Blockscout       │
  └────┼─────────────────────── (Ethereum history) ────────────┘
       │ RPC, limited to allowedMethods in wdk.config.js
       ▼
  WDK in a Bare worklet (react-native-bare-kit)
    keys, signing, Electrum (Bitcoin), JSON-RPC (Ethereum)
```

For a payment, the app sends addresses and amounts and gets back fees and
hashes. Signing happens in the worklet. The screens hold the recovery phrase
only when the person asks to see it or types one in.

## Module map

| Path | What it does |
|---|---|
| `src/App.tsx` | Providers from the outside in: safe area, `WdkAppProvider`, fonts, `NavigationContainer`. |
| `src/config/chains.ts` | Chain constants, with no imports. |
| `src/config/btcChain.ts`, `src/config/evmChain.ts` | The build's Bitcoin and EVM profiles (see "Chain modes"). |
| `src/config/wdk.ts` | WDK runtime config, `WALLET_ID` and asset descriptors. Network keys must match `wdk.config.js`. |
| `src/config/sync.ts` | The balance and activity polling interval. |
| `src/config/demo.ts` | Dev-only prefill from the git-ignored `demo.local.ts`. |
| `src/config/versions.ts` | WDK versions for You > Network details. A unit test keeps them in step with `package.json`. |
| `src/settings/appSettings.ts` | The onboarding flag, in plain MMKV. |
| `src/wallet/` | The wallet service. |
| `src/ui/` | The design system from [DESIGN.md](DESIGN.md). |
| `src/navigation/` | Routes, the launch gate, onboarding stack, tabs and deep links. |
| `src/features/onboarding/` | Welcome, create or restore, write the phrase down, ready. |
| `src/features/wallet/` | The Wallet tab, Send (`send/`), Receive (`receive/`), Scan (`scan/`) and Activity (`activity/`). |
| `src/features/you/` | The You tab: test funds, recovery phrase, network details. |
| `wdk.config.js` | Which WDK modules go into the worklet, and which account methods the app may call. |
| `worklet/bare-tls-socket-methods/` | Adds the socket methods that Electrum over TLS needs. |
| `plugins/withMmkvBackupExclusion.js` | Expo config plugin that keeps MMKV files out of iOS backups. |
| `scripts/` | Demo prefill, funding, and the Arbitrum fork's RPC shim. |

`RootNavigator` is the launch gate. It waits for WDK, unlocks the wallet
once, then shows onboarding or the tabs. The tabs need both a finished
onboarding and an unlocked wallet.

## Chain modes

Two build-time switches pick the networks. Expo puts `EXPO_PUBLIC_*` values
into the bundle, so a running app cannot change them. An unknown value
stops the app at launch.

| Switch | Unset | Other value |
|---|---|---|
| `EXPO_PUBLIC_BTC_CHAIN` | Mutinynet | `bitkit-regtest`: Bitkit's staging regtest ([BITKIT-DEMO.md](BITKIT-DEMO.md)) |
| `EXPO_PUBLIC_EVM_CHAIN` | Ethereum Sepolia | `arbitrum-fork`: a local Anvil fork of Arbitrum One ([BITKIT-USDT-FORK.md](BITKIT-USDT-FORK.md)) |

`BTC_CHAIN` and `EVM_CHAIN` are each one profile object. Every value that
differs between networks comes from them: servers, token, explorer, history
API, address rules, where test funds come from, WDK's asset ids and the
words on screen. Nothing else should name a network.

The profiles also hold `endpointId`, `proofFormat` (Bitcoin) and
`paymentTime` (EVM). Nothing reads these until Paykit 0.2 returns.

Nothing at runtime stops you from switching the mode of an existing
install, and every mode uses the same `WALLET_ID`. Use a separate install
for each mode.

## Wallet service (`src/wallet`)

WDK's React Native package is built on hooks, so the service is a set of
hooks plus pure helpers. Import them from `src/wallet`. Amounts are
`bigint` in base units (sats, USD₮ micro-units, wei); `amounts.ts` formats
and parses them.

| Hook | What it gives |
|---|---|
| `useWalletLifecycle` | Status, create, restore, unlock, and reading the phrase. Restoring checks the phrase's words and checksum (`recoveryPhrase.ts`), then deletes the wallet already on the device, so callers must ask first. |
| `useWalletAddresses` | Account 0's Bitcoin and Ethereum addresses. |
| `useWalletBalances` | BTC, USD₮ and ETH, polled every 15 seconds while the app is active. |
| `useSend` | `quote`, `send` and `maxBtcAmount`. |
| `useActivity` | History, newest first. |
| `useUsdtFaucet` | Mints test USD₮ from Aave's Sepolia faucet. |

### What the app may ask WDK to do

`allowedMethods` in `wdk.config.js` is the full list of account methods the
app can call. Without it, any method is callable, including key export.
`src/config/__tests__/wdkConfig.test.ts` pins the exact list.

`sendTransaction` on Ethereum signs any call data. The app sends call data
from one place only, the faucet mint, and `isAllowedContractCall`
(`src/wallet/faucet.ts`) refuses every other call. On a build that does not
use Aave's faucet, it refuses all of them.

### Activity

- **Bitcoin** comes from WDK's `getTransfers` (Electrum). It returns the
  oldest transfers first and stops at `limit`, so the app asks for up to
  1,000 and keeps the newest 25. Electrum gives a block height but no time,
  so the app reads each block time once from esplora.
- **Ethereum** comes from Blockscout's public API, because WDK's EVM module
  has no history call. The Arbitrum fork has no such API. On 1 January 2027
  Blockscout answered every request with a browser check (HTTP 403), so
  Ethereum history did not load.
- **Sends from this launch** are kept in memory (the latest 50) and merged
  in until an indexer lists them. Blockscout can take a minute or more, so
  the app asks WDK for the receipt of a pending Ethereum send and marks it
  confirmed or failed.

### Dropped connections

WDK's Bitcoin client reconnects only twice per session by default.
`src/config/wdk.ts` makes it keep trying, one second after each close. A
Bitcoin history read that hits a dropped connection is tried once more
after 1.5 seconds (`electrumRetry.ts`). A send is never retried.

Balances and history keep their last values when a poll fails. The screen
reports a failure only after two failed polls with nothing to show, or four
with older data (`failureStreak.ts`).

### Electrum over TLS

WDK's Electrum library calls `setTimeout`, `setKeepAlive` and `setNoDelay`
on its socket. In the worklet, the TLS socket lacks them, so every TLS
connection fails. `worklet/bare-tls-socket-methods` adds them, and
`wdk.config.js` loads it before WDK. Only the regtest mode uses TLS;
Mutinynet uses plain TCP. Remove the shim when `bare-tls` has these methods.

### Kept for PR 3

These parts have tests but are not, or not fully, used today. They stay
because PR 3 needs them for payment proofs:

| Code | Purpose | Used today |
|---|---|---|
| `erc20PaymentProof.ts`, with its test vectors | Build, hash and check the signed proof of a USD₮ payment. Includes the guard `isErc20PaymentTypedData`. | No |
| `paymentEvidence.ts` | Turn WDK's answers into facts a proof check needs. | `evmTransactionFrom` and `sendOutcomeOf`, by Activity |
| `txid.ts` | Transaction id formats. | All but the lowercase checks |
| `toPaykitDecimal`, `fromPaykitDecimal` in `amounts.ts` | Convert amounts to and from decimal strings. | No |
| The POST option in `http.ts` | Direct JSON-RPC calls. | No |
| `accountIndex` on `ActivityItem` | Which account a transaction used. | Always 0 |

`signTypedData` is not in `allowedMethods`. An EIP-712 signature can
authorize spending, so PR 3 must add it back only together with its guard.

## The Send flow

`SendScreen` has three steps: compose, review and sent.

1. **Compose.** `send/AddressRecipientField.tsx` checks the address for the
   chosen asset. The amount is checked against the balance.
2. **Review.** WDK quotes the fee. `checkAffordable` checks amount plus fee
   for Bitcoin, and ETH for gas for USD₮.
3. **Sent.** The hash and an explorer link, where the network has one.

Four rules keep this safe:

- **Review what you send.** Tapping Review freezes the asset, recipient and
  amount with the quote. Send uses that frozen copy, never the live inputs.
- **No double sends.** A ref guards every handler, so a second tap before
  React renders does nothing.
- **Unknown is not failed.** A send can time out after it was broadcast.
  `sendFailureFor` treats every error it does not recognize as "may have
  been sent". The screen then offers Activity, not a retry.
- **Contracts are not recipients.** The USD₮ token and the Aave faucet are
  refused in the address check and again in `useSend`.

**Fees.** For Bitcoin, `quote` reads the recommended rate from esplora and
passes it to WDK, and `send` uses the same rate. If that read fails, WDK
picks a rate and the review shows none. For USD₮ and ETH, WDK returns the
*most* a transaction can cost, both in the quote and after sending, so the
app labels it as a maximum. Activity shows the exact fee once WDK returns the
receipt or Blockscout reports it.

## Scanning

`scan/ScanQrScreen.tsx` reads a code from the camera, a photo or pasted
text. `scan/parseScannedCode.ts` (pure, unit tested) decides what it means.

A code is untrusted input, so the parser accepts only these:

- a bare address for the build's networks;
- `bitcoin:` (BIP-21) and `ethereum:` (EIP-681) codes;
- `paykitwdk://send` links to an address.

It refuses mainnet Bitcoin addresses, other EVM chain ids, other tokens,
token contracts and text over 2,048 characters. Codes that name a person (a
pubky or a contact link) get their own message. Amounts in codes are
ignored: the person types the amount and reviews the fee.

An `ethereum:` code without a chain id is read as the build's own chain. A
bare `0x…` address does not name a chain at all. Both are safe only because
every mode is a test network.

Scanned content is never logged. The URI rules live in
`src/wallet/addressFormat.ts`, which the scanner and the Send screen share.

## Storage and secrets

| Data | Where | Notes |
|---|---|---|
| Recovery phrase (WDK's seed) | Encrypted, in the Keychain or Keystore | Read only to show it. Never logged. |
| WDK's wallet list, cached addresses and balances | WDK's MMKV file | Not secret, but private. Its key comes from a fixed identifier, so treat it as readable. |
| Onboarding flag | Plain MMKV, `app-settings` | Not secret. |
| Sends from this launch, block times | Memory only | Lost on restart. |

On iOS, Keychain items survive an uninstall but MMKV files do not. After a
reinstall, the launch gate finds the seed and onboarding offers to continue
with that wallet.

An install of the Paykit 0.1 version can leave a Pubky session secret
(`paykit-session`) and a storage key (`paykit-state-encryption-key`) in the
iOS Keychain. This version does not read or delete them.

**Showing the phrase.** You > Recovery phrase asks first. Onboarding shows
a new phrase after a tap. Both hold it with `useForegroundSecret`, which
drops it when the app leaves the foreground. The app never copies it to the
clipboard. Pasting a phrase into Restore empties the clipboard.

**Screen capture.** While a phrase is on screen or being typed,
`useScreenCaptureBlock` blocks capture through `expo-screen-capture`. On
Android this sets `FLAG_SECURE`. On iOS it blanks screenshots and
recordings and blurs the app switcher. `simctl io screenshot` bypasses the
iOS protection, so never capture a simulator that shows a phrase.

**Device backups.** Android's `allowBackup` is false. On iOS,
`plugins/withMmkvBackupExclusion.js` excludes `Documents/mmkv` from backups
at every launch. Android 12's device-to-device transfer is not blocked.

**Logging.** ESLint forbids `console.log` in the app. Never log a phrase, a
scanned code or a raw error that may hold one.

## Funding

The scripts in `scripts/` read the git-ignored `.env.demo` and derive the
demo wallets' addresses on the same paths as WDK, with an empty passphrase:

| Chain | Path |
|---|---|
| ETH and USD₮ | `m/44'/60'/0'/0/0` |
| Bitcoin (Mutinynet and regtest) | `m/84'/1'/0'/0/0` |

The iOS demo wallet's Ethereum account is the treasury that pays for the
Sepolia scripts. `ethers` and `@scure/base` are dev dependencies for these
scripts; the app does not import them. The [README](../README.md#funding) has the
commands.

`scripts/fund-fork.mjs` and `scripts/arbitrum-fork-rpc.mjs` read no
`.env.demo` and no secrets. They talk only to a node on this computer.

The scripts choose a chain from their own arguments, never from the app's
`EXPO_PUBLIC_*` switches. `src/config/__tests__/chains.test.ts` checks that,
and that the constants in the scripts match `src/config/chains.ts`.

## Rules for developing

- After editing `wdk.config.js`, run `npm run wdk-bundle` and relaunch the
  app cold. The worklet does not hot reload.
- Treat a new entry in `allowedMethods` as a security decision. Update the
  test that pins the list in the same change.
- Keep amounts as `bigint` until they are formatted for display.
- Read network values from `BTC_CHAIN` and `EVM_CHAIN`, not from a constant
  for one network.
- Do not change `WALLET_ID`, the bundle id or the Android package. Existing
  installs would lose their wallet.
- Keep WDK, `react-native-bare-kit` and the `bare-*` overrides in step. The
  [README](../README.md#versions) says why bare-kit is pinned.
- Features share code only through `src/ui` and `src/wallet`, with two
  exceptions: onboarding uses `RecoveryPhraseSection` from `you`, and You
  uses `GetTestUsdtButton` from `wallet`.
