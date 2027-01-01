// Paykit's WalletStore on one SQLite table.
//
// Paykit calls these methods synchronously on the JavaScript thread, so two
// calls never interleave. README.md lists the rules the store keeps.
import { bytesToHex } from '@noble/hashes/utils';
import {
  StorageError,
  StorageError_Tags,
  StoreEntry,
  StoreWrite_Tags,
  type StoreWrite,
  type WalletStore,
} from '@synonymdev/react-native-paykit';

import { firstKeyAfterPrefix, isBefore } from './keyRange';
import type { SqlDatabase, SqlValue } from './sqlDatabase';
import { isNoTransactionError, storageErrorFrom, withStorageErrors } from './storageErrors';

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS paykit_entries (
  namespace TEXT NOT NULL,
  key BLOB NOT NULL,
  value BLOB NOT NULL,
  PRIMARY KEY (namespace, key)
) WITHOUT ROWID`;

/** A bound BLOB. SQLite libraries can bind an empty one as NULL. */
const BLOB = "ifnull(?, x'')";

type EntryRow = { key: Uint8Array; value: Uint8Array };

export class SqliteWalletStore implements WalletStore {
  /**
   * Each owned namespace's owner token, as hex. Memory is enough because
   * the app is one process, and its end must free every namespace anyway.
   */
  private readonly owners = new Map<string, string>();

  /** A ROLLBACK failed, so the transaction may still be open. */
  private rollbackOwed = false;

  /** Make one store for each open database: a second one would not see the first one's owners. */
  constructor(private readonly database: SqlDatabase) {
    withStorageErrors(() => database.exec(CREATE_TABLE));
  }

  get(namespace: string, key: ArrayBuffer): ArrayBuffer | undefined {
    return withStorageErrors(() => {
      this.finishOwedRollback();
      const row = this.database.get<Pick<EntryRow, 'value'>>(
        `SELECT value FROM paykit_entries WHERE namespace = ? AND key = ${BLOB}`,
        [namespace, new Uint8Array(key)],
      );
      return row && copyToBuffer(row.value);
    });
  }

  scan(namespace: string, prefix: ArrayBuffer, after: ArrayBuffer | undefined, limit: number): StoreEntry[] {
    return withStorageErrors(() => {
      this.finishOwedRollback();
      const range = prefixRange(namespace, prefix, after);
      const rows = this.database.all<EntryRow>(
        `SELECT key, value FROM paykit_entries WHERE ${range.where} ORDER BY key LIMIT ?`,
        [...range.params, limit],
      );
      return rows.map((row) => StoreEntry.create({ key: copyToBuffer(row.key), value: copyToBuffer(row.value) }));
    });
  }

  /** False for any live owner, also the same one: Paykit makes a new token for each open. */
  acquire(namespace: string, owner: ArrayBuffer): boolean {
    if (this.owners.has(namespace)) return false;
    this.owners.set(namespace, ownerToken(owner));
    return true;
  }

  release(namespace: string, owner: ArrayBuffer): void {
    if (this.isOwner(namespace, owner)) this.owners.delete(namespace);
  }

  commitIf(namespace: string, owner: ArrayBuffer, writes: StoreWrite[]): boolean {
    if (!this.isOwner(namespace, owner)) return false;
    withStorageErrors(() => {
      this.finishOwedRollback();
      this.database.exec('BEGIN IMMEDIATE');
    });
    let commitSent = false;
    try {
      for (const write of writes) this.apply(namespace, write);
      commitSent = true;
      this.database.exec('COMMIT');
    } catch (failure) {
      throw this.rollBack(storageErrorFrom(failure), commitSent);
    }
    return true;
  }

  private isOwner(namespace: string, owner: ArrayBuffer): boolean {
    return this.owners.get(namespace) === ownerToken(owner);
  }

  private apply(namespace: string, write: StoreWrite): void {
    switch (write.tag) {
      case StoreWrite_Tags.Put:
        this.database.run(
          `INSERT OR REPLACE INTO paykit_entries (namespace, key, value) VALUES (?, ${BLOB}, ${BLOB})`,
          [namespace, new Uint8Array(write.inner.key), new Uint8Array(write.inner.value)],
        );
        break;
      case StoreWrite_Tags.Delete:
        this.database.run(`DELETE FROM paykit_entries WHERE namespace = ? AND key = ${BLOB}`, [
          namespace,
          new Uint8Array(write.inner.key),
        ]);
        break;
      case StoreWrite_Tags.DeletePrefix: {
        const range = prefixRange(namespace, write.inner.prefix);
        this.database.run(`DELETE FROM paykit_entries WHERE ${range.where}`, range.params);
        break;
      }
    }
  }

  /**
   * Undoes a failed commit and returns the error to report: `failure` when
   * nothing was applied, Unknown when that is not certain.
   */
  private rollBack(failure: StorageError, commitSent: boolean): StorageError {
    try {
      this.database.exec('ROLLBACK');
      return failure;
    } catch (rollbackFailure) {
      if (!isNoTransactionError(rollbackFailure)) {
        this.rollbackOwed = true;
        return new StorageError.Unknown();
      }
      // SQLite rolls back by itself after some errors, such as a full disk.
      // Before COMMIT that is certain. After it, a full disk means the commit
      // record was not written, but other errors can follow a complete write.
      const nothingApplied = !commitSent || failure.tag === StorageError_Tags.Full;
      return nothingApplied ? failure : new StorageError.Unknown();
    }
  }

  /**
   * Ends a transaction that a failed ROLLBACK left open. Reads do this too:
   * inside it they would return writes that were never committed.
   */
  private finishOwedRollback(): void {
    if (!this.rollbackOwed) return;
    try {
      this.database.exec('ROLLBACK');
    } catch (failure) {
      if (!isNoTransactionError(failure)) throw new StorageError.Unavailable();
    }
    this.rollbackOwed = false;
  }
}

/**
 * The WHERE clause for the keys that start with `prefix`, past `after` when
 * given. It compares the key column itself, so SQLite reads only that part
 * of the primary key. It has one lower bound because SQLite seeks to only
 * one, and would read and skip every key between the two.
 */
function prefixRange(
  namespace: string,
  prefix: ArrayBuffer,
  after?: ArrayBuffer,
): { where: string; params: SqlValue[] } {
  const first = new Uint8Array(prefix);
  const previous = after && new Uint8Array(after);
  const end = firstKeyAfterPrefix(first);

  const startsAfterPrevious = previous !== undefined && !isBefore(previous, first);
  let where = `namespace = ? AND key ${startsAfterPrevious ? '>' : '>='} ${BLOB}`;
  const params: SqlValue[] = [namespace, startsAfterPrevious ? previous : first];
  if (end) {
    where += ` AND key < ${BLOB}`;
    params.push(end);
  }
  return { where, params };
}

function ownerToken(owner: ArrayBuffer): string {
  return bytesToHex(new Uint8Array(owner));
}

/** A copy, because `bytes` can be a view into a larger buffer. */
function copyToBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}
