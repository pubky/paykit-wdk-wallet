# WDK example wallet

A React Native example wallet built on
[Tether WDK](https://wdk.tether.io/) and
[Pubky Paykit](https://github.com/pubky/paykit-rs) 0.2. WDK holds the keys
and moves test Bitcoin and test USD₮. Paykit connects the wallet to its
user's pubky, a public key that people can know them by, and lets them ask
other people for money and pay them.

> **Testnet only. Not production software.** This repository is a reference
> for developers. Keys are stored with simple demo-grade protection. Never
> put real funds on a phrase from this app.

> **Checked on an Android emulator only.** Contacts, requests, payments to
> people, backup and restore have not run on iOS or on a physical phone. See
> [Status](#status).

## Status

What the app does: create or restore a wallet, see balances, receive, send
with a fee quote, scan a payment code or a pubky, mint test USD₮, read activity,
and set up a pubky from the wallet's recovery phrase. Add contacts by their
pubky, ask them for Bitcoin or test USD₮, answer their requests, and pay them.
WDK makes the payments, and Paykit carries the requests and the payment proofs.
Received Bitcoin that a contact paid does not show in the balance yet
([limits](docs/PAYKIT-NOTES.md#limits-of-this-app)).

New in this version: an encrypted backup of the contacts, requests and payments
in the user's own homeserver. It comes back with the recovery phrase, after a
sign-out, a reinstall or on a new phone. The user can also say whether they paid
a request that the app is not sure about.

Checks of this version:

| Check | Result |
|---|---|
| Typecheck, lint and the unit tests | Pass |
| A Release build for Android | Pass |
| A native build for iOS, and anything on a physical phone | Not run |

Two wallets then ran in Release builds on an Android API 36 emulator (arm64) on
2 January 2027, against the staging homeserver and Dispatch:

| Check of backup and restore on Android | Result |
|---|---|
| A backup is made by itself after a change | Pass |
| Delete the app's data and restore the phrase: contacts, requests and payments are back | Pass |
| Sign out and in again, then ask and pay | Pass |
| Delete the data a few seconds after a payment. The restored app shows it as paid, and the other person gets the proof | Pass |
| Delete the data right after the money went out, before any backup | The app says that it does not know yet, and does not let you pay again |
| Restore on a second phone: the first one pauses. **Use this phone** takes it back | Pass |
| Sign out without a connection, or on the paused phone | The app warns before it deletes anything |
| A backup that the app cannot open: it is not replaced until the user starts over | Pass |

Only the unit tests cover the buttons **I paid this** and **I did not pay this**,
because they appear 24 hours after an unfinished payment at the earliest.

The version before this one added contacts, requests and payments to people. Its
checks, on 1 January 2027:

| Check | Result |
|---|---|
| Typecheck, lint and the unit tests | Pass |
| The test vectors of Paykit's two payment-proof specs (part of the unit tests) | Pass |
| Two scripted wallets that ask and pay each other (part of the unit tests). This checks the app's code, not Paykit: Paykit's package cannot run in Jest | Pass |
| A Release build for Android | Pass |
| A Debug build for iOS, before the last fixes | Pass |
| Contacts, requests and payments on iOS, and on a physical phone | Not run |

Two wallets then ran in Release builds on an Android API 36 emulator (arm64),
one for each Android user, against the staging homeserver and Dispatch. They
paid on Mutinynet and Sepolia:

| Check on Android | Result |
|---|---|
| Add each other by typing the pubky, and from a photo of its code | Pass |
| Ask for Bitcoin and for USD₮; pay; the payment is credited | Pass |
| Reject a request; cancel one while the other person has the payment review open | Pass |
| Pay in USD₮ without a request | Pass |
| Tap **Pay** twice; stop the app during or just after a payment | Paid once |
| Lose the network during a payment | Before the payment is signed: not paid, and the app says so. After: "on its way", and settled once online again |
| Remove a contact, who then cannot pay without a request; add them again | Pass |

Only the unit tests cover the warnings about a payment without a clear end, and
several apps on one pubky.

The unit tests run on Node with stand-ins for the native modules. They do not
prove that the native parts work on a phone.

The version before that added the payment method, without a screen. Its checks,
on the same day:

| Check | Result |
|---|---|
| `expo export` for both platforms, and a Debug build for iOS | Pass |
| The payment method in the app on an iPhone 17 simulator: pay in Bitcoin on Mutinynet and in USD₮ on Sepolia, check the proofs, refuse a wrong amount (USD₮) and a second payment to one Bitcoin address | Pass |
| The same, with the app killed while it paid in USD₮: after a relaunch, the payment is found and was made once | Pass |
| The payment method on Node with the real WDK wallets, on the same networks: also a lost broadcast in each asset, two USD₮ payments at once, and a proof claimed by somebody else | Pass |
| A Release build, and anything on Android | Not run |

No screen paid through Paykit then, so temporary test code, which is not in this
repository, called the payment method.

An earlier one, without the payment method, ran on the same day.
These were Release builds on an iPhone 17 simulator (iOS 26.5) and an Android
API 36 emulator (arm64), against the staging homeserver and Dispatch:

| Check | iOS | Android |
|---|---|---|
| Create a pubky with an invite code; continue a setup that was killed | Pass | Not run |
| Sign in, connect again after a relaunch, sign out | Pass | Pass |
| Go offline and online again | Not run | Pass |
| Sign with this phone, after another one signed | Pass | Pass, after one failure |
| Reinstall, or replace the wallet | Pass | Not run |
| The database file is encrypted | Pass | Not run |
| The database stays out of device backups | File attribute set | Manifest rules set |

**Sign with this phone** failed once in six tries on Android with "Couldn't
connect to Pubky". The next try worked. The cause is not known.

The first version of this rewrite, with WDK alone, passed on both on the same
day: create, unlock and replace a wallet, balances, addresses, Bitcoin activity,
refused scan inputs, and sends as far as the review screen.

**Not checked on any of these versions:** sending from the Send screen, minting
test USD₮ in the app, scanning with the camera, and running on a physical phone.
An earlier version, on Expo SDK 55 and older WDK packages, moved real
testnet money in both assets in October 2026. That does not prove that
these versions do.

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
| `@synonymdev/react-native-paykit` | 0.2.0-rc22 |
| `@synonymdev/react-native-pubky` | 0.16.0 |
| `expo-sqlite` (with SQLCipher) | 56.0.6 |
| `expo-secure-store` | 56.0.4 |

All are pinned exactly in `package.json`.

**Keep `react-native-bare-kit` at 0.14.5.** It provides the runtime WDK
runs in. From 0.17 it leaves linking that runtime to the app, which WDK's
React Native package does not support yet.
[tetherto/wdk-react-native-core#140](https://github.com/tetherto/wdk-react-native-core/issues/140)
reports the result on Android: with 0.17 the app starts but importing a
wallet fails, and with 0.16 the worklet stops at start.
The `bare-*` versions under `overrides` in `package.json` belong to the
same set, so change them together.

### If you set up Pubky with a version that had no Contacts tab

Sign out of Pubky in that version **before you update**. Then set it up again in
this one with **I already have an account**.

The app needs permission to manage contacts, and asks for its permissions only
when it is set up as a new app. Without it, each contact stays at "Waiting for
them to add you". Once this version has made a backup, signing out and in again
does not help: the backup brings back the same app with its old permissions.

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
| Scan a payment code or a pubky: camera, photo or paste | Wallet > Scan | `src/features/wallet/scan/ScanQrScreen.tsx`, `src/features/wallet/scan/parseScannedCode.ts` |
| Transaction history | Wallet > Activity, Activity detail | `src/wallet/useActivity.ts`, `src/features/wallet/activity/ActivityRow.tsx` |
| Mint test USD₮ (Aave faucet) | You > Test funds | `src/features/wallet/GetTestUsdtButton.tsx`, `src/wallet/useUsdtFaucet.ts` |
| Set up a pubky: create one with an invite code, or sign in | You > Pubky > Set up Pubky | `src/features/you/PubkySetupScreen.tsx`, `src/pubky/account.ts`, `src/paykit/service/enrol.ts` |
| See the pubky and its connection, sign with this phone, sign out | You > Pubky | `src/features/you/PubkySection.tsx`, `src/paykit/service/paykitService.ts` |
| Encrypted backup: made by itself, restored when you sign in | You > Pubky | `src/paykit/service/backupKeeper.ts`, `src/paykit/service/restore.ts`, `src/paykit/backup/` |
| Take a paused phone back after another one took over | You > Pubky > Use this phone | `src/features/you/PubkySection.tsx`, `src/paykit/service/restore.ts` |
| Contacts: add, rename, remove | Contacts tab | `src/features/contacts/ContactsScreen.tsx`, `src/paykit/service/contacts.ts` |
| Show or share your own pubky | Contacts > My pubky | `src/features/contacts/MyPubkyScreen.tsx` |
| Ask a contact for Bitcoin or USD₮, and cancel a request | Contacts > a person > Ask for money | `src/features/contacts/AskScreen.tsx`, `src/paykit/service/selling.ts` |
| Pay or reject a request | Contacts > Requests for you | `src/features/contacts/RequestScreen.tsx`, `src/features/contacts/PayScreen.tsx`, `src/paykit/service/paying.ts` |
| Say whether you paid a request that may be paid already | Contacts > Requests for you | `src/features/contacts/RequestScreen.tsx`, `src/paykit/service/paying.ts` |
| Pay a contact in USD₮ without a request | Contacts > a person > Pay | `src/features/contacts/PayScreen.tsx`, `src/paykit/service/paying.ts` |
| Show the recovery phrase | You > Recovery phrase | `src/features/you/RecoveryPhraseSection.tsx` |
| Networks, Pubky servers and package versions in use | You > Network details | `src/features/you/NetworkDetailsSection.tsx` |

By default, Bitcoin runs on Mutinynet (a signet with 30-second blocks) and
USD₮ on Ethereum Sepolia, where ETH pays the gas.
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) explains how it fits
together.

## Source layout

| Folder | What is in it |
|---|---|
| `src/features/`, `src/navigation/`, `src/ui/` | Screens, routes and the design system |
| `src/wallet/` | The wallet service on top of WDK |
| `src/pubky/` | The pubky from the recovery phrase, its account and session |
| `src/paykit/store/` | Paykit's encrypted store. You can copy this folder into another app. |
| `src/paykit/homeserver/` | Paykit's access to Pubky homeservers. You can copy this one too. |
| `src/paykit/method/` | WDK as Paykit's payment method: pays and checks Bitcoin and USD₮ |
| `src/paykit/backup/` | The encrypted backup file: what is in it, and how its rows are written back |
| `src/paykit/service/` | Connects the wallet to Paykit, keeps it running, and does the work for contacts, requests and payments |
| `src/config/` | Networks, servers and versions |
| `plugins/` | Expo config plugins for the native projects |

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
to 3. Bitcoin that contacts pay for a request arrives on account 1 and up, as
it did in the Paykit 0.1 version.

Background, as researched in October 2026:
[`docs/research/04-testnet-funding.md`](docs/research/04-testnet-funding.md).

## Set up a pubky

Open You > Pubky > **Set up Pubky**. The pubky comes from the wallet's
recovery phrase, so the same words bring it back.

- **Create my pubky** makes an account on the Pubky staging homeserver. It
  needs an invite code.
- **I already have an account** signs in, without a code. Use it after you
  restore a phrase that already has a pubky. If there is a backup, this brings
  the contacts, requests and payments back.

**Where invite codes come from.** The staging homeserver makes them, and only
someone with its admin password can ask for one. Ask the Pubky team. Each
code works once. Never commit one.

Setup writes real data to shared staging services: an account on the
homeserver, a public record that says where the account is, and an app
registration at the Dispatch, the server that carries Paykit's messages.
Use a phrase that you made for testing.

Only one app or device signs for a pubky. If another one does, the app says
so and offers **Sign with this phone**, which stops the other one from
signing.

### Backup, sign-out and a second phone

The app backs up by itself, a few seconds after something changed. You > Pubky
shows when it last did. The file is encrypted with a key from the recovery
phrase, so you need nothing else to open it.

- **Sign out of Pubky** makes a last backup, then deletes the Pubky and Paykit
  data on this phone. Signing in again brings it back. If the backup fails, you
  stay signed in, and can choose **Sign out anyway**. A paused phone cannot make
  one, so it asks too.
- **One phone at a time.** When you sign in on a second phone with the same
  phrase, that one goes on and the first one pauses. **Use this phone** on the
  first one takes it back.

What happened after the last backup is not in it. The
[limits](docs/PAYKIT-NOTES.md#what-a-restore-cannot-bring-back) say what that
means for a request or a payment.

## Ask and pay between two wallets

You need two installs, A and B, each with its own recovery phrase and its own
pubky. To create both pubkys you need two invite codes. B pays, so fund B: test
Bitcoin for a Bitcoin request, and test USD₮ plus a little Sepolia ETH for a
USD₮ one. Keep both apps in front, because Paykit works only then.

1. **Add each other.** On A, open Contacts > **My pubky**. On B, open Contacts >
   **Add contact**, scan the code or paste the key, and type a name. Then do the
   same the other way round. Each side shows "Waiting for them to add you" until
   the other wallet has taken its first message. That can take a few minutes.
2. **Ask.** On A, open the contact, tap **Ask for money**, choose Bitcoin or
   USD₮, type the amount and a note, and tap **Ask**.
3. **Pay.** On B, open the request under **Requests for you** and tap **Pay**.
   Check the person, the amount and the address, then tap **Pay** once more.
4. **See it arrive.** On A, the request goes from "They say that they paid. We
   are checking it." to "Paid." A Bitcoin payment needs a block first, and A
   looks again after pauses that grow from 30 seconds to 10 minutes.

B can also **Reject** the request, and A can **Cancel** it. A payment that is
already on its way still counts.

To pay without a request, open the contact on B and tap **Pay**. That works in
USD₮ only: a Bitcoin payment does not show who made it.

If the app says "We do not know yet if this was sent", do not pay again. It
keeps checking by itself.

Simulators cannot scan each other's screens. Tap the key on **My pubky** to copy
it, move it to the other simulator, and tap **Paste** there:

```sh
xcrun simctl pbpaste <udid of A> | xcrun simctl pbcopy <udid of B>
```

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
[`docs/BITKIT-USDT-FORK.md`](docs/BITKIT-USDT-FORK.md) (USD₮). Both use
addresses. Nobody has tried to pay between this version and Bitkit by pubky.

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
- [`docs/PAYKIT-NOTES.md`](docs/PAYKIT-NOTES.md): what to know before you
  use Paykit 0.2 in React Native, backup and restore, the limits of this app, and
  gaps in Paykit.
- [`src/paykit/method/README.md`](src/paykit/method/README.md): how WDK pays
  for Paykit, and how to use that in another app.
- [`src/paykit/backup/README.md`](src/paykit/backup/README.md): the encrypted
  backup file.
- [`src/paykit/store/README.md`](src/paykit/store/README.md) and
  [`src/paykit/homeserver/README.md`](src/paykit/homeserver/README.md): the
  two folders you can copy.
- [`docs/DESIGN.md`](docs/DESIGN.md): colors, type, screens and wording.
- [`docs/PLAN.md`](docs/PLAN.md): decisions and the next PRs.
- [`docs/research/03-wdk.md`](docs/research/03-wdk.md): WDK research from
  October 2026.
