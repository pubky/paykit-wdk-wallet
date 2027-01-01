# The encrypted backup

One file in the user's own homeserver, at `/priv/paykit-wdk-wallet/v1/backup`.
It brings Paykit and the app's own tables back on another phone, or after the
database was deleted. Only the recovery phrase opens it.

`../service/backupKeeper.ts` makes the backups, and `../service/restore.ts`
restores them. [Backup and restore](../../../docs/PAYKIT-NOTES.md#backup-and-restore)
in the Paykit notes explains the order of the steps, and why.

## The files

| File | What it does |
|---|---|
| `backupFile.ts` | Reads and replaces the file on the homeserver. |
| `sealedFile.ts` | The key, and encrypting and opening the file. |
| `backupFormat.ts` | What a backup holds, and the strict reader. |
| `appRows.ts` | Reads, checks and writes the rows of the app's tables. |

## Rules

- **Never log** the text, the key or Paykit's backup. They hold the app's
  signing key.
- **Never replace the backup of another app.** `BackupKeeper` opens the file
  before each write. If it holds another app ID or does not open, the keeper
  writes nothing and reports `other-app`. There are two exceptions, each for the
  first backup of a new app only: the file that the user gave up with "Start over",
  and the backup of the app that the user removed from the identity. The enrolment
  record names that one backup (`mayReplace`), by the SHA-256 of the file or by the
  app ID. Any other file that took its place is safe.
- **Only a sure "nothing there" may enrol a new app**
  ([why](../../../docs/PAYKIT-NOTES.md#the-order)). `readBackupFile` answers
  undefined then. Any other failure throws a `HomeserverError`.
- **The `PaykitError` `backup-unusable` lasts.** Another key, a changed file, an
  unknown version or a wrong value: trying again does not help.

## When the database has rows already

That happens when a restore is repeated, and when the user takes back a phone
that another one took over from.

| Table | What wins |
|---|---|
| `contacts` | The backup's. A contact that only this phone has stays, and is linked again. So one that was removed on the other phone comes back. No contact has a list message, so each one gets the list again. |
| `orders` | `sent`, then `not-sent`, then `saved`. |
| `payments` | `paid`, then the user's answer "I did not pay this", from either side. Otherwise the backup's. |
| `payment_attempts` | `paid`, then `failed`, then `signed`, then `started`. |
| `credits`, `issued_addresses` | The row that is there. New ones are added. |

The signer ID is not in a table. The newer one wins, by the time when it was made
or taken over.

A `started` attempt of a backup is never written, because that [could pay
twice](../../../docs/PAYKIT-NOTES.md#a-started-payment-in-a-backup). The payment
method answers `Pending` for it, as for every attempt that a restored phone does
not know.
