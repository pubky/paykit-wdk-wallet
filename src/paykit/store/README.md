# Paykit's encrypted store

Paykit keeps its state in a store that the app supplies: the `WalletStore`
interface of `@synonymdev/react-native-paykit`. This folder implements it with
`expo-sqlite` (SQLCipher) and keeps the key in `expo-secure-store`.

You can copy the folder into another app. It imports only npm packages:
`@synonymdev/react-native-paykit`, `expo-sqlite`, `expo-secure-store`,
`expo-crypto` and `@noble/hashes`.

```ts
const database = openWalletDatabase(publicKey);
const store = new SqliteWalletStore(database);
// Pass the store to Paykit. After Paykit has shut down:
database.close();
```

Set `useSQLCipher` for the `expo-sqlite` plugin in `app.json`, and keep the
`SQLite` folder out of device backups. Opening fails without SQLCipher.

## Rules the store keeps

- **One owner per namespace.** `acquire` answers false while anyone owns the
  namespace, also for the same owner. Owners live in memory, so use the
  database from one process, and make one store for each open database.
- **All or nothing.** A commit is one `BEGIN IMMEDIATE` … `COMMIT`
  transaction. It is on disk when `commitIf` returns (WAL, `synchronous=FULL`,
  and `fullfsync` on iOS).
- **Errors say what happened.** `Full`, `Corrupt`, `Unavailable` and `Other`
  mean that nothing was applied. `Unknown` means that the store cannot tell.
  Close and reopen the database after `Unknown`.
- **Nothing runs inside a transaction that could not end.** If a COMMIT and its
  ROLLBACK both fail, the next call ends the transaction first, or throws
  `Unavailable`. If your app has tables of its own in this database, wrap each
  read and write in `outsideTransaction` (`transaction.ts`), and writes that
  belong together in `inTransaction`.
- **Reads cost what they return.** `scan` uses a range of the primary key.

## Opening

The key record holds 32 random bytes and the public key that the database
belongs to. It stays on this device and is readable after the first unlock.

| Key record | Database file | What happens |
|---|---|---|
| Missing | Any | Delete the files, make a key, start empty. |
| For another public key | Any | The same. |
| Present | Missing (an iOS reinstall keeps the Keychain) | Start empty with the same key. |
| Present | Does not decrypt | `Corrupt`. Nothing is deleted. |
| Present but damaged | Any | `Corrupt`. Nothing is deleted. |
| Cannot be read, for example before the first unlock | Any | `Unavailable`. Nothing is deleted. |

After `Corrupt`, do not call `deleteWalletDatabase()` by yourself: the file
can hold the only evidence of a payment. Call it only when the user chooses to
start again.

On Android, `expo-secure-store` also reports a value that it can no longer
decrypt as missing, so that case starts empty.

## Tests

`__tests__/walletStoreContract.ts` checks any `WalletStore`. It runs here on
`node:sqlite`, which has no encryption. Check on a device that the database
opens again after a restart and that the file is encrypted.
