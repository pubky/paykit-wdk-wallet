# Architecture

The app has two engines and one UI:

- **Tether WDK** holds the keys and moves the money. It runs in a separate
  Bare JavaScript runtime (a "worklet") that the app talks to over RPC.
- **Pubky Paykit 0.2** connects the wallet to its user's pubky, and carries
  requests and payment proofs between contacts. It is Rust code that the app
  calls directly. It pays through WDK.
- The **React Native UI** talks to them through two small service layers,
  `src/wallet` and `src/paykit/service`. `src/wallet` imports nothing of Paykit.
  `src/paykit` uses only plain helpers of `src/wallet`, never its hooks.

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

```text
  Screens (Contacts, You > Pubky)
       │ status, people and actions
       ▼
  src/paykit/service ───────────────▶ src/pubky
  enrol, open, host loop, backup,     identity from the phrase, account
  sign out, contacts, requests,
  payments
       │                                 │
       ▼                                 ▼
  Paykit (Rust) ──▶ Dispatch          react-native-pubky ──▶ homeserver
       │ calls back into                 ▲
       ├─▶ src/paykit/homeserver ────────┘
       ├─▶ src/paykit/store ──▶ SQLCipher database
       └─▶ src/paykit/method ──▶ WDK in the worklet, esplora, JSON-RPC
```

The Dispatch is the server that carries Paykit's messages. The homeserver
stores the user's Pubky files, with the encrypted backup (`src/paykit/backup`)
among them.

For a payment from the Send screen, the app sends addresses and amounts and
gets back fees and hashes. For a Paykit payment it gets the signed transaction,
saves it, and then sends it. Signing always happens in the worklet.

The screens hold the recovery phrase only when the person asks to see it or
types one in. Once Pubky is set up, `src/paykit/service` also reads the phrase,
without showing it: when it connects, when it signs in again, for each backup,
and for the signer's periodic work. That work runs when the wallet opens and on
a return to the front: once an hour when it succeeds, sooner when it did not.
`withIdentitySecret` derives the pubky's secret from it for one action and then
clears the bytes. JavaScript cannot clear strings, so text copies stay in memory
until they are garbage collected.

## Module map

