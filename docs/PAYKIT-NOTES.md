# Paykit notes

What to know before you use Paykit 0.2 in a React Native app. These notes
come from the code and sources of the pinned versions:
`@synonymdev/react-native-paykit` 0.2.0-rc22 and
`@synonymdev/react-native-pubky` 0.16.0. Check them again when you update.

The reference for hosts is Paykit's
[host guide](https://github.com/pubky/paykit-rs/blob/v0.2.0-rc22/docs/paykit-host-guide.md).

## Native builds

- **iOS simulators: arm64 only.** Both packages ship no x86_64 simulator
  code. A Release simulator build compiles every architecture and fails to
  link. `plugins/withPaykitSimulatorArchs.js` excludes x86_64.
- **Android: API 28 or later, 64-bit only.** An app with a lower
  `minSdkVersion` fails in the manifest merger. This app uses 29 and builds
  arm64 only.
- **Put no `await` inside an object or array literal that is a branch of `? :` or
  an operand of `&&`, `||` or `??`.** The Hermes compiler of React Native 0.85.3
  can give an empty object there in Release builds. An ESLint rule reports it.
- **No polyfills were added.** Our code needs `TextEncoder`, `TextDecoder`,
  `BigInt`, `AbortController` and a `fetch` with a streaming body, which Expo installs.
  Random bytes come from `getRandomValues` in `expo-crypto`. Jest runs on
  Node, which has all of these, so it proves nothing here. Release builds on an
  iOS simulator and an Android emulator run without polyfills.

## Jest

Importing Paykit installs its native library. `jest.setup.js` replaces only
that step and the check after it. Tests then use the package's real enums,
records and errors. `@synonymdev` and `uniffi-bindgen-react-native` must be
in `transformIgnorePatterns`, because they ship untranspiled modules.

The package has libraries for iOS and Android only, so no Jest test can run the
real Paykit. `twoWallets.test.ts` lets two scripted wallets ask and pay each
other. It proves this app's code against that script. Only two devices prove the
rest.

## Values and errors

- Most values from Paykit are redacted: printing, spreading or
  `JSON.stringify` shows no fields. Read each field by name. A field that you
  read is plain data again, so do not log it.
- Log only the case and code of an error (`paykitErrors.ts`).
- Throw Paykit's own error types from callbacks. Paykit does not see the text
  of any other error.

## Callbacks

Paykit calls the store, the homeserver and the payment method on the
JavaScript thread, and waits for the answer. **Never call the wallet from
inside a callback.** The call waits behind the one that waits for the
callback, so both hang until Paykit gives up.

Paykit waits 10 seconds for a homeserver call and never cancels it. Answer
only when the request is really over: after a write, Paykit starts the next
write of the same file.

## Store

The [store README](../src/paykit/store/README.md) has the full rules. The
ones that are easy to get wrong:

- Every method is synchronous.
- `acquire` answers false while anyone owns the namespace, also for the same
  owner.
- `Unknown` is only for a commit that may have been applied. After a
  successful rollback, give the precise error.
- Keep the store when Paykit says it is corrupt. A store from another Paykit
  version gives the same answer.

## Homeserver

The [homeserver README](../src/paykit/homeserver/README.md) lists every
answer.

- **A 404 can be about the session.** Each session call first exchanges the
  grant for a new homeserver session. An unknown grant gives a 404 too, and a
  file that only looks missing could hide a payment. So the adapter calls
  `sessionExists` on the same path. Only a plain `false` means "absent".
- **Run session calls one at a time.** Each exchange ends the grant's
  previous session, so two calls at once would break each other.
- **Lists end with an empty page.** `nextCursor` is the last entry of every
  page, also of the final one. Never return part of a list.
- **Read `/pub/` files publicly.** Paykit's contract does not tie them to the
  session. Public reads also work after a sign-out and do not wait for the
  session queue. The host guide needs this to notice that the app was
  removed.
- **Ask the pkarr relays with `?policy=NetworkOnly`.** By default a relay may
  answer from its own cache, which can name an old homeserver. The app checks
  the signature of every answer.

## Payment method

The [method's README](../src/paykit/method/README.md) has the full rules. What
is easy to get wrong:

- **Paykit stops waiting, but never cancels.** It waits 30 seconds for `pay` and
  10 for every other call, and your code goes on after that, also after the
  wallet has closed. Give every request its own time limit.
- **`NotSubmitted` is a promise.** It says that nothing was sent and nothing will
  be, so Paykit may pay again. After a timeout or a lost connection, answer
  `Pending`.
- **Undefined is an answer too.** From `payment` it means that `pay` was never
  called with this ID, which allows a second payment. A restored phone [cannot know
  that](#a-started-payment-in-a-backup). From `verify` it refuses
  the proof, and `false` from `paidBy` drops it for good. Throw `Unknown` when
  you cannot say.
- **Save the signed transaction before you send it.** WDK's `sendTransaction` and
  `transfer` sign and send in one step. If the app stops in between, nobody
  knows whether it paid. Use `signTransaction` first.
- **Check before you send saved bytes again.** A manual send may have taken the
  same coins or nonce in the meantime, and the old transaction could replace it.
- **A missing receipt proves nothing.** Nodes drop old receipts. A public Sepolia
  RPC dropped them after about 1.5 days, so a payment that had succeeded looked
  replaced. Without a receipt, answer `Pending`.
- **Pick an RPC that keeps old receipts**, because payees check them later. It must
  also take a broadcast right after a burst of reads.
  `https://rpc.sepolia.ethpandaops.io` did both on 1 January 2027, with receipts
  that were 40 days old.
- **Test the payment method with real payments.** Public RPCs limit broadcasts
  after reads: one answered 429 every time. Their pending count can also be
  behind, which gave two payments the same nonce. Fakes show neither.
- **Answer `Failed` only when it is final.** A reorganization can undo a reverted
  transaction, and also the one that spent your coins.
- **Do not share Paykit's database connection without care.** If a COMMIT and its
  ROLLBACK both fail, your next write lands in the open transaction, and is
  undone with it later.
- **WDK fills in nothing when it only signs for an EVM chain.** Nonce, gas limit
  and both fees are yours to set.
- **Give WDK a Bitcoin fee rate.** Without one it chooses its own, with no limit.
- **WDK has no time limit, and no API outside React.** The hooks call
  `AccountService`, which the package does not export. `wdkAccounts.ts` imports
  it by path.
- **`selectEndpoints`, `transfer` and `settlementId` are synchronous.** They
  cannot ask the network.
- **The requested amount is not what an endpoint gets.** A request can be in
  dollars. Do not leave an endpoint out because of its asset: `transfer` gets
  the amount for that endpoint.
- **Compare assets exactly.** Paykit writes `btc` and `usdt`.
- **A Bitcoin address is the settlement.** The proof names the address and not
  the transaction, so two payments to one address count as one. Do not pay an
  address twice, and do not give one out twice.
- **The log position in a USD₮ proof counts within the receipt.** The `logIndex`
  that a node answers counts within the block.
- **The pubkys in a USD₮ proof's signed text come from Paykit.** Never take them
  from the proof.
- **Paykit asks for a proof once.** Check your own signature before you return
  it.
- **Call `resumePayments` yourself, but not after every read.** It goes through
  every payment that the wallet keeps. Call it after the first whole read of each
  start, of each return to the front, and after the network was away. Otherwise
  call it with growing pauses while `payments()` lists one whose stage is neither
  `Finished` nor `Abandoned`: nothing else tells Paykit about a new block. Start with
  the short pause again for a new one, or an old one that never ends slows it down. Make one
  call at a time, and `flush` after it.
- **A feed wait ends after 25 seconds at most**, also when you ask for more. A
  pause that is checked between waits can take that much longer.

## Contacts

- **Contacts need the scope `manageContacts`.** Without it, `keepPeer` and
  `removePeers` answer `scope_missing`. Scopes are signed when the app enrols.
  This app has no step that adds one later. A restore brings back the same app
  with the same scopes, so only a new enrolment helps.
- **Share lists with `queueLists`, also for one contact.** It does the same as
  `publishListTo`, and also answers the ID of the message. With that ID,
  `messageDelivery` tells whether the contact's wallet took it.
- **Publish each list once per launch.** The same list again sends nothing, and
  Paykit renews it by itself.
- **A first list that is refused is not stored.** Publish it again later.
- **Send queued messages with `flush`.** Do not wait for it on a screen: a
  contact that does not answer can hold it for a minute.

## Requests and credits

- **Save the order before you call `sendRequest`**, with a Payment Reference
  that nothing else uses. After a crash, only the reference finds the request
  again.
- **An error does not always mean "not sent".** After `maybe_sent`, `Closed`, or
  an error with a `keptBatch()`, the request may exist or go out later. Do not
  send it again. Look for the reference in `payeeActivity()`.
- **Not in the list is not "not sent".** It counts only after a whole read
  without a `KeptBatchesWaiting` event, with `complete` true and `leftOut` 0.
- **`ProofReceived` is a claim, not money.** Credit only when `confirmPayment`
  answers a receipt ID. It answers the same one each time, so a repeat after a
  crash is safe.
- **Call `confirmPayment` again after a pause.** A new block is not news. Check
  only a few payments at a time: each call can take 10 seconds, and some proofs
  can never be checked.
- **Stop after `maybe_credited`, `settlement_bucket_full` and
  `payment_time_outside`.** Show what happened, and ask nothing. Try the first
  two again only at the next start or when the record changes.
- **A cancel can cross a payment.** That payment still counts, so credit it.

## Paying a contact

- **Ask for the preview first, then pay exactly that.** Give `endpoint`,
  `listApp`, `expectedPayloadHash` and `expectedAmount` from the preview to the
  payment. If something changed, Paykit refuses and nothing is paid.
- **Keep `publicEndpointsConfirmed` false** if you want to pay only to private
  lists and requests.
- **Show every confirmation that the preview names**, and pass it back in
  `confirmedRefusals`. Offer no payment for a kind that you do not know.
- **Show "paid" when your payment method has it.** The call can stay open long
  after the money moved.
- **After any unclear answer, do not pay again.** Read `payments()` and
  `paymentOutcomes()`, and call `resumePayments`.
- **Save an outcome before you acknowledge it.** You cannot take an
  acknowledgement back. The same goes for events: `acknowledgeEvents` takes the
  ID of the last one and confirms all before it.
- **Most of what happened is in Paykit's own lists.** So this app stores no
  events. It acknowledges them once it has saved what follows from the lists.

## Limits of this app

- **Bitcoin from contacts is not in the balance, and cannot be spent here.**
  Each Bitcoin request has an address of its own, on account 1 and up. The
  request page says so. The recovery phrase controls the coins, at
  `m/84'/1'/0'/0/1` and up.
- **Only requests in this app's own tables are credited.** A restore brings them
  back, except those [from after the last
  backup](#what-a-restore-cannot-bring-back).
- **Signing out does not take the shared lists back.** Contacts can still see
  the USD₮ address, and can pay it. The app can credit that after the next sign-in.
  The host guide asks for a withdrawal.
- **After a sign-out the app stays listed in the identity's apps.** That is what
  lets it come back. This app has no screen that removes it.
- **One wallet has one active phone.** The others with the same phrase pause.
- **Without a request, only USD₮.** A USD₮ proof is signed by the sender, so it
  shows who paid. A Bitcoin payment shows only its address, so Paykit opens no
  record for it, and nobody could credit it.
- **A manual send or a mint can disturb an open payment.** If the network does
  not show that payment yet, the new transaction can take its coins or its
  nonce, and the payment to the contact never arrives. Both screens say so, and
  do not block. The notice ends after 24 hours, when this app no longer sends the
  earlier transaction again.
- **An earlier payment may never get a clear end.** For 24 hours the app then
  refuses another payment without a request to the same contact. After that it
  warns that the earlier one may have been made, and pays only if the user
  accepts.
- **Some doubts only the user can end.** Paykit can refuse a request with
  `may_be_paid_reconcile`. The request page then asks whether the user paid it,
  and passes the answer on with `reconcile` and `resolveConfirmedAttempt`. It also
  saves the answer in its own table, so that nothing waits for the old payment any
  more. It saves it before it tells Paykit: once Paykit has the answer, it never
  says what the user answered. Paykit can go on saying that the request may be paid,
  so the page says that the answer is saved. A wrong answer can lead to a second
  payment.
- **Removing a contact hides what is still open.** They can still pay an open
  request, but the app does not see or credit it. A payment to them may still go
  out, and the contacts do not show it. The dialog warns about both. Adding the
  person again brings everything back into view.
- **Contacts sync only while the app is in front.** There are no push messages.
- **Only the user sees the contact names.** They are on the phone and in the
  encrypted backup, and never go to the contact.

## Backup and restore

`wallet.backup()` gives Paykit's own state, and `host.restore` takes it back. The
rest is the host's work. This app keeps one encrypted file in the user's
homeserver ([README](../src/paykit/backup/README.md)). None of this has run on a
device yet.

### What to back up beside Paykit's bytes

| What | Why |
|---|---|
| The app ID | `host.restore` needs it. |
| The signer ID, if this app signs for the identity, and since when | The restored phone goes on as the signer with `restoreOwnSigner`, and can renew the app's certificate. |
| Your payment method's journal | It holds the signed transactions and proofs. Without it, nobody can tell how an open payment ended. |
| Who got which Bitcoin address, and the highest number given out | Only the address says who paid. Giving one out twice mixes up two payers. |
| Your orders and credits | Paykit knows neither what your app sold nor what it has saved about a payment. |
| Contacts and their names | Paykit has no names. |

Encrypt all of it. Paykit's bytes hold the app's signing key, so whoever can read
them can act as the app. Never log them. This app takes the key from the identity
secret, so the recovery phrase is all that the user needs.

### The order

- **Back up Paykit first, then read your tables** in one go. Then a payment that
  Paykit's backup knows is never missing from yours.
- **Restore your tables first, then call `host.restore`.** Paykit can ask the
  payment method about them at once.
- **Save that the restore is done last.** After a crash, do all of it again:
  Paykit takes the same backup twice, and your own writes must allow it too.
- **Look for a backup also when an enrolment was not finished.** Another phone can
  have enrolled and made a backup since. What the unfinished one leaves in Paykit's
  store does not disturb `host.restore`: it is in a namespace of its own. If it was
  approved already, the identity's list can show an app that never joined.
- **Skip some addresses.** You do not know which ones were given out after the
  backup. This app skips 10. Do not let the restore wait for the Bitcoin server: if
  only the chain knows where to start, look there before the next address.
- **Share the Private Payment Lists again** after a restore.
- **Enrol a new app only when there is no backup for sure.** A lost connection is
  not an answer, and [a 404 can be about the session](#homeserver). The first
  backup of the new app would replace the good one.
- **Never replace another app's backup.** Two phones that set up at the same time
  are two apps. Open the file before each write, and check its app ID. This app
  replaces another one's backup only once, after the user chose to start over, or
  when it is of the app that the user removed. With the enrolment it saves which
  backup that is, because another phone can put a good one there meanwhile.
  Two writes at the same moment can still cross, because the homeserver has no
  conditional write.

### When to back up

- After each whole read, if the report's `generation` or `sequence` has changed.
  A read without events can move them too. Do not ask for one before the first
  read, or a slow launch makes two.
- After each thing that the user does, and each time a payment moves on. A cancel
  or a rejection changes only Paykit's state, so your own tables do not show it.
- When the app goes to the background, if one is due.
- Before a sign-out. Wait for that one, with a time limit.

Never wait for a backup inside a callback, or before a payment. The first backup
after a launch needs the network, because Paykit asks whether another copy took
over. Try a failed one again with growing pauses.

### A started payment in a backup

This is the easiest way to pay twice. On the phone that wrote it, "started, not
signed" in the journal means that nothing was sent, so the payment method answers
`Failed`, and Paykit may pay again. In a backup it does not mean that: the phone
may have signed and sent the payment a second later.

So never restore such a row. A payment made after the backup has no row either. A
phone that was ever restored must answer `Pending` for an attempt without a row,
also while the restore runs. Undefined would mean "not made", and Paykit could
pay again.

### Does the history survive a restore?

`historySurvivesRestore` decides what Paykit believes about an attempt from before
the restore. This app declares true. The chain shows how each payment in the
journal ended, and for the others the app answers `Pending`. Paykit then does this:

| The payment method answers | With true | With false |
|---|---|---|
| `Paid` | Sends the proof to the payee, and ends the payment | Keeps it in doubt. The payee gets no proof until the user says "I paid this" |
| `Failed` | Ends the payment. The request can be paid again | Keeps it in doubt |
| `Pending` | Keeps it in doubt, and asks again at each `resumePayments` | The same, but for a payment that is not in Paykit's backup it asks only at each `reconcile` |
| Undefined | Can take it as not made, so the request can be paid again | Keeps it in doubt |

With false, a payment from just before the backup goes wrong without a word: the
app shows it as paid, so nobody asks the user, and the payee waits for ever.

Paykit never makes the payment of a restored attempt again. The user can pay the
request again only after a warning that it may be paid. That is also so after the
answer "I did not pay this", because the payment method still says `Pending`.

The app cannot tell an attempt from before the restore from a later one that
Paykit ended before it reached the journal. So on a restored phone such a request
can show that warning too. That is one question too many, and never a second
payment.

### One copy at a time

A restore makes a second copy of the same app, and the newest one wins. The other
one pauses once it finds that out: reading the feed, paying, sending and backing
up then answer `paused`.

- Treat `paused` from `backup()` as "nothing to do" while the app runs. Before a
  sign-out it is not: nothing was saved.
- A phone that has not noticed yet that another one took over can replace the
  newer backup once. The other phone's next backup puts that right.
- Offer a way back as a button, never by itself. Fetch the newest backup, check
  that it has the same app ID, and restore it over the same store. Keep that
  store: it can hold proofs that the backup does not have.
- Your tables have rows already then. Decide for each one which row wins. This app
  keeps the more final state of a payment, and the contacts of both.

### What a restore cannot bring back

What happened after the last backup is not in it. That is usually a few seconds,
and more if the phone was offline.

- **A request sent then is not shown.** If the contact pays it, the money arrives,
  but the app does not credit it.
- **A request paid then can show as "may be paid".** The user can check with the
  contact and say how it ended. In the first 24 hours after the restore the app does
  not take "I did not pay this", and does not pay the request again: the transaction
  could still run.
- **A payment without a request made then is not shown**, so the app cannot warn
  before a second one either.
- **A contact added or renamed then is missing**, or has the old name.

The homeserver can also hand back an older backup, and the app cannot tell.
Paykit treats it like any old one: it holds open requests until the user confirms
them or evidence shows how they ended.

If a phone is lost or stolen, a restore only pauses it. Whoever can use it could
take over again. The host guide says to remove that app with the signer and enrol
a new one, which this app has no screen for.

## Enrolment when the app holds the identity key

`enrol.ts` runs these steps, and saves its progress between them:

1. Look for a [backup](#backup-and-restore). Only without one: save a random
   reference, then call `beginEnrollment`.
2. Save the values to sign, then call `prepareEnrollment`.
3. `approveOwnEnrollment`, then save the signer ID.
4. `acceptApproval`, then save "accepted".
5. `completeEnrollment`, then save the App ID. Later launches call `load`.

Every retry must use the same reference and values. Steps 2 to 4 can be
repeated. After "accepted", go straight to `completeEnrollment`:
`prepareEnrollment` refuses an app that has joined.

Start with a new reference only when the person asks for it, after
`EnrollmentConflict`, `ApprovalRefused` or `app_removed`, or when the backup
cannot be used. In the first three cases look for a backup again first: another app
of this identity may have made one. The backup of the removed app itself is of no
use, because a removed app never comes back.

## Signer ID

Paykit returns a signer ID when this app signs for the identity. Save it
outside the database, next to the identity key, and in the backup, each time with
the time when it was made or taken over. On a restore the newer one wins: iOS can
keep an older one after a reinstall, and a phone can have taken over after the
backup was made.

- `SignerRestoreRequired`, or `NotSigner` while you have a saved ID: call
  `restoreOwnSigner` with that ID, save the new one, and repeat the refused call
  once. A phone that was restored from a backup gets `NotSigner`, because it has
  the ID but not the signer's records.
- No saved ID, or `NotSigner` from `restoreOwnSigner`: another app or device
  signs. Call `takeOverSigning` only when the person asks for it.

## Signing out

The order matters:

1. Make a last backup, while the session still works. If it fails, stop here and
   ask the user. `paused` means that nothing was saved: what was done here after
   the other copy was made is in no backup, so ask the user then too.
2. Stop the feed loop, and wait for a running `resumeAppApprovals`.
3. `shutdown`, then `uniffiDestroy`. Wait for the first before you touch the
   store.
4. Close the database.
5. End the homeserver session, and delete it from the phone.
6. Delete the database and its key. Keep the signer ID.

Do not call `leaveDispatch` for a sign-out that the user can undo. It ends the app
for good, and its backup is of no use then. The host guide keeps the store on the
phone for such a sign-out. This app deletes it and relies on the backup, so that
nothing private stays behind.

## Gaps in the Paykit binding

What we missed in `@synonymdev/react-native-paykit` 0.2.0-rc22. The app works
around each one in its own code, without a fork or a patch.

| Gap | What this app does |
|---|---|
| Nothing says that both people have added each other | Shows "linked" once the contact's wallet has accepted a message, and keeps that. |
| `publishListTo` answers no message ID | Uses `queueLists`, which does. |
| The preview has no network fee | Asks WDK for an estimate. The payment sets its own fee later. |
| `payWithoutRequest` does not stop a second payment to the same contact | Allows one call at a time for each contact, and none while an earlier payment is open or unclear. After 24 hours it asks the user instead. |
| A new block brings no news on the feed | Calls `resumePayments` and `confirmPayment` again, with growing pauses. |
| Paykit keeps only its duty events. A crash loses the others | Reads Paykit's lists after each read, and uses one other event only: `KeptBatchesWaiting`. |
| `payments()` can forget a finished payment | Copies each payment to a table of its own. |
| The outcome `Resolved` does not say how the payment ended | Goes by the payment's stage and by its own payment journal. |
| `confirmPayment` answers undefined without a reason | Looks for a `CreditedElsewhere` notice. Without one, shows "We are checking it" and tries again later. |
| A Bitcoin payment without a request can never be credited, not even by hand | Puts no Bitcoin address in a list, and offers only USD₮ without a request. |
| A refusal has a code for the program and no text for the person | `paykitErrors.ts` maps the codes, and `paymentText.ts` has the sentences. |
| The host guide does not say what `historySurvivesRestore: false` costs: a payer whose payment was open in the backup never sends its proof, unless the user answers. It could say so, and what to answer for an attempt that the journal lacks | Declares true, and answers `Pending` for such an attempt. See [above](#does-the-history-survive-a-restore). |
| No build for Node | The tests use scripted wallets. See [Jest](#jest). |

## Gaps in the Pubky binding

| Gap in react-native-pubky 0.16.0 | What this app does |
|---|---|
| No time limit or cancel for one call | `configureClient` sets 4 seconds per request for the whole process. Looking up a homeserver's address is not covered, so a call can still take longer than Paykit waits. |
| No size limit for a response body | The adapter checks the size after the whole body has arrived. |
| No call for the current homeserver past the cache | `sessionIsCurrent` asks two pkarr relays. Delete that folder when the binding exists ([issue 84](https://github.com/pubky/pubky-core-ffi/issues/84)). |
| A timeout and a lost connection look the same | Reads answer `Unavailable`. Writes answer `Timeout`, because they may have been stored. |
| Sign-up, sign-in and homeserver lookup fail with text only | `accountErrors.ts` matches the exact text of this version. |
