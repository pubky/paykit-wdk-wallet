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
| Accounts | Account 0 only, for both chains. | The simplest wallet that works. |
| Worklet permissions | `wdk.config.js` lists the methods the app may call, and a test pins the list. | The worklet holds the keys. A new permission must be a deliberate change. |
| App identifiers | The bundle id, the `paykitwdk://` scheme and WDK's wallet id do not change. | Existing installs would no longer find their wallet. |

## The four PRs

1. **WDK alone (this version).** Remove Paykit 0.1, upgrade to Expo SDK 56
   and the latest tested WDK packages, and ship a wallet that pays
   addresses.
2. **Paykit 0.2 foundation.** Its storage, the connection to a Pubky
   homeserver, and enrolling the wallet's identity. Enrolment gets its own
   flag, separate from "onboarding complete".
3. **WDK as Paykit's payment method.** Bitcoin and test USD₮, with payment
   proofs. This PR puts `signTypedData` back in `wdk.config.js`, together
   with its guard. [ARCHITECTURE.md](ARCHITECTURE.md#kept-for-pr-3) lists
   the code kept for it.
4. **The screens.** Contacts, payment requests, payments to people, and
   backup. The seal from [DESIGN.md](DESIGN.md#the-seal) returns here.

Recurring requests and automatic payments (Allowances) come after these
four.
