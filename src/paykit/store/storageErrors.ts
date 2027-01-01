// Turns a SQLite failure into the StorageError that Paykit understands.
//
// expo-sqlite gives every SQLite failure the same code, and its text has
// SQLite's own number only for some calls, so this matches SQLite's fixed
// messages. They are the same on iOS and Android.
import { StorageError } from '@synonymdev/react-native-paykit';

const CORRUPT = [
  'database disk image is malformed',
  'malformed database schema',
  // SQLCipher's answer to a wrong key, too.
  'file is not a database',
];

const UNAVAILABLE = [
  'database is locked',
  'database table is locked',
  'disk I/O error',
  'unable to open database file',
  // From expo-sqlite itself.
  'Could not open database',
  'Access to closed resource',
];

function includesAny(failure: unknown, messages: string[]): boolean {
  const text = failure instanceof Error ? failure.message : String(failure);
  return messages.some((message) => text.includes(message));
}

/** Drops the original text on purpose: it can hold SQL, and so the key. */
export function storageErrorFrom(failure: unknown): StorageError {
  if (StorageError.instanceOf(failure)) return failure;
  if (includesAny(failure, ['database or disk is full'])) return new StorageError.Full();
  if (includesAny(failure, CORRUPT)) return new StorageError.Corrupt();
  if (includesAny(failure, UNAVAILABLE)) return new StorageError.Unavailable();
  return new StorageError.Other();
}

/** True when ROLLBACK failed because the transaction was already over. */
export function isNoTransactionError(failure: unknown): boolean {
  return includesAny(failure, ['no transaction is active']);
}

/** Runs `action` and throws any failure as a StorageError. */
export function withStorageErrors<Result>(action: () => Result): Result {
  try {
    return action();
  } catch (failure) {
    throw storageErrorFrom(failure);
  }
}
