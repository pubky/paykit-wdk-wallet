// The contract on a real SQLite file, then what it cannot reach from
// outside: failures in the middle of a commit, and the cost of a scan.
import { StorageError_Tags, type StorageError } from '@synonymdev/react-native-paykit';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';

import { SqliteWalletStore } from '../sqliteWalletStore';
import { makeTemporaryFolder, openNodeDatabase, type NodeDatabase } from './nodeDatabase';
import { bytes, describeWalletStoreContract, keysOf, put } from './walletStoreContract';

describeWalletStoreContract(() => {
  const folder = makeTemporaryFolder();
  const path = join(folder.path, 'wallet.db');
  let database = openNodeDatabase(path);
  return {
    store: new SqliteWalletStore(database),
    reopen: () => {
      database.close();
      database = openNodeDatabase(path);
      return new SqliteWalletStore(database);
    },
    cleanUp: () => {
      database.close();
      folder.remove();
    },
  };
});

describe('SqliteWalletStore', () => {
  const NAMESPACE = 'wallet';
  const owner = bytes(7);
  let folder: ReturnType<typeof makeTemporaryFolder>;
  let database: NodeDatabase;
  let store: SqliteWalletStore;

  beforeEach(() => {
    folder = makeTemporaryFolder();
    database = openNodeDatabase(join(folder.path, 'wallet.db'));
    database.exec('PRAGMA journal_mode = WAL');
    store = new SqliteWalletStore(database);
    store.acquire(NAMESPACE, owner);
    store.commitIf(NAMESPACE, owner, [put([1])]);
  });
  afterEach(() => {
    database.close();
    folder.remove();
  });

  const commitTwo = () => store.commitIf(NAMESPACE, owner, [put([2]), put([3])]);

  /** Fail each statement that starts with a key of `failures`, with its message. */
  function failOn(failures: Record<string, string>) {
    database.beforeStatement = (sql) => {
      for (const [start, message] of Object.entries(failures)) {
        if (sql.startsWith(start)) throw new Error(message);
      }
    };
  }
  const stopFailing = () => failOn({});

  function tagThrownBy(action: () => unknown): StorageError_Tags | 'nothing thrown' {
    try {
      action();
    } catch (error) {
      return (error as StorageError).tag;
    }
    return 'nothing thrown';
  }

  const MESSAGES: [string, StorageError_Tags][] = [
    ['Error code 13: database or disk is full', StorageError_Tags.Full],
    ['database disk image is malformed', StorageError_Tags.Corrupt],
    ['database is locked', StorageError_Tags.Unavailable],
    ['something new', StorageError_Tags.Other],
  ];

  describe.each(['BEGIN', 'INSERT', 'COMMIT'])('when %s fails', (statement) => {
    it.each(MESSAGES)('applies nothing and reports "%s" as %s', (message, tag) => {
      failOn({ [statement]: message });
      expect(tagThrownBy(commitTwo)).toBe(tag);
      stopFailing();
      expect(keysOf(store)).toEqual([[1]]);
      expect(commitTwo()).toBe(true);
      expect(keysOf(store)).toEqual([[1], [2], [3]]);
    });
  });

  it('undoes the first write when the second fails', () => {
    let inserts = 0;
    database.beforeStatement = (sql) => {
      if (sql.startsWith('INSERT') && ++inserts === 2) throw new Error('disk I/O error');
    };
    expect(tagThrownBy(commitTwo)).toBe(StorageError_Tags.Unavailable);
    expect(keysOf(store)).toEqual([[1]]);
  });

  describe('when ROLLBACK fails too', () => {
    beforeEach(() => {
      failOn({ COMMIT: 'database is locked', ROLLBACK: 'disk I/O error' });
      expect(tagThrownBy(commitTwo)).toBe(StorageError_Tags.Unknown);
    });

    it('refuses to read until the transaction is over', () => {
      expect(tagThrownBy(() => keysOf(store))).toBe(StorageError_Tags.Unavailable);
      expect(tagThrownBy(() => store.get(NAMESPACE, bytes(2)))).toBe(StorageError_Tags.Unavailable);
      stopFailing();
      expect(keysOf(store)).toEqual([[1]]);
    });

    it('recovers in the next commit', () => {
      stopFailing();
      expect(store.commitIf(NAMESPACE, owner, [put([4])])).toBe(true);
      expect(keysOf(store)).toEqual([[1], [4]]);
    });
  });

  describe('when SQLite has already rolled back', () => {
    it('reports a full disk during the writes as Full', () => {
      database.exec('PRAGMA max_page_count = 4');
      const large = Array<number>(50_000).fill(1);
      expect(tagThrownBy(() => store.commitIf(NAMESPACE, owner, [put([2], large)]))).toBe(StorageError_Tags.Full);
      expect(keysOf(store)).toEqual([[1]]);
      expect(commitTwo()).toBe(true);
    });

    it.each([
      ['database or disk is full', StorageError_Tags.Full],
      ['disk I/O error', StorageError_Tags.Unknown],
    ])('reports "%s" at COMMIT as %s', (message, tag) => {
      database.beforeStatement = (sql) => {
        if (sql !== 'COMMIT') return;
        stopFailing();
        database.exec('ROLLBACK');
        throw new Error(message);
      };
      expect(tagThrownBy(commitTwo)).toBe(tag);
      expect(keysOf(store)).toEqual([[1]]);
    });
  });

  it('loses an unfinished commit in a crash, and nothing else', () => {
    const crashed = join(folder.path, 'crashed.db');
    database.beforeStatement = (sql) => {
      if (sql !== 'COMMIT') return;
      // The files as a crash at this moment leaves them.
      copyFileSync(join(folder.path, 'wallet.db'), crashed);
      copyFileSync(join(folder.path, 'wallet.db-wal'), `${crashed}-wal`);
    };
    commitTwo();
    const afterCrash = openNodeDatabase(crashed);
    expect(keysOf(new SqliteWalletStore(afterCrash))).toEqual([[1]]);
    afterCrash.close();
  });

  it('reports a failed read', () => {
    failOn({ SELECT: 'file is not a database' });
    expect(tagThrownBy(() => store.get(NAMESPACE, bytes(1)))).toBe(StorageError_Tags.Corrupt);
    expect(tagThrownBy(() => keysOf(store))).toBe(StorageError_Tags.Corrupt);
  });

  it('scans with a range of the primary key, without sorting', () => {
    let scan = '';
    database.beforeStatement = (sql) => void (scan = sql);
    keysOf(store, [1], { after: [1, 1] });
    const plan = database.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${scan}`, [NAMESPACE, bytesView(1), bytesView(2), 1]);
    expect(plan.map((step) => step.detail)).toEqual([
      'SEARCH paykit_entries USING PRIMARY KEY (namespace=? AND key>? AND key<?)',
    ]);
  });
});

const bytesView = (...values: number[]) => new Uint8Array(values);
