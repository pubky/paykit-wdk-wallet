# WDK example wallet

A React Native example wallet built on
[Tether WDK](https://wdk.tether.io/). WDK holds the keys and moves test
Bitcoin and test USD₮.

> **Testnet only. Not production software.** This repository is a reference
> for developers. Keys are stored with simple demo-grade protection. Never
> put real funds on a phrase from this app.

> **Paykit 0.2 is coming back in follow-up PRs.** The earlier version also
> used [Pubky Paykit](https://github.com/pubky/paykit-rs) 0.1 to pay people
> instead of addresses. That code is removed, and this version pays
> addresses only. [`docs/PLAN.md`](docs/PLAN.md) has the order of work.

## Status

What works today: create or restore a wallet, see balances, receive, send
with a fee quote, scan a payment code, mint test USD₮, and read activity.

Recorded for this version on 1 January 2027:

| Check | Result |
|---|---|
| `npm ci` and the WDK worklet bundle | Pass |
| Typecheck, lint and unit tests (23 suites, 219 tests) | Pass |
| `expo export`: Metro bundles the app for iOS and Android | Pass |
| `expo prebuild` generates the iOS and Android projects | Pass |
| Release build runs on an iPhone 17 simulator (iOS 26.5) | Pass |
| Release build runs on an Android API 36 emulator (arm64) | Pass |
| Create a wallet, and unlock it after a relaunch | Pass |
| Replace the wallet with the public test phrase; a misspelled phrase is refused | Pass |
| Balances, and both receive addresses | Pass |
| Bitcoin activity and its detail screen | Pass |
| Bitcoin and USD₮ sends, as far as the review screen | Pass |
| Wrong scan inputs are refused | Pass |
| Ethereum activity | Did not load (see below) |

**Not checked on this version:** sending a payment, minting test USD₮,
scanning with the camera or from a photo, and running on a physical phone.
An earlier version, on Expo SDK 55 and older WDK packages, moved real
testnet money in both assets in October 2026. That does not prove this
version does.

**Known limit: Ethereum history may not load.** On 1 January 2027,
Blockscout's public Sepolia API (`eth-sepolia.blockscout.com`) answered
every request with a browser check (HTTP 403). The app showed "Couldn't
load Ethereum history", while balances and Bitcoin history worked.

### Versions

| Package | Version |
|---|---|
| `expo` | 56.0.24 |
| `react-native` | 0.85.3 |
| `react` | 19.2.3 |
| `@tetherto/wdk` | 1.0.0-beta.24 |
| `@tetherto/wdk-react-native-core` | 1.0.0-beta.24 |
| `@tetherto/wdk-wallet-btc` | 1.0.0-beta.19 |
| `@tetherto/wdk-wallet-evm` | 1.0.0-beta.29 |
| `@tetherto/wdk-worklet-bundler` | 1.0.0-beta.15 |
| `react-native-bare-kit` | 0.14.5 |

All are pinned exactly in `package.json`.

**Keep `react-native-bare-kit` at 0.14.5.** It provides the runtime WDK
runs in. From 0.17 it leaves linking that runtime to the app, which WDK's
React Native package does not support yet.
[tetherto/wdk-react-native-core#140](https://github.com/tetherto/wdk-react-native-core/issues/140)
reports the result on Android: with 0.17 the app starts but importing a
wallet fails, and with 0.16 the worklet stops at start.
The `bare-*` versions under `overrides` in `package.json` belong to the
same set, so change them together.

### Upgrading from the Paykit 0.1 version

There is no migration. Start from a fresh install, and on iOS from an
erased simulator.

- **Bitcoin on per-contact accounts is no longer shown.** The old version
  gave each contact their own Bitcoin account. This one shows and spends
  account 0 only. The recovery phrase still controls the other accounts, at
  `m/84'/1'/0'/0/1` and up.
- **An old Pubky session secret can stay in the iOS Keychain**, because
  Keychain items survive an uninstall. This version neither reads nor
  deletes it. Erasing the simulator removes it.

## Features and where to see them

| Feature | Where in the app | Source |
|---|---|---|
| Create or restore a wallet from a recovery phrase | Onboarding > Your wallet | `src/features/onboarding/CreateOrRestoreScreen.tsx`, `src/wallet/useWalletLifecycle.ts` |
| Balances: Bitcoin, USD₮ and ETH for gas | Wallet tab | `src/features/wallet/WalletScreen.tsx`, `src/wallet/useWalletBalances.ts` |
| Receive: address and QR code | Wallet > Receive | `src/features/wallet/ReceiveScreen.tsx`, `src/features/wallet/receive/ReceiveCard.tsx` |
| Send with a fee quote | Wallet > Send | `src/features/wallet/SendScreen.tsx`, `src/features/wallet/send/SendReview.tsx`, `src/wallet/useSend.ts` |
| Scan a payment code: camera, photo or paste | Wallet > Scan | `src/features/wallet/scan/ScanQrScreen.tsx`, `src/features/wallet/scan/parseScannedCode.ts` |
| Transaction history | Wallet > Activity, Activity detail | `src/wallet/useActivity.ts`, `src/features/wallet/activity/ActivityRow.tsx` |
| Mint test USD₮ (Aave faucet) | You > Test funds | `src/features/wallet/GetTestUsdtButton.tsx`, `src/wallet/useUsdtFaucet.ts` |
| Show the recovery phrase | You > Recovery phrase | `src/features/you/RecoveryPhraseSection.tsx` |
| Networks and WDK versions in use | You > Network details | `src/features/you/NetworkDetailsSection.tsx` |

By default, Bitcoin runs on Mutinynet (a signet with 30-second blocks) and
USD₮ on Ethereum Sepolia, where ETH pays the gas.
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) explains how it fits
together.

## Run it

You need:

- Node 24.
- For iOS: Xcode 26.4 or later, and a simulator on iOS 16.4 or later (the
  app's minimum).
- For Android: JDK 17 and the Android SDK, with an arm64 emulator image.
  The app's minimum is API 29.

```sh
npm ci                           # also builds the WDK worklet bundle
npx expo start --dev-client      # one Metro server for both platforms
```

The app needs its own native build; Expo Go cannot run it. Build again only
after native dependencies or `app.json` change. On a 16 GB Mac, run one
build at a time: no Android emulator during the Xcode build, and no iOS
simulator during the Gradle build.

```sh
# iOS
npx expo prebuild --platform ios --clean
npx expo run:ios --device "<simulator name or UDID>" --no-bundler

# Android (set JAVA_HOME to your JDK 17)
npx expo prebuild --platform android --clean
(cd android && ./gradlew assembleDebug && ./gradlew --stop)
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb reverse tcp:8081 tcp:8081
```

Then open the dev client on Metro. These commands relaunch the app cold:

```sh
URL='exp+paykit-wdk-wallet://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081'
xcrun simctl terminate booted com.jasonvdb.paykitwdkwallet; xcrun simctl openurl booted "$URL"
adb shell am force-stop com.jasonvdb.paykitwdkwallet && \
  adb shell am start -a android.intent.action.VIEW -d "$URL" com.jasonvdb.paykitwdkwallet
```

After you edit `wdk.config.js`, run `npm run wdk-bundle` and relaunch cold:
the worklet does not hot reload. The bundle is JavaScript, so this needs no
native rebuild.

### Release builds

A release build holds its JavaScript, so it needs no Metro and has no
dev-tools button. It also leaves out the demo phrases described below.

```sh
# iOS
npx expo run:ios --configuration Release --device "<simulator name or UDID>" --no-bundler

# Android
(cd android && ./gradlew assembleRelease && ./gradlew --stop)
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

Never uninstall the app to get past a signing-key error on Android unless
you have the recovery phrase: uninstalling deletes the wallet.

### First launch

1. Tap **Get started**.
2. Tap **Create a new wallet** and write the recovery phrase down, or enter
   a phrase and tap **Restore**.
3. Tap **Go to wallet**.

Later launches unlock the wallet and go straight to the tabs.

On iOS, Keychain items survive an uninstall. After a reinstall, onboarding
finds the old wallet and offers to continue with it. Replacing it asks
first.

**Demo phrases (optional).** Dev builds can restore a phrase without
showing it on screen. Put `IOS_MNEMONIC` and `ANDROID_MNEMONIC` in
`.env.demo` (git-ignored), then write the prefill file:

```sh
touch .env.demo
node scripts/demo-env.mjs --generate-missing   # creates any missing phrase
```

Use test-only phrases. The funding scripts below read the same file.

### Deep links

Simulators cannot scan each other's screens, so the wallet screens also
open from links. They work after onboarding:

```sh
xcrun simctl openurl booted "paykitwdk://wallet"                       # also: you
xcrun simctl openurl booted "paykitwdk://receive?asset=usdt"           # or btc
xcrun simctl openurl booted "paykitwdk://send?to=<address>&asset=btc"  # fills the form; nothing is sent
xcrun simctl openurl booted "paykitwdk://scan"
adb shell am start -a android.intent.action.VIEW -d "paykitwdk://scan"
```

To test the scanner on a simulator, add a screenshot of a Receive screen to
the photo library, then tap **Choose a photo of a code**:

```sh
xcrun simctl addmedia booted receive-code.png
```

## Funding

A new wallet is empty. In the app, You > Test funds shows your Ethereum
address, links to the public faucets and has **Get 1,000 test USD₮**. That
button needs a little Sepolia ETH for gas first.

The scripts do the same from a computer. They read `.env.demo` and never
print a phrase or a token. The iOS demo wallet is the treasury: its
Ethereum account pays for the Sepolia scripts.

```sh
node scripts/fund-status.mjs                 # both wallets: BTC, ETH and USD₮
node scripts/fund-eth.mjs android 0.001      # Sepolia ETH from the treasury
node scripts/fund-usdt.mjs android 1000      # mint Aave test USD₮ (treasury pays gas)
node scripts/fund-btc.mjs --login            # GitHub login for the Mutinynet faucet, lasts 24 hours
node scripts/fund-btc.mjs ios 100000         # Mutinynet sats
```

Two steps need a person:

1. **Sepolia ETH for the treasury.** Run `node scripts/fund-status.mjs` to
   get the iOS wallet's Ethereum address, and send it about 0.05 Sepolia
   ETH from a public faucet, such as
   [Google Cloud's](https://cloud.google.com/application/web3/faucet/ethereum/sepolia).
2. **The Mutinynet faucet token.** `--login` prints a GitHub device code.
   Enter it at <https://github.com/login/device>. The script saves the
   token in `.env.demo`. The faucet gives at most 1,000,000 sats per GitHub
   user and IP address per day.

`node scripts/fund-status.mjs --contacts 3` also prints Bitcoin accounts 1
to 3, where the Paykit 0.1 version received money from contacts.

Background, as researched in October 2026:
[`docs/research/04-testnet-funding.md`](docs/research/04-testnet-funding.md).

## Run on Bitkit's networks

Two build-time switches move the wallet to the networks that Bitkit's Debug
builds use. Any unknown value stops the app at launch.

| Command | Bitcoin | USD₮ |
|---|---|---|
| `npm start` | Mutinynet | Ethereum Sepolia |
| `npm run start:bitkit-regtest` | Bitkit's staging regtest | Ethereum Sepolia |
| `npm run start:arbitrum-fork` | Mutinynet | A local fork of Arbitrum One |
| `npm run start:bitkit-demo` | Bitkit's staging regtest | A local fork of Arbitrum One |

Use a separate install for each mode. The guides are
[`docs/BITKIT-DEMO.md`](docs/BITKIT-DEMO.md) (Bitcoin) and
[`docs/BITKIT-USDT-FORK.md`](docs/BITKIT-USDT-FORK.md) (USD₮). Paying
Bitkit by pubky returns with Paykit 0.2.

## Checks

```sh
npm run typecheck
npm run lint
npm test
```

**Never capture a screen that shows the recovery phrase**, in a screenshot,
a recording or a test log.

Before you take other screenshots on iOS, quit the app and hide the dev
client's floating tools button, which covers the Testnet chip:

```sh
xcrun simctl spawn <udid> defaults write com.jasonvdb.paykitwdkwallet EXDevMenuShowFloatingActionButton -bool false
```

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): how the app is built.
- [`docs/DESIGN.md`](docs/DESIGN.md): colors, type, screens and wording.
- [`docs/PLAN.md`](docs/PLAN.md): decisions and the next PRs.
- [`docs/research/03-wdk.md`](docs/research/03-wdk.md): WDK research from
  October 2026.
