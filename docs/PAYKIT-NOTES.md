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
  called with this ID, which allows a second payment. From `verify` it refuses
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

## Enrolment when the app holds the identity key

`enrol.ts` runs these steps, and saves its progress between them:

1. Save a random reference, then call `beginEnrollment`.
2. Save the values to sign, then call `prepareEnrollment`.
3. `approveOwnEnrollment`, then save the signer ID.
4. `acceptApproval`, then save "accepted".
5. `completeEnrollment`, then save the App ID. Later launches call `load`.

Every retry must use the same reference and values. Steps 2 to 4 can be
repeated. After "accepted", go straight to `completeEnrollment`:
`prepareEnrollment` refuses an app that has joined.

Start with a new reference only when the person asks for it, after
`EnrollmentConflict`, `ApprovalRefused` or `app_removed`.

## Signer ID

Paykit returns a signer ID when this app signs for the identity. Save it
outside the database, next to the identity key.

- `SignerRestoreRequired`: call `restoreOwnSigner` with the saved ID, save the
  new one, and repeat the refused call once.
- No saved ID, or `NotSigner`: another app or device signs. Call
  `takeOverSigning` only when the person asks for it.

## Signing out

The order matters:

1. Stop the feed loop, and wait for a running `resumeAppApprovals`.
2. `leaveDispatch`, once. Every answer, also an error, ends the wallet.
3. `shutdown`, then `uniffiDestroy`. Wait for the first before you touch the
   store.
4. Close the database.
5. End the homeserver session, and delete it from the phone.
6. Delete the database and its key. Keep the signer ID.

## Gaps in the Pubky binding

| Gap in react-native-pubky 0.16.0 | What this app does |
|---|---|
| No time limit or cancel for one call | `configureClient` sets 4 seconds per request for the whole process. Looking up a homeserver's address is not covered, so a call can still take longer than Paykit waits. |
| No size limit for a response body | The adapter checks the size after the whole body has arrived. |
| No call for the current homeserver past the cache | `sessionIsCurrent` asks two pkarr relays. Delete that folder when the binding exists ([issue 84](https://github.com/pubky/pubky-core-ffi/issues/84)). |
| A timeout and a lost connection look the same | Reads answer `Unavailable`. Writes answer `Timeout`, because they may have been stored. |
| Sign-up, sign-in and homeserver lookup fail with text only | `accountErrors.ts` matches the exact text of this version. |
