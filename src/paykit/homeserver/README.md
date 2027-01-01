# Homeserver adapter

Gives Paykit its `WalletHomeserver` on top of `@synonymdev/react-native-pubky`.
You can copy this folder into another app: it imports only npm packages.

```ts
import { createWalletHomeserver } from './homeserver';
import { pubkyClient } from './homeserver/pubkyClient';

const homeserver = createWalletHomeserver({
  client: pubkyClient,
  session: async (pubky) => savedSession(pubky), // { secret, homeserver } or undefined
  sessionIsCurrent: async (pubky, homeserver) => namesHomeserver(pubky, homeserver),
  onSessionRejected: (pubky) => signInAgainLater(pubky),
});
```

## What you must do

- **Set a request timeout.** The Pubky client has no time limit per call, so
  this adapter cannot end a request at Paykit's limit. Call `configureClient`
  with a `requestTimeoutMs` well below 10 seconds: one call here makes two or
  more requests.
- **Use the queue for your own session calls.** Wrap them, sign-out included,
  in `inSessionQueue`. Each call starts a new homeserver session, which ends
  the previous one of the same grant.
- **Do not sign in inside `onSessionRejected`.** It only tells you that a new
  sign-in is needed: the homeserver refused the session, or `sessionIsCurrent`
  answered `false`.
- **Throw from `sessionIsCurrent` when the lookup fails.** `false` means the
  user has moved to another homeserver.
- **Call the adapter's `sessionIsCurrent` once after the wallet opens.**
  Paykit may not ask, and the old homeserver can go on accepting the session.

## How it answers

| Case | Answer |
|---|---|
| A file under `/pub/` | Read publicly. No session or queue is involved. |
| 404 with a session | Absent only if `sessionExists` then answers `false`. An unknown grant also gives a 404, and a missing file could hide a payment. |
| 403 | `Refused` |
| A body over `maxReadBytes` (5 MiB) | `TooLarge` |
| Any other failed read | `Unavailable`, also for a timeout: react-native-pubky 0.16.0 reports a timeout and a lost connection the same way. |
| A failed write | `Unavailable` if it was certainly not stored, otherwise `Timeout`. |
| A failure on a later page of a list | An error, never part of the list. |
| A call that waited in the queue past Paykit's limit | `Timeout`, and the request is not sent. |

A request that was sent is never abandoned. The adapter answers when it is
over, because Paykit starts the next write of that file right after.

The size limit applies after the whole body has arrived. The Pubky client
cannot stop a download.

## Tests

`__tests__/homeserverContract.ts` checks any `WalletHomeserver` against
Paykit's contract. Pass it a function that makes an empty one.
