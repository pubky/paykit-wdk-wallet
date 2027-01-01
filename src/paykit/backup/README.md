# The encrypted backup

One file in the user's own homeserver, at `/priv/paykit-wdk-wallet/v1/backup`.
It brings Paykit and the app's own tables back on another phone, or after the
database was deleted. Only the recovery phrase opens it.

`../service/backupKeeper.ts` makes the backups, and `../service/restore.ts`
restores them. In short:

```ts
const key = backupKeyFrom(identitySecret);

// Back up. Paykit first, then the rows, so that they hold every payment that Paykit knows.
const paykitBackup = await wallet.backup();
const rows = readAppRows(database);
const text = writeBackup({ publicKey, appId, signerId, takenAtMs, paykitBackup, highestIssuedAddress, rows });
await replaceBackupFile(homeserver, publicKey, sealBackup(key, publicKey, text));

// Restore. The rows first, because Paykit can ask about them at once.
const file = await readBackupFile(homeserver, publicKey);
if (!file) return enrolNewApp();
const backup = readBackup(openBackup(key, publicKey, file), publicKey);
writeAppRows(database, backup.rows);
await addresses.skipAfterRestore(backup.highestIssuedAddress);
const wallet = await host.restore(toBuffer(backup.appId), backup.paykitBackup);
```

`homeserver` is the `WalletHomeserver` of `../homeserver`.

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
- **Only a sure "nothing there" may enrol a new app.** `readBackupFile` answers
  undefined then. Any other failure throws a `HomeserverError`, and a new app
  would later replace the backup that could not be read.
- **`BackupUnusableError` lasts.** Another key, a changed file, an unknown
  version or a wrong value: trying again does not help.

## When the database has rows already

That happens when a restore is repeated, and when the user takes back a phone
that another one took over from.

| Table | What wins |
|---|---|
| `contacts` | The backup's replace all. They have no list message, so each contact gets the list again. |
| `orders` | `sent`, then `not-sent`, then `saved`. |
| `payments` | `paid` stays. Otherwise the backup's. |
| `payment_attempts` | `paid`, then `failed`, then `signed`, then `started`. |
| `credits`, `issued_addresses` | The row that is there. New ones are added. |

**A `started` attempt of a backup is never written.** On the phone that wrote it,
`started` means that nothing was sent. In a backup it does not: the phone may
have paid right after. Without the row the payment method answers "not known",
and Paykit keeps the payment in doubt.
