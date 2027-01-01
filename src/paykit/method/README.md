# WDK as Paykit's payment method

Gives Paykit its `PaymentMethod` on top of Tether WDK. It pays and checks
payments in Bitcoin and in USD₮ on an EVM chain.

```ts
const { method, addresses, journal, ownUsdtAddress } = createPaymentMethod(database, wasRestored, settledAs);
const host = new WalletHost(store, homeserver, method, method.declaration, method.endpoints);

// For a Payment Request, or for one version of a contact's Private Payment List:
const address = await addresses.issue(payerPubky, 'request'); // or 'list'

// USD₮ always arrives at the same address:
const usdtAddress = await ownUsdtAddress();

// How a payment stands, and when that changes:
journal.stateOf(attemptId); // 'started', 'signed', 'paid' or 'failed'. Undefined if it is not known
const stop = journal.onChange(() => refreshSoon());
```

`database` is the same encrypted database that holds Paykit's own state. The
journal of payments and Paykit's state must be kept or lost together.

`wasRestored()` says whether that database ever came from a backup. It must be true
before you call `host.restore`, and stay true after a restart. The journal then
lacks what was paid after the backup, so the method never says "not known".

`settledAs(attemptId)` says how the user called a payment without a clear end:
`paid`, `not-paid`, or undefined. After 24 hours, a payment with an answer holds up
no other one. Only after `not-paid` can its address be paid again. The journal
keeps the payment as it is, because its transaction could still run. If it does, it
counts as paid. Leave the argument out if your app never asks the user.

This app issues addresses for requests only. Its lists hold no Bitcoin, because
a Bitcoin payment without a request cannot be credited.

`journal` is a view for the app, without the signed transactions. Use it to show
"paid" early: Paykit answers a payment call only after it has written its own
record. **`onChange` runs inside a call that Paykit waits for**, so start the
work there and never wait for the wallet.

## The files

| File | What it does |
|---|---|
| `paymentMethod.ts` | Translates between Paykit's types and the rest. |
| `payer.ts` | Makes each payment once, and answers how it stands. |
| `attemptJournal.ts` | Remembers every payment, with its signed transaction. |
| `issuedAddresses.ts` | Gives out Bitcoin addresses, and remembers who got which. |
| `rail.ts` | The interface of one way to pay. |
| `bitcoin/`, `usdt/` | The two rails: addresses, transactions and proofs. `usdt/transferLog.ts` reads token transfers from a receipt. |
| `wdkAccounts.ts` | Every call to WDK. |
| `notSubmitted.ts` | The error that promises Paykit that nothing was sent. |

To add another way to pay, write a `PaymentRail` and pass it to
`WdkPaymentMethod`.

## Use it in another app

The folder is not self-contained. Copy it, and replace these imports:

- `src/config`: the networks, servers, token and endpoint IDs.
- `src/wallet`: assets and amounts, the fee rate, HTTP, the encoding of contract
  calls, the queue for spending, and the list of sent transactions.
- `src/settings`: one number for each wallet, the highest address that was given
  out, or -1 while a skip is owed. Never delete it, or a restored wallet gives out
  an address twice.
- `src/serialQueue.ts`: runs tasks one at a time. You can copy it as it is.
- `../store` and `../homeserver`: the database type, its errors, copying bytes,
  and the text form of a pubky. You can copy those two folders as they are.

Your app must also do this:

- **Allow the WDK methods.** `signTransaction` for both chains, and for the
  EVM chain `signTypedData`. Both can spend money, so call them only from
  `wdkAccounts.ts`. WDK must be unlocked, or a payment ends as "not submitted".
- **Send everything through one queue.** Wrap each other send from the same
  account in `inSpendingTurn`. Two transactions made at once can use the same
  coins or the same nonce. A send that gets no turn in time throws
  `StillSendingError`, and nothing was sent.
- **Use an RPC that keeps old receipts and takes a broadcast right after a burst
  of reads.** A payee can check a payment long after
  it was made. Without the receipt it cannot credit it, and a payer never learns
  that it paid. Some public RPCs answer 429 to the broadcast, because signing has
  just made six requests.