| Path | What it does |
|---|---|
| `src/App.tsx` | Providers from the outside in: safe area, `WdkAppProvider`, fonts, `NavigationContainer`. |
| `src/config/chains.ts` | Chain constants, with no imports. |
| `src/config/btcChain.ts`, `src/config/evmChain.ts` | The build's Bitcoin and EVM profiles (see "Chain modes"). |
| `src/config/wdk.ts` | WDK runtime config, `WALLET_ID` and asset descriptors. Network keys must match `wdk.config.js`. |
| `src/config/sync.ts` | The balance and activity polling interval. |
| `src/config/demo.ts` | Dev-only prefill from the git-ignored `demo.local.ts`. |
| `src/config/paykit.ts` | The staging homeserver, the Dispatch and the app's Pubky client id. |
| `src/config/versions.ts` | WDK, Paykit and Pubky versions for You > Network details. A unit test keeps them in step with `package.json`. |
| `src/settings/appSettings.ts` | The onboarding flag, the set-up pubky and each wallet's highest Bitcoin address given out, in plain MMKV. |
| `src/serialQueue.ts` | Runs tasks one at a time. `src/wallet` and `src/paykit` both use it. |
| `src/wallet/` | The wallet service. |
| `src/pubky/identity.ts` | The pubky and its secret, derived from the phrase when needed. |
| `src/pubky/account.ts` | Sign up, sign in and sign out. `accountErrors.ts` reads the error texts. |
| `src/pubky/client.ts`, `src/pubky/sessionStorage.ts` | The Pubky client's one-time setup, and the saved session. |
| `src/paykit/store/` | Paykit's `WalletStore` on SQLCipher. See its [README](../src/paykit/store/README.md). |
| `src/paykit/homeserver/` | Paykit's `WalletHomeserver`. See its [README](../src/paykit/homeserver/README.md). |
| `src/paykit/homeserver/sessionIsCurrent/` | Temporary: asks the pkarr relays which homeserver a pubky names. |
| `src/paykit/method/` | WDK as Paykit's `PaymentMethod`, for Bitcoin and USD₮. See its [README](../src/paykit/method/README.md). |
| `src/paykit/backup/` | The encrypted backup: the file, its key, what is in it, and how its rows are written back. See its [README](../src/paykit/backup/README.md). |
| `src/paykit/service/paykitService.ts` | Set-up, retry, sign-out, taking a paused phone back, and the status that the screens show. |
| `src/paykit/service/openWallet.ts` | One open Paykit wallet: opens it, runs it and closes it in the right order. |
| `src/paykit/service/enrol.ts` | Adds this app to the identity, in steps that can resume. |
| `src/paykit/service/backupKeeper.ts` | Makes a backup soon after something changed, and tries a failed one again. |
| `src/paykit/service/restore.ts` | Brings the app back from its backup, or takes a paused phone back. |
| `src/paykit/service/signer.ts` | Signing for the identity: restore, take over, periodic work. |
| `src/paykit/service/hostLoop.ts` | Reads the feed, acts on what came in, settles open payments and sends what is queued while the app is in front. |
| `src/paykit/service/people.ts` | Contacts, requests and payments for the screens: one snapshot, and the calls that the person makes. It joins the next three. |
| `src/paykit/service/contacts.ts` | The contacts, and the Private Payment List that each one gets. |
| `src/paykit/service/selling.ts` | Sends requests, finds out what became of them, and credits payments. |
| `src/paykit/service/paying.ts` | Shows what a payment would be, and makes it once. |
| `src/paykit/service/*Records.ts`, `enrolmentRecord.ts` | One database table each. |
| `src/paykit/service/peopleTypes.ts` | The plain types that the screens get. |
| `src/paykit/service/peerText.ts` | Reads notes and reasons that the other person wrote. |
| `src/paykit/service/amounts.ts` | Reads Paykit's amounts in an asset that this wallet has. |
| `src/paykit/service/paykitErrors.ts` | Turns Paykit's error codes into the few answers that the app treats differently. |
| `src/paykit/service/usePaykit.ts` | The hooks: `usePaykitStatus`, `useBackupStatus` and `usePeople`. |
| `src/ui/` | The design system from [DESIGN.md](DESIGN.md). |
| `src/navigation/` | Routes, the launch gate, onboarding stack, tabs and deep links. |
| `src/features/onboarding/` | Welcome, create or restore, write the phrase down, ready. |
| `src/features/wallet/` | The Wallet tab, Send (`send/`), Receive (`receive/`), Scan (`scan/`) and Activity (`activity/`). |
| `src/features/contacts/` | The Contacts tab, add a contact, my pubky, one person, ask, one request, and pay. `contactText.ts` and `paymentText.ts` hold the words. |
| `src/features/you/` | The You tab: test funds, pubky, recovery phrase, network details. |
| `wdk.config.js` | Which WDK modules go into the worklet, and which account methods the app may call. |
| `worklet/bare-tls-socket-methods/` | Adds the socket methods that Electrum over TLS needs. |
| `plugins/withBackupExclusion.js` | Expo config plugin that keeps the MMKV and SQLite files out of device backups. |
| `plugins/withPaykitSimulatorArchs.js` | Expo config plugin that builds for arm64 iOS simulators only, as Paykit needs. |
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

Each profile also holds `endpointId`, Paykit's name for a payment in that asset
on that network. Wallets on different networks have different IDs, so they do
not pay each other by mistake. The exception is the Arbitrum fork: it uses the
ID of Arbitrum One, as Bitkit does.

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

`sendTransaction` on Ethereum signs any call data. The app gives it call
data from one place only, the faucet mint, and `isAllowedContractCall`
(`src/wallet/faucet.ts`) refuses every other call. On a build that does not
use Aave's faucet, it refuses all of them.

