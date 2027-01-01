// Keeps the app's reads and writes out of a transaction that failed to end.
//
// Paykit's store and the app's own tables share one connection. When a COMMIT
// and its ROLLBACK both fail, the transaction stays open. A write would then
// become part of it, and be undone with it later: a payment that was sent would
// look unsent. All calls are synchronous, so at any other time no transaction of
// the store is open when the app's code runs.
import { StorageError } from '@synonymdev/react-native-paykit';

import type { SqlDatabase } from './sqlDatabase';
import { isNoTransactionError, withStorageErrors } from './storageErrors';

const rollbackOwed = new WeakSet<SqlDatabase>();

/** Call it when a ROLLBACK failed, so the transaction may still be open. */
export function oweRollback(database: SqlDatabase): void {
  rollbackOwed.add(database);
}

/**
 * Runs `action` after it has ended a transaction that was left open, and throws
 * any failure as a StorageError. Use it for every read and write on the
 * database: inside that transaction a read returns what was never committed.
 */
export function outsideTransaction<Result>(database: SqlDatabase, action: () => Result): Result {
  return withStorageErrors(() => {
    finishOwedRollback(database);
    return action();
  });
}

/**
 * Runs `action` in a transaction of its own: all of its writes are kept, or none.
 * Throws any failure as a StorageError. After a failed COMMIT it cannot tell
 * which of the two happened, so use it for writes that can be repeated.
 */
export function inTransaction(database: SqlDatabase, action: () => void): void {
  outsideTransaction(database, () => {
    database.exec('BEGIN IMMEDIATE');
    try {
      action();
      database.exec('COMMIT');
    } catch (failure) {
      try {
        database.exec('ROLLBACK');
      } catch (rollbackFailure) {
        if (!isNoTransactionError(rollbackFailure)) oweRollback(database);
      }
      throw failure;
    }
  });
}

function finishOwedRollback(database: SqlDatabase): void {
  if (!rollbackOwed.has(database)) return;
  try {
    database.exec('ROLLBACK');
  } catch (failure) {
    if (!isNoTransactionError(failure)) throw new StorageError.Unavailable();
  }
  rollbackOwed.delete(database);
}