- **Call `resumePayments`**, and `flush` after it. Call it once the feed was read
  to its end: at each start, on each return to the front, and when the network is
  back. Otherwise call it with growing pauses, and only while the wallet's
  `payments()` lists one whose stage is neither `Finished` nor `Abandoned`. Start
  with the short pause again when a new one is open. A new
  block is not news that Paykit hears about. `HostLoop` in `../service` does this.
- **Back up the journal and the issued addresses** together with Paykit's own
  backup, and call `addresses.skipAfterRestore` on every restore. Never restore an
  attempt in the state `started`, because that [could pay
  twice](../../../docs/PAYKIT-NOTES.md#a-started-payment-in-a-backup).
  `../backup` and `../service/restore.ts` do this. The method declares
  `historySurvivesRestore: true`, which is right only with the journal in the
  backup and with `wasRestored`.
- **Never show an issued address as a receive address**, and never send your
  own money to one. Everything that it receives counts as that payer's payment.

## Sign, save, then broadcast

1. **Start.** Write the attempt ID to the journal.
2. **Sign.** WDK signs, and nothing is sent.
3. **Save.** Write the raw transaction to the journal.
4. **Broadcast.** Send the saved bytes. If an EVM node is too busy (HTTP 429), send
   them again after a second, three times at most in all.
5. **Ask the network** until it has the payment, for at most 20 seconds in all.

Steps 2 to 4 hold the chain's turn to spend, so that no other send picks the same
coins or nonce. The turn ends when the broadcast has really ended, also if `pay`
has answered before that. The next payment does not wait for step 5.

If the app stops before step 3 is done, nothing was sent, and the attempt has
failed. After step 3 the network may have the transaction, whatever an error
says. So a repeat sends the same bytes again, for 24 hours at most
(`longestCompletionMs`), and never signs a new transaction. If the wallet closes while a payment is being signed, the save
fails and nothing is sent.

A repeat must not replace another transaction of this wallet, such as a manual
send that took the same coins or nonce meanwhile. So each rail says with
`sendAgain` whether a repeat makes sense: for Bitcoin while no other transaction
spends one of the coins, and for USD₮ while the node does not count the nonce as
used. Without an answer, nothing is sent this time.

### The nonce of a USD₮ payment

The node may not list our last transaction yet, and two payments with one nonce
can never both run. So the payer gives `sign` the rail's last transactions from
the journal. The next nonce is the highest of:

- the node's count, with its pending transactions, and
- 1 + the nonce of each transaction that is paid, or that is open and less than
  24 hours old.

Older open ones are left out on purpose. They are not sent again, so the new
payment takes their nonce, and once it is in a block they can never run. The
Bitcoin rail does not need the list. Sends from outside Paykit are not in the
journal: for those, only the node's count helps.

## What it answers

| Situation | `pay` | `payment` |
|---|---|---|
| The ID is not in the journal | Pays | Undefined. `Pending` if the phone was ever restored: the payment may have been made after the backup |
| It cannot be paid: amount, address, balance, fee, another payment is still being sent, or for Bitcoin an earlier payment is still open or a coin is not confirmed | Throws `NotSubmitted` | As for an ID that is not in the journal if the payment itself was not valid, otherwise `Failed` |
| The app stopped before the transaction was saved | `Failed` | `Failed` |
| Another call is making this payment now | `Pending` | `Pending` |
| Saved, but the network does not show it, or cannot be asked | `Pending` | `Pending`. In the first 24 hours it also sends the same bytes again if that can replace no other transaction, without waiting for that |
| Bitcoin: in the mempool or in a block | `Paid` | `Paid` |
| USD₮: in a block on the current chain | `Paid` | `Paid` |
| Bitcoin: another transaction with 6 confirmations spent one of its coins | `Failed` | `Failed` |
| USD₮: reverted, in a block that is final | `Failed` | `Failed` |
| USD₮: no receipt. The node may have dropped it, so this never means failed | `Pending` | `Pending` |
| The journal cannot be read | Throws `Unknown` | Throws `Unknown` |

| Proof | `verify` |
|---|---|
| Confirmed | The time of the block |
| Wrong format, address, signer, asset or amount | Undefined, which refuses it |
| Not confirmed yet, no answer within 8 seconds, or an endpoint of another build | Throws `Unknown`, so Paykit asks again later |

`paidBy` is true only for a USD₮ proof that `verify` confirms. Bitcoin is
declared with `statesPayer: false`, so Paykit does not ask there.

`selectEndpoints` puts the requested asset first. It leaves out addresses that
it cannot read, a public Bitcoin address for a request or a billing period, and
a Bitcoin address that this wallet has already paid. It never answers
"undecided", because everything that decides is on the phone.

## Limits

- **One open Bitcoin payment.** The next one is refused until the earlier one is
  settled: an old transaction with a higher fee could replace a newer one that
  spends the same coins. A payment that no node took within 24 hours is not sent
  again, and stays open until another transaction spends its coins, or until the
  user says "I paid this" or "I did not pay this" about its request. After a wrong
  "I did not pay this" both can be paid, which the user is told.
- **Bitcoin pays with confirmed coins only.** After a payment the change has to
  confirm first. An unconfirmed coin can vanish, and the payment that spends it
  would stay open for ever.
- **The `bitkit-regtest` build can check less.** Its API answers 404 to
  `/tx/<txid>/outspend/<vout>` and `/address/<address>/txs/chain/<txid>`. So a
  Bitcoin payment that can never confirm stays pending there and blocks the next
  one, and a repeat can replace another transaction that took the same coins. A
  proof for an address with more than one page of transactions cannot be checked.
- **A USD₮ payment can stay pending for ever**, for example when another
  transaction used its nonce. No other payment waits for it here. The app itself
  refuses a second payment without a request to the same contact for 24 hours,
  while the saved bytes may still be sent again. After that it asks first
  (`paying.ts`).
- **A Bitcoin address is paid once**, unless the user called that payment not
  paid. That includes a public one, so a second payment without a request to the
  same public address is refused.
- **No fee bump.** A Bitcoin transaction with a fee that is too low stays
  pending.
- **A cap on fees.** 500 sats per vbyte for Bitcoin, and 0.01 ETH for USD₮.
  Without a fee rate from esplora there is no Bitcoin payment.
- **A USD₮ payment offers at least 1 gwei per gas, plus the tip.** A tiny base fee
  can grow 500 times within minutes, and the payment would be stuck. What is not
  used is not paid, but the account must hold the whole limit in ETH.
- **Bitcoin counts with one confirmation, USD₮ with its block.** A
  reorganization can take a credited payment back.
- **A payment to a list's address needs the record of `addresses`.** The backup
  holds it. An address that was given out after the last backup is unknown after
  a restore, so a payment to it cannot be credited. A restore skips 10
  addresses, so that nobody else gets it. That is not enough when more than 10 were
  given out. It also does not help when the same backup is restored twice, and the
  first restored phone never made a backup of its own: both phones then give out the
  same addresses. With no address on record, neither here nor in the backup, a
  restore only notes that it owes the skip, so it does not need the Bitcoin server.
  The next `issue` then looks for the highest used one on the chain, and skips 10
  after that. `highest` answers 0 until then, so a later restore owes it again.
- **Restores in a row make a gap.** Once there is an address on record, each one
  without a new address in between skips 10 more. A later search of the chain, after
  a loss of every record, looks past gaps of fewer than 40, so it can miss what comes
  after four such restores.
- **After a reinstall without a backup, an unpaid address can be given out
  again.** The phone then has no record, so it looks at the chain: it starts
  after the highest used address, and stops looking after 40 unused ones in a
  row. An address that was given out and not paid yet looks unused.
- **No account-wide history.** `allowanceHistory` is undefined.
- **The networks are the build's.** An open payment of another build stays
  pending until that build runs again.

## Tests

The specs' own test vectors are in `bitcoin/__tests__/fixtures` and
`usdt/__tests__/fixtures`. The tests use no network and no WDK, so check real
payments on a device.