Paykit payments need two more methods with the same authority.
`signTransaction` hands a signed transaction to the app, and `signTypedData`
can authorize spending off chain. Only `src/paykit/method/wdkAccounts.ts` calls
them, and it signs no typed data except a payment proof
(`isErc20PaymentTypedData`).

### One payment at a time

Two transactions made at once can pick the same coins or the same nonce. So
the Send screen, the faucet mint and Paykit's payments wait for each other in
`spendingQueue.ts`, separately for each chain. A Paykit payment holds its turn
while it is signed, saved and broadcast, but not while the app waits for its
result. A send that was tapped meanwhile starts after that.

The wait is limited: 30 seconds for the Send screen and the mint, 20 for a
Paykit payment. After that the payment is given up and never starts, and the
screen says that nothing was sent. A send that has started has no limit,
because it may still go out. It keeps its turn until it ends.

The turn ends before the payment is in a block. So while a payment to a contact
is open, Send and the faucet mint show a notice that they can make it fail. They
do not block: an open Bitcoin payment may end only when another transaction
spends its coins.

### Activity

- **Bitcoin** comes from WDK's `getTransfers` (Electrum). It returns the
  oldest transfers first and stops at `limit`, so the app asks for up to
  1,000 and keeps the newest 25. Electrum gives a block height but no time,
  so the app reads each block time once from esplora.
- **Ethereum** comes from Blockscout's public API, because WDK's EVM module
  has no history call. The Arbitrum fork has no such API. On 1 January 2027
  Blockscout answered every request with a browser check (HTTP 403), so
  Ethereum history did not load.
- **Sends from this launch**, Paykit's payments included, are kept in memory
  (the latest 50) and merged in until an indexer lists them. Blockscout can
  take a minute or more, so
  the app asks WDK for the receipt of a pending Ethereum send and marks it
  confirmed or failed.

### Dropped connections

WDK's Bitcoin client reconnects only twice per session by default.
`src/config/wdk.ts` makes it keep trying, one second after each close. A
Bitcoin history read that hits a dropped connection is tried once more
after 1.5 seconds (`electrumRetry.ts`). So is signing a Bitcoin payment for
Paykit, which sends nothing. A send is never retried.

Balances and history keep their last values when a poll fails. The screen
reports a failure only after two failed polls with nothing to show, or four
with older data (`failureStreak.ts`).

### Electrum over TLS

WDK's Electrum library calls `setTimeout`, `setKeepAlive` and `setNoDelay`
on its socket. In the worklet, the TLS socket lacks them, so every TLS
connection fails. `worklet/bare-tls-socket-methods` adds them, and
`wdk.config.js` loads it before WDK. Only the regtest mode uses TLS;
Mutinynet uses plain TCP. Remove the shim when `bare-tls` has these methods.

## Paykit (`src/paykit`, `src/pubky`)

### Self-contained folders

`src/paykit/store` and `src/paykit/homeserver` are written to be copied into
another app. Their code imports only npm packages and files of its own
folder. The app passes in everything else, such as the session. That is why
the session queue does not use `src/serialQueue.ts`. ESLint enforces this with `no-restricted-imports` in `eslint.config.js`; tests in
subfolders are exempt.

`src/paykit/method`, `src/paykit/backup`, `src/paykit/service` and `src/pubky`
belong to this app. The method's README says what to replace in another app, and
the backup knows the columns of this app's tables.

### Paying and being paid

