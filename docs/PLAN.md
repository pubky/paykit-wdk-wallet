# Plan

The current decisions for the example wallet, and the order of the next
PRs. Git history has the earlier plan, which used Paykit 0.1.

## Goal

A small React Native wallet that shows how Tether WDK and Pubky Paykit 0.2
work together on test networks. It is a reference app, not production
software: it favors code that is easy to read.

The rewrite started from WDK alone, then added Paykit 0.2 one layer at a time.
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
| Accounts | Account 0 pays, on both chains. Each Bitcoin request has an address from an account of its own. | A Bitcoin payment does not say who made it. Only the address tells. |
| Paying through Paykit | Sign, save, then broadcast. A repeat sends the same bytes. | The app can stop at any moment, and must never pay twice. |
| When a payment counts | Bitcoin with one confirmation, USD₮ as soon as its block is on the chain. | The defaults of Paykit's specs. Waiting for finality takes about 15 minutes on Ethereum. |
| Worklet permissions | `wdk.config.js` lists the methods the app may call, and a test pins the list. | The worklet holds the keys. A new permission must be a deliberate change. |
| Private Payment Lists | Hold the USD₮ address only. Bitcoin is paid through requests. | A Bitcoin payment without a request could never be credited. |
| What counts as paid | A payment counts when Paykit confirms it and the credit is saved. For a request, only one that this app sent. | A request of another app of the user belongs to that app. |
| Repeats | The app never pays or asks again by itself. The person does, with a new review or a new request. | A call can end without a clear answer, and a repeat could pay twice. |
| Paykit's events | Not stored. The screens read Paykit's own lists. Events are acknowledged after everything that follows from them is saved. | Nothing would read a copy. |
| Contact names | Only on the user's phone and in the encrypted backup. | They are for the person who typed them only. |
| Pubky identity | Derived from the wallet's recovery phrase, on demand. Never stored. | One phrase restores the money and the pubky. |
| Signing for the pubky | This app signs for the identity and approves itself. It takes the role from another device only when the person asks. | No second app is needed. Two phones that took over by themselves would do it in turns. |
| Sign up or sign in | The person chooses. | A failed sign-in can be a lost connection, and an invite code works once. |
| Paykit's state | One encrypted database. Its key is in the Keychain or Keystore. | The state holds payment evidence. |
| Backup | One encrypted file in the user's homeserver. Its key comes from the recovery phrase. It holds Paykit's backup and the app's own tables. | The phrase alone brings everything back, and the homeserver cannot read it. |
| A backup that cannot be read | Never enrols a new app. Only "there is none" does, or the person's choice to start over. | The first backup of a new app would replace it. |
| Another app's backup | Never replaced, except when the person chose to start over, or removed that app. | It holds what only that app knows. |
| Two phones with one phrase | They are two copies of one app, and only one is active. A paused phone takes over only when the person asks. | Two phones that took over by themselves would do it in turns. |
| Missing or damaged state | A missing key starts empty. A key that cannot be read, or a file that does not open, is an error and deletes nothing. | The file can hold the only evidence of a payment. |
| `/pub/` files | Always read publicly, never with the session. | Paykit's contract allows it, and it needs no fallback. |
| Current homeserver | The newest verified pkarr packet decides. If it names another homeserver, or has no `_pubky` record, the answer is "no". No packet found, a bad signature or a failed lookup is an error. | The same rule as Bitkit. An error lets Paykit ask again later. |
| Sign out of Pubky | Makes a last backup and deletes the local data. The app does not leave the Dispatch. | Leaving ends the app for good, and the backup with it. Signing in again should bring everything back. |
| Replacing the wallet | Makes a last backup if it can, then deletes local Pubky and Paykit data only. | The old phrase can bring it back later. |
| Dispatch and homeserver | Staging only. | This is a demo on test networks. |
| App identifiers | The bundle id, the `paykitwdk://` scheme and WDK's wallet id do not change. | Existing installs would no longer find their wallet. |

## The PRs

1. **WDK alone (done).** Remove Paykit 0.1, upgrade to Expo SDK 56
   and the latest tested WDK packages, and ship a wallet that pays
   addresses.
2. **Paykit 0.2 foundation (done).** Its encrypted store, the
   connection to a Pubky homeserver, enrolling the wallet's identity, the
   loop that keeps Paykit up to date, and a Pubky section in the You tab.
   Pubky has its own flag, separate from "onboarding complete".
3. **WDK as Paykit's payment method (done).** Bitcoin and test USD₮,
   with payment proofs ([README](../src/paykit/method/README.md)). The host loop
   settles open payments.
4. **People (done).** Contacts, one-time payment requests in
   both directions, payments to contacts, and credits for what they pay. The
   seal from [DESIGN.md](DESIGN.md#the-seal) is back.
5. **Backup and restore (done, this version).** An encrypted backup in the user's
   homeserver ([README](../src/paykit/backup/README.md)). A sign-out, a reinstall
   or a lost phone no longer loses the contacts, the requests and the record of
   who got which Bitcoin address. It was checked on an Android emulator, not on iOS.

After that: run backup and restore on two devices. Then show Bitcoin that
contacts paid, and move it to the spending account
([limits](PAYKIT-NOTES.md#limits-of-this-app)). Then recurring requests and
automatic payments (Allowances).

Before `src/paykit/method` moves upstream, `createPaymentMethod` should take the
network profiles, the WDK call function and the app's hooks (spending queue,
activity, settings) as arguments instead of importing them.
