// Opens the encrypted database that holds Paykit's state, and keeps its key
// in the Keychain or Keystore. README.md explains each case.
//
// Never put the key, or an error from a call that was given it, in a log.
import { bytesToHex } from '@noble/hashes/utils';
import { StorageError } from '@synonymdev/react-native-paykit';
import { getRandomValues } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { deleteDatabaseSync, openDatabaseSync } from 'expo-sqlite';

import type { SqlDatabase, SqlValue } from './sqlDatabase';
import { withStorageErrors } from './storageErrors';

const DATABASE_NAME = 'paykit-wallet.db';
const KEY_ITEM = 'paykit-wallet-database-key';
const SYNCHRONOUS_FULL = 2;

/** `owner` is the public key the database belongs to; `key` is 32 bytes as hex. */
type KeyRecord = { owner: string; key: string };

/**
 * Opens the database of `owner`, a public key. Starts an empty one when there
 * is no key for that owner, which deletes another owner's database.
 *
 * Close the database before you open or delete it again, and never run this
 * at the same time as deleteWalletDatabase.
 */
export function openWalletDatabase(owner: string): SqlDatabase {
  const record = readKeyRecord();
  if (record?.owner === owner) return openEncrypted(record.key);

  // A new key cannot open the old files. Delete them before the new key is
  // saved, so that after a crash in between the next open does this again.
  deleteDatabaseFiles();
  return openEncrypted(createKey(owner));
}

/** Deletes the database and its key. The database must be closed. */
export async function deleteWalletDatabase(): Promise<void> {
  deleteDatabaseFiles();
  await SecureStore.deleteItemAsync(KEY_ITEM);
}

/** Undefined only when there is no record. A failed read must never look like that. */
function readKeyRecord(): KeyRecord | undefined {
  let stored: string | null;
  try {
    stored = SecureStore.getItem(KEY_ITEM);
  } catch {
    throw new StorageError.Unavailable();
  }
  if (stored === null) return undefined;
  try {
    const { owner, key } = JSON.parse(stored) as KeyRecord;
    if (typeof owner === 'string' && /^[0-9a-f]{64}$/.test(key)) return { owner, key };
  } catch {
    // Falls through: JSON.parse can quote the record in its error.
  }
  throw new StorageError.Corrupt();
}

function createKey(owner: string): string {
  // Not getRandomBytes: in a dev build it can fall back to Math.random.
  const key = bytesToHex(getRandomValues(new Uint8Array(32)));
  const record: KeyRecord = { owner, key };
  try {
    SecureStore.setItem(KEY_ITEM, JSON.stringify(record), {
      // Paykit also runs while the phone is locked, and the key must not move to another one.
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  } catch {
    throw new StorageError.Unavailable();
  }
  return key;
}

function deleteDatabaseFiles(): void {
  // deleteDatabaseSync deletes only the named file, and throws if it is absent.
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      deleteDatabaseSync(DATABASE_NAME + suffix);
    } catch (failure) {
      const absent = failure instanceof Error && failure.message.includes('not found');
      if (!absent) throw failure;
    }
  }
}

function openEncrypted(key: string): SqlDatabase {
  const database = withStorageErrors(openConnection);
  try {
    configure(database, key);
  } catch (failure) {
    database.close();
    throw failure;
  }
  return database;
}

function openConnection(): SqlDatabase {
  // A new connection, so that no earlier one's open transaction comes back.
  // It also keeps the decrypted data out of Expo's SQLite dev tools.
  const database = openDatabaseSync(DATABASE_NAME, { useNewConnection: true });
  return {
    exec: (sql) => database.execSync(sql),
    run: (sql, params = []) => void database.runSync(sql, params),
    get: <Row>(sql: string, params: SqlValue[] = []) =>
      database.getFirstSync<Row>(sql, params) ?? undefined,
    all: (sql, params = []) => database.getAllSync(sql, params),
    close: () => database.closeSync(),
  };
}

function configure(database: SqlDatabase, key: string): void {
  // The key comes first: nothing can be read before it. The x'' form is the
  // raw key, so SQLCipher derives nothing from it.
  withStorageErrors(() => database.exec(`PRAGMA key = "x'${key}'"`));

  // Plain SQLite ignores PRAGMA key and would store everything unencrypted.
  if (!withStorageErrors(() => database.get('PRAGMA cipher_version'))) {
    throw new Error('expo-sqlite was built without SQLCipher. Set useSQLCipher in app.json and run prebuild.');
  }

  const settings = withStorageErrors(() => {
    // The first read. It fails when the key does not fit the file.
    database.get('SELECT count(*) FROM sqlite_master');
    const journal = database.get<{ journal_mode: string }>('PRAGMA journal_mode = WAL');
    database.exec('PRAGMA synchronous = FULL');
    // On iOS fsync can leave data in the drive's cache; F_FULLFSYNC does not.
    // A lost commit can mean a second payment. Android ignores this.
    database.exec('PRAGMA fullfsync = ON');
    const sync = database.get<{ synchronous: number }>('PRAGMA synchronous');
    return { journalMode: journal?.journal_mode, synchronous: sync?.synchronous };
  });
  if (settings.journalMode !== 'wal' || settings.synchronous !== SYNCHRONOUS_FULL) {
    throw new Error('SQLite did not accept the WAL and synchronous settings that keep a commit durable.');
  }
}