The [method's README](../src/paykit/method/README.md) has the details. In short:

- **Sign, save, then broadcast.** The signed transaction is in the database
  before the network can see it. A repeat sends the same bytes, for 24 hours at
  most, and only when it can replace no other transaction of this wallet. The
  `bitkit-regtest` build cannot always tell ([BITKIT-DEMO.md](BITKIT-DEMO.md)).
- **The journal helps to choose the nonce.** A node may not list our last USD₮
  transaction yet, so the next nonce also counts the ones in the journal.
- **Failed only when it is final.** A missing receipt never means failed. A
  reverted USD₮ transfer fails once its block is final, and a Bitcoin payment
  once another transaction that spends its coins has 6 confirmations.
- **One open payment in Bitcoin, any number in USD₮.** Each rail decides that
  (`waitsForEarlier`).
- **The journal is in Paykit's own database**, so payments and Paykit's state
  are kept or lost together. They share one connection, so every read and write
  goes through `outsideTransaction` in `src/paykit/store`: it first ends a
  transaction that the store could not end.
- **Each Bitcoin address is for one payer and one payment.** `IssuedAddresses`
  uses account 1 and up, and never gives an address out twice, also not after a
  sign-out or when a replaced wallet is restored on this phone. A restore goes on
  10 addresses after the highest known one, because some may have been given out
  after the backup. The method's README says [when that is not
  enough](../src/paykit/method/README.md#limits). On a new phone without a backup
  it starts after the highest address used on the chain. Account 0 stays the
  spending account. The balance and the Send screen use only account 0, so Bitcoin
  that a contact paid does not show there and cannot be spent here yet.
- **USD₮ always arrives at account 0.** The signed proof says who paid.

### Contacts, requests and payments

`paykitService.people` exists while the wallet is open. Its calls do not wait in
the service's queue, or a slow payment would block a sign-out. Screens read
`usePeople()`: plain data, without Paykit's types.

**Contacts.** Adding one works offline: the row is saved first. The next sync
asks Paykit to keep the person and publishes their Private Payment List. It
holds the USD₮ address of account 0 and nothing else. A Bitcoin payment does not
show who made it, so without a request it could never be credited. Publishing
once per launch is enough, and the same list again sends nothing. A contact is
`linked` once their wallet has accepted a message of ours. That stays, because
Paykit forgets old deliveries. Removing a contact takes their list back first. If
a step fails, the contact stays.

**Asking.** `ask` saves an order with a new random reference before it sends the
request. If nobody can say whether the request went out, or Paykit keeps it for
later, the order stays `saved`. `matchOrders` then looks for the reference in Paykit's list. It says
"not sent" only after a whole read, when Paykit holds nothing back and its list
is complete. The app never sends a request again by itself, because both could
be paid.

**Being paid.** A proof alone credits nothing. `credit` asks Paykit to confirm
each payment, and saves a credit when Paykit answers a receipt. A request is
paid when a credit names its reference; no other flag says so. It credits
requests that this app sent, and payments without a request. Some answers
are final, such as "paid too late" or "may be counted already". The app then
shows that, and asks again only after a restart or a change. One pass checks at
most 5 payments, because each check can take 10 seconds.

**Paying.** `paying.ts` keeps three rules:

- **Pay what was shown.** A review is a plain object that works once. Paykit
  gets its exact destination and amount, and refuses if they changed. Then the
  screen shows a new review (`previewAgain`).
- **One call at a time for each contact.** Paykit starts a new payment for each
  call without a request. So the app refuses a second one while an earlier one
  is open or unclear. That holds for 24 hours. After that the app warns, and lets
  the user pay.
- **Unclear is not failed.** An answer that does not rule out a payment shows as
  "on its way" or "unsure", and the loop finds out. For a request that may be
  paid and that nobody can look up, such as one from before a restore, the user
  can say "I paid this" or "I did not pay this" (`resolveDoubt`). After the second
  answer the payment counts as failed everywhere, unless its transaction runs after
  all. The app does not take that answer in the 24 hours after the payment started.
  It may have no record of a payment made after the backup, so for those it counts
  from the restore. The answer is saved before Paykit gets it, and taken back only
  if Paykit refuses it. "I paid this" can still follow "I did not pay this": Paykit
  asks nothing then, so only the app's own record changes.

The screen shows "Paid" as soon as the payment journal says so. Paykit's own
answer also waits until its record is written. Only requests and Private Payment
Lists are paid, never an address that the contact shows to everyone.

**Notes.** A request's note travels as `{"note": "..."}` in its metadata. That
is this app's own convention: Paykit's specs name no field for it. Other
people's texts go through `peerText.ts`, which cuts them to 200 characters on
one line and takes out control characters. Never log them.

### One app process, one open wallet

The store keeps its owners in memory, and two open wallets on one database
would damage each other. So only the app's main process may open the
database. Do not open it from an app extension or a second process.

Inside the process, `paykitService` runs everything that opens or closes the
wallet one at a time. Calls that use the Pubky session have a queue of their
own, `inSessionQueue`.

### Setting up

1. **Account.** Sign up with an invite code, or sign in. The person chooses
   which; a failed sign-in never turns into a sign-up.
2. **Restore.** Without a finished enrolment on record, `restore.ts` looks for a
   backup and brings that app back. Only a sure "there is none" goes on to step 3
   ([why](PAYKIT-NOTES.md#the-order)). If the homeserver cannot say, the set-up
   stops with "try again".
3. **Enrolment.** `enrol.ts` adds this app to the identity as a new one. The app
   holds the identity's key, so it approves its own request. Each step is saved
   before the next one starts, so a restart goes on with the same enrolment.
4. **Open.** Later launches load the joined app.

"Pubky is set up" is its own flag, separate from "onboarding complete". The
flag is saved after step 1, so a launch finishes an interrupted step 2 or 3
without asking for the code again.

**Connect again**, after the user removed this app from the identity, also looks for
a backup first. So does a retry after an enrolment that was refused. The backup of
another app is restored. The removed app's own backup is of no use, so the new app
replaces it.

A backup that does not open, or that Paykit refuses for good, stops the set-up
too. **Start over** then sets up a new app, after a confirmation. A retry never does
that. Until its first backup, the enrolment record says which backup the new app may
replace: the file that the user gave up, or the one of the removed app. If another
phone has put a different backup there meanwhile, that one is not replaced. An
enrolment that is not approved yet stops, and the app of that backup is restored.

### While it runs

`HostLoop` reads what came in, acts on it, settles open payments, waits for
more, and sends what is queued. In the background it stops, but the wallet stays
open. After a failed read it waits as long as Paykit asks, then tries again.

After each whole read it does this, in this order:

1. `finishReconciliation`, which does nothing when nothing is owed.
2. Note the duty events that are not acknowledged yet.
3. Find the requests whose sending had no clear end (`matchOrders`).
4. Bring the screens up to date, so that news shows before the slow steps.
5. Credit what was paid (`credit`).
6. Share the list with contacts that still need it, and see who is linked.
7. Settle open payments, if that is due.
8. Save how payments ended, then acknowledge those outcomes (`takeOutcomes`).
9. Bring the screens up to date again, if steps 5 to 8 changed something.
10. Acknowledge the events of step 2, but only if steps 3, 5, 6 and 8 worked and
    every payment to us was checked at least once.
    Otherwise it acknowledges none, and the next read tries again.

Then it asks for a backup. One step that fails does not stop the others. The
events themselves are not stored: what the app shows comes from Paykit's own
lists of requests, payments and notices. The loop reads only one event,
`KeptBatchesWaiting`, which says that Paykit still holds messages back. Step 3
needs it.

It settles open payments with `resumePayments`: after the first whole read of each
start, and after the first one that follows a failed read. A new block brings no
news on the feed, so while `payments()` lists an open payment the loop also does
this after 30 seconds, then after pauses that double up to 10 minutes. A new
open payment starts again with 30 seconds. It checks
this between waits for the feed, which take up to 25 seconds, so a pause can be
that much longer. After a payment call without a clear answer, it does not wait
for the pause.

A payment to us that cannot be confirmed yet has the same pauses, of its own.
While the feed is quiet, the loop also looks up who is linked after each flush.

It sends what is queued when it starts, when the feed has moved, after each
`resumePayments`, and after the first good read that follows a failed one.
After each of these it tries again after 1 minute, then after pauses that double up to 1
hour.

If the homeserver refuses the session, the app signs in again from the
recovery phrase, at most once a minute. It does the same when the user has
moved to another homeserver, which it looks up each time the wallet has
opened. If the session is refused while the wallet opens and the opening
fails, the app signs in and opens the wallet once more right away.

A retry does only what is left. It repeats a takeover of signing that
failed, but not one that worked.

### Backup and restore

[PAYKIT-NOTES.md](PAYKIT-NOTES.md#backup-and-restore) explains what a backup must
hold and why, and the [backup's README](../src/paykit/backup/README.md) how the
file is made. In this app:

- **When.** `BackupKeeper` waits 3 seconds to gather changes, then makes one
  backup. It is asked after each whole read, when a quiet wait ends and something
  has changed, when a payment moves on or the signer ID changes, and after
  everything that the user does with contacts. It does nothing when the user did
  nothing, and the feed position and the app's rows are as in the last backup. It
  never replaces [another app's backup](../src/paykit/backup/README.md#rules). A
  failed one is tried again after 10 seconds, then after pauses that double up to 5 minutes. When the
  app goes to the background, one that is due is made at once. Nothing waits for a
  backup, except a sign-out and a replacement of the wallet.
- **Restoring.** The order is: open the file, write the rows, skip addresses, save
  the signer ID if it is newer, restore Paykit, and put the app on record. After a
  crash in between, the next launch does it all again. The notes say [why in this
  order](PAYKIT-NOTES.md#the-order).
- **Payments from before a restore.** The chain says how each one in the backup
  ended, so its payee still gets the proof. For one that the backup lacks, the payment
  method answers `Pending`, so Paykit keeps it in doubt. The enrolment
  record remembers the restore ([what Paykit makes of
  it](PAYKIT-NOTES.md#does-the-history-survive-a-restore)).
- **Use this phone.** A phone that another one took over from shows this button.
  It restores the newest backup over its own state, and the other phone pauses.
  The app never does this by itself: two phones would take over in turns. If it
  fails, this phone stays paused and loses nothing. If it failed after the file was
  opened, the contacts and payments of the backup can be here already, and trying
  again is safe.

### Signing out and replacing the wallet

- **Sign out of Pubky** makes a last backup, closes the wallet, ends the
  homeserver session, and deletes the session and the database. The signer ID
  stays. Signing in again brings the same app back from the backup. If the
  backup fails or takes more than 15 seconds, or if no wallet is open to make it,
  nothing happens, and the user can choose **Sign out anyway**. The question
  says what would be lost: a paused phone, or one whose backup belongs to another
  app, can save nothing. The app stays
  listed in the identity, and contacts keep the lists that they have. If the app
  ends in the middle, the next launch does not connect. It deletes the session,
  and the next set-up uses or replaces the database.
- **Replacing the wallet** (`forgetIdentity`) makes a last backup if it can, and
  goes on without one. Then it deletes local data only, the signer ID included.
  The number of the highest Bitcoin address given out stays, for when the same
  phrase is restored here. The backup stays in the homeserver, so the old phrase
  brings that wallet's contacts back. The servers are not told. `restoreWallet`
  takes this step as a required callback, so `src/wallet` needs no import of
  Paykit. It runs after the new phrase is checked and before the old wallet is
  deleted. If it fails, the old wallet stays.

### When the key or the file is missing

The store's [README](../src/paykit/store/README.md#opening) lists each case. The
app never deletes a damaged key or file by itself. The person can delete them
with **Sign out of Pubky** and **Sign out anyway**, then sign in again to restore
the last backup.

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
- **No double sends.** `useExclusive` (`src/ui`) runs one handler at a time, so a
  second tap before React renders does nothing.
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
- `paykitwdk://send` links to an address;
- a pubky: the bare key, `pubky<key>` or `pk:<key>`.

An address opens Send, and a pubky opens **Add contact**, where the person still
types a name and taps the button. The parser always answers the bare key.

It refuses mainnet Bitcoin addresses, other EVM chain ids, other tokens,
token contracts, `paykitwdk://contact` links, which nothing makes, and text over
2,048 characters. A send link to a pubky gets its own message: Send pays
addresses. Amounts in codes are ignored: the person types the amount and reviews
the fee.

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
| Onboarding flag, the public key of the set-up pubky, and each wallet's highest Bitcoin address given out | Plain MMKV, `app-settings` | Not secret. The last one is never deleted. Its key is a hash of the wallet's own address, so another phrase starts at 1. |
| Pubky secret | Not stored | Derived from the recovery phrase when needed. |
| Pubky session | Keychain or Keystore, `pubky-session` | Its grant secret gives full access to the user's homeserver. Treat it like a password. |
| Paykit's database key | Keychain or Keystore, `paykit-wallet-database-key` | 32 random bytes, with the public key that the database belongs to. |
| Signer ID | Keychain or Keystore, `paykit-signer-id`, and in the backup | Not secret. Saved with the time since when. Lets a reinstalled or restored app sign again without taking the role from another device. |
| Paykit's state | SQLCipher database, `SQLite/paykit-wallet.db` | |
| Paykit's payments, with their signed transactions, and who got which Bitcoin address | The same database, two tables of their own | Never deleted one by one. A signed transaction can be sent by anyone who has it. |
| Contacts, sent requests (orders), credits and payments to contacts | The same database, tables `contacts`, `orders`, `credits` and `payments` | Private: who the person knows, and what they paid. A sign-out deletes them from the phone. They stay in the backup. |
| Enrolment record | The same database, its own table | Holds a secret until the approval is accepted. It is lost or kept together with Paykit's state. |
| Backup of Paykit's state and the app's tables | One encrypted file in the user's homeserver, `/priv/paykit-wdk-wallet/v1/backup` | Holds the app's signing key and signed transactions. Its key comes from the recovery phrase and is not stored. The homeserver sees only the size and the time. |
| When the last backup was made, and whether the last try failed | Memory only | Shown in the You tab. |
| Sends from this launch, block times | Memory only | Lost on restart. |

On iOS, the three Keychain items of Pubky and Paykit are readable after the
phone's first unlock and never move to another device.

**After an uninstall on iOS**, Keychain items survive: the seed, the session,
the database key and the signer ID. The MMKV files and the database do not.
After a reinstall, the launch gate finds the seed and onboarding offers to
continue with that wallet. Pubky shows as not set up, and the app deletes the
old session. **I already have an account** signs in again and restores the
backup. Without a backup, the app enrols as a new one.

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

**Device backups.** `plugins/withBackupExclusion.js` keeps both database
folders on this device.

- iOS: at every launch the app excludes `Documents/mmkv` and
  `Documents/SQLite` from backups, with everything in them.
- Android: `allowBackup` is false. Since Android 12 that does not stop a
  device-to-device transfer, so data extraction rules exclude every folder
  from that and from cloud backup.

The app makes its own encrypted backup instead. See [Backup and
restore](#backup-and-restore).

**Logging.** ESLint forbids `console.log` in the app. Never log a phrase, an
invite code, a scanned code, anything of a backup or a raw error that may hold
one. For a Paykit error, log only its case and code (`paykitErrors.ts`).

## Funding

The scripts in `scripts/` read the git-ignored `.env.demo` and derive the
demo wallets' addresses on the same paths as WDK, with an empty passphrase:

| Chain | Path |
|---|---|
| ETH and USD₮ | `m/44'/60'/0'/0/0` |
| Bitcoin (Mutinynet and regtest) | `m/84'/1'/0'/0/0` |

The iOS demo wallet's Ethereum account is the treasury that pays for the
Sepolia scripts. `ethers` is a dev dependency for these scripts and the tests;
the app does not import it. The [README](../README.md#funding) has the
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
- Do not change the Pubky client id in `src/config/paykit.ts`. Pubky grants
  are bound to it.
- Never call the wallet from inside a callback that Paykit waits for.
  [PAYKIT-NOTES.md](PAYKIT-NOTES.md) says why.
- Features share code only through `src/ui`, `src/wallet` and
  `src/paykit/service`. They never import `src/pubky` or the other folders of
  `src/paykit`. There are three exceptions between features: onboarding uses
  `RecoveryPhraseSection` from `you`, You uses `GetTestUsdtButton` from
  `wallet`, and the contact screens use `AssetPicker` and `AmountField` from
  `wallet`.
