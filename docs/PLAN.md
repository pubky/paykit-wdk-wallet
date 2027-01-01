# Plan

The current decisions for the example wallet, and the order of the next
PRs. Git history has the earlier plan, which used Paykit 0.1.

## Goal

A small React Native wallet that shows how Tether WDK and Pubky Paykit 0.2
work together on test networks. It is a reference app, not production
software: it favors code that is easy to read.

The rewrite starts from WDK alone, then adds Paykit 0.2 one layer at a time.
There is no migration from the Paykit 0.1 version.

## Decisions

| Topic | Decision | Why |
|---|---|---|
| App framework | Expo SDK 56, React Native 0.85, a dev build made with `expo prebuild`. npm with a committed lockfile and exact versions. | WDK's React Native core needs native modules, so Expo Go cannot run it. |
| WDK | `@tetherto/wdk-react-native-core` with the worklet bundler. `react-native-bare-kit` stays at 0.14.5. | WDK runs in a Bare worklet, not in Hermes. WDK does not support newer bare-kit versions yet ([issue 140](https://github.com/tetherto/wdk-react-native-core/issues/140)). |
| Bitcoin | Mutinynet by default, over Electrum. | Blocks every 30 seconds keep a demo moving. |
| USD₮ | Aave's test USD₮ on Ethereum Sepolia by default. ETH pays gas. | Anyone can mint the token, and the RPC needs no key. |
| Bitkit networks | Build-time switches for Bitkit's regtest and a local Arbitrum fork. | Bitkit's Debug builds use those networks. An unknown value stops the app, so a typo cannot pick a network. |
| Real funds | No mode for them. | Key protection is demo-grade. |
| Accounts | Account 0 pays, on both chains. Each Bitcoin address for a request or a contact has an account of its own. | A Bitcoin payment does not say who made it. Only the address tells. |
| Paying through Paykit | Sign, save, then broadcast. A repeat sends the same bytes. | The app can stop at any moment, and must never pay twice. |
| When a payment counts | Bitcoin with one confirmation, USD₮ as soon as its block is on the chain. | The defaults of Paykit's specs. Waiting for finality takes about 15 minutes on Ethereum. |
| Worklet permissions | `wdk.config.js` lists the methods the app may call, and a test pins the list. | The worklet holds the keys. A new permission must be a deliberate change. |
| Pubky identity | Derived from the wallet's recovery phrase, on demand. Never stored. | One phrase restores the money and the pubky. |
| Signing for the pubky | This app signs for the identity and approves itself. It takes the role from another device only when the person asks. | No second app is needed. Two phones that took over by themselves would do it in turns. |
| Sign up or sign in | The person chooses. | A failed sign-in can be a lost connection, and an invite code works once. |
| Paykit's state | One encrypted database. Its key is in the Keychain or Keystore. | The state will hold payment evidence. |
| Missing or damaged state | A missing key starts empty. A key that cannot be read, or a file that does not open, is an error and deletes nothing. | The file can hold the only evidence of a payment. |
| `/pub/` files | Always read publicly, never with the session. | Paykit's contract allows it, and it needs no fallback. |
| Current homeserver | The newest verified pkarr packet decides. If it names another homeserver, or has no `_pubky` record, the answer is "no". No packet found, a bad signature or a failed lookup is an error. | The same rule as Bitkit. An error lets Paykit ask again later. |
| Sign out of Pubky | In the You tab, behind a confirmation. | Shows the whole sign-out order. |
| Replacing the wallet | Deletes local Pubky and Paykit data only. | Leaving the Dispatch needs an open wallet and the old phrase. |
| Dispatch and homeserver | Staging only. | This is a demo on test networks. |
| App identifiers | The bundle id, the `paykitwdk://` scheme and WDK's wallet id do not change. | Existing installs would no longer find their wallet. |

## The four PRs

1. **WDK alone (done).** Remove Paykit 0.1, upgrade to Expo SDK 56
   and the latest tested WDK packages, and ship a wallet that pays
   addresses.
2. **Paykit 0.2 foundation (done).** Its encrypted store, the
   connection to a Pubky homeserver, enrolling the wallet's identity, the
   loop that keeps Paykit up to date, and a Pubky section in the You tab.
   Pubky has its own flag, separate from "onboarding complete".
3. **WDK as Paykit's payment method (this version).** Bitcoin and test USD₮,
   with payment proofs ([README](../src/paykit/method/README.md)). The host loop
   settles open payments. No screen uses it yet.
4. **The screens.** Contacts, payment requests, payments to people, and
   backup. It gives out Bitcoin addresses and shows what arrives there. It
   stores Paykit's events and payment outcomes first and then acknowledges
   them. Until then the app acknowledges none, so Paykit keeps them. The seal
   from [DESIGN.md](DESIGN.md#the-seal) returns here.

Before `src/paykit/method` moves upstream, `createPaymentMethod` should take the
network profiles, the WDK call function and the app's hooks (spending queue,
activity, settings) as arguments instead of importing them.

Recurring requests and automatic payments (Allowances) come after these
four.
