// What opening does with the key and the files. expo-sqlite is replaced by
// node:sqlite plus a check of the key, because Node has no SQLCipher.
import { StorageError, StorageError_Tags } from '@synonymdev/react-native-paykit';
import { randomFillSync } from 'node:crypto';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { deleteWalletDatabase, openWalletDatabase } from '../openWalletDatabase';
import type { SqlDatabase } from '../sqlDatabase';
import { makeTemporaryFolder, openNodeDatabase } from './nodeDatabase';

const DATABASE = 'paykit-wallet.db';
const KEY_ITEM = 'paykit-wallet-database-key';

const mockPhone = {
  folder: '',
  secureItems: new Map<string, string>(),
  secureOptions: undefined as unknown,
  secureStoreFailure: undefined as string | undefined,
  /** The key that each database file was made with. */
  fileKeys: new Map<string, string>(),
  openConnections: 0,
  hasSqlCipher: true,
  /** Answers to a PRAGMA that replace SQLite's own. */
  pragmas: {} as Record<string, unknown>,
  statements: [] as string[],
};
const mockOpenNodeDatabase = openNodeDatabase;
const mockRandomFill = randomFillSync;

jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => mockRandomFill(array),
}));

jest.mock('expo-secure-store', () => {
  const failIfAsked = () => {
    if (mockPhone.secureStoreFailure) throw new Error(mockPhone.secureStoreFailure);
  };
  return {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'after first unlock, this device',
    getItem: (name: string) => {
      failIfAsked();
      return mockPhone.secureItems.get(name) ?? null;
    },
    setItem: (name: string, value: string, options: unknown) => {
      failIfAsked();
      mockPhone.secureItems.set(name, value);
      mockPhone.secureOptions = options;
    },
    deleteItemAsync: async (name: string) => void mockPhone.secureItems.delete(name),
  };
});

jest.mock('expo-sqlite', () => {
  const { existsSync: exists, rmSync: remove } = jest.requireActual('node:fs');
  const { join: joinPath } = jest.requireActual('node:path');
  return {
    openDatabaseSync: (name: string) => {
      const database = mockOpenNodeDatabase(joinPath(mockPhone.folder, name));
      mockPhone.openConnections += 1;
      return {
        execSync: (sql: string) => {
          mockPhone.statements.push(sql);
          const key = /^PRAGMA key = "x'(.*)'"$/.exec(sql)?.[1];
          if (!key) return database.exec(sql);
          if (!mockPhone.fileKeys.has(name)) mockPhone.fileKeys.set(name, key);
          database.beforeStatement = (statement) => {
            if (!statement.startsWith('PRAGMA') && mockPhone.fileKeys.get(name) !== key) {
              throw new Error('Error code 26: file is not a database');
            }
          };
        },
        runSync: database.run,
        getFirstSync: (sql: string, params: []) => {
          mockPhone.statements.push(sql);
          if (sql === 'PRAGMA cipher_version') return mockPhone.hasSqlCipher ? { cipher_version: '4' } : null;
          return mockPhone.pragmas[sql] ?? database.get(sql, params) ?? null;
        },
        getAllSync: database.all,
        closeSync: () => {
          database.close();
          mockPhone.openConnections -= 1;
        },
      };
    },
    deleteDatabaseSync: (name: string) => {
      const path = joinPath(mockPhone.folder, name);
      if (name === 'paykit-wallet.db' && mockPhone.openConnections > 0) {
        throw new Error(`Unable to delete database ${path} that is currently open. Close it prior to deletion`);
      }
      if (!exists(path)) throw new Error(`Database ${path} not found`);
      remove(path);
      mockPhone.fileKeys.delete(name);
    },
  };
});

describe('openWalletDatabase', () => {
  let folder: ReturnType<typeof makeTemporaryFolder>;
  let opened: SqlDatabase[];

  beforeEach(() => {
    folder = makeTemporaryFolder();
    opened = [];
    Object.assign(mockPhone, {
      folder: folder.path,
      secureItems: new Map(),
      secureOptions: undefined,
      secureStoreFailure: undefined,
      fileKeys: new Map(),
      openConnections: 0,
      hasSqlCipher: true,
      pragmas: {},
      statements: [],
    });
  });
  afterEach(() => {
    if (mockPhone.openConnections > 0) opened.at(-1)?.close();
    folder.remove();
  });

  const fileExists = (suffix = '') => existsSync(join(folder.path, DATABASE + suffix));
  const savedRecord = () => JSON.parse(mockPhone.secureItems.get(KEY_ITEM)!) as { owner: string; key: string };

  function open(owner: string): SqlDatabase {
    const database = openWalletDatabase(owner);
    opened.push(database);
    return database;
  }

  /** Opens, leaves a table as a mark, and closes. */
  function makeDatabaseWithMark(owner: string) {
    const database = open(owner);
    database.exec('CREATE TABLE mark (x)');
    database.close();
  }
  const hasMark = (database: SqlDatabase) =>
    database.get("SELECT 1 FROM sqlite_master WHERE name = 'mark'") !== undefined;

  function errorFrom(action: () => unknown): Error {
    try {
      action();
    } catch (error) {
      return error as Error;
    }
    throw new Error('Nothing was thrown');
  }
  const tagFrom = (action: () => unknown) => (errorFrom(action) as StorageError).tag;

  it('makes a key that stays on this device and opens the same data again', () => {
    makeDatabaseWithMark('alice');
    const record = savedRecord();
    expect(record).toEqual({ owner: 'alice', key: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(mockPhone.secureOptions).toEqual({ keychainAccessible: 'after first unlock, this device' });

    expect(hasMark(open('alice'))).toBe(true);
    expect(savedRecord()).toEqual(record);
  });

  it('gives the key before any other statement, and asks for durable commits', () => {
    const database = open('alice');
    expect(mockPhone.statements[0]).toBe(`PRAGMA key = "x'${savedRecord().key}'"`);
    expect(database.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'wal' });
    expect(database.get('PRAGMA synchronous')).toEqual({ synchronous: 2 });
    expect(mockPhone.statements).toContain('PRAGMA fullfsync = ON');
  });

  it('starts empty when the key is missing', () => {
    makeDatabaseWithMark('alice');
    const { key } = savedRecord();
    writeFileSync(join(folder.path, `${DATABASE}-wal`), 'old');
    writeFileSync(join(folder.path, `${DATABASE}-shm`), 'old');
    mockPhone.secureItems.clear();

    expect(hasMark(open('alice'))).toBe(false);
    expect(savedRecord().key).not.toBe(key);
  });

  it('starts empty for another owner', () => {
    makeDatabaseWithMark('alice');
    const { key } = savedRecord();
    expect(hasMark(open('bob'))).toBe(false);
    expect(savedRecord().owner).toBe('bob');
    expect(savedRecord().key).not.toBe(key);
  });

  it('keeps the key when only the file is missing', () => {
    makeDatabaseWithMark('alice');
    const record = savedRecord();
    rmSync(join(folder.path, DATABASE));
    expect(hasMark(open('alice'))).toBe(false);
    expect(savedRecord()).toEqual(record);
  });

  it('deletes nothing when the key cannot be read', () => {
    makeDatabaseWithMark('alice');
    mockPhone.secureStoreFailure = 'User interaction is not allowed';
    expect(tagFrom(() => open('alice'))).toBe(StorageError_Tags.Unavailable);
    expect(tagFrom(() => open('bob'))).toBe(StorageError_Tags.Unavailable);

    mockPhone.secureStoreFailure = undefined;
    expect(hasMark(open('alice'))).toBe(true);
  });

  it.each(['not JSON', 'null', '{"owner":"alice"}', '{"owner":"alice","key":"abc"}'])(
    'deletes nothing when the key record is damaged: %s',
    (record) => {
      makeDatabaseWithMark('alice');
      mockPhone.secureItems.set(KEY_ITEM, record);
      expect(tagFrom(() => open('alice'))).toBe(StorageError_Tags.Corrupt);
      expect(fileExists()).toBe(true);
      expect(mockPhone.secureItems.get(KEY_ITEM)).toBe(record);
    },
  );

  it('reports a file that does not decrypt, keeps it, and closes it', () => {
    makeDatabaseWithMark('alice');
    const record = savedRecord();
    mockPhone.fileKeys.set(DATABASE, 'another key');
    const error = errorFrom(() => open('alice'));
    expect((error as StorageError).tag).toBe(StorageError_Tags.Corrupt);
    expect(String(error) + JSON.stringify(error)).not.toContain(record.key);
    expect(fileExists()).toBe(true);
    expect(savedRecord()).toEqual(record);
    expect(mockPhone.openConnections).toBe(0);
  });

  it('refuses a build without SQLCipher', () => {
    mockPhone.hasSqlCipher = false;
    expect(() => open('alice')).toThrow('without SQLCipher');
    expect(mockPhone.openConnections).toBe(0);
  });

  it.each([
    ['PRAGMA journal_mode = WAL', { journal_mode: 'delete' }],
    ['PRAGMA synchronous', { synchronous: 1 }],
  ])('refuses to open when %s did not take effect', (pragma, answer) => {
    mockPhone.pragmas[pragma] = answer;
    expect(() => open('alice')).toThrow('durable');
    expect(mockPhone.openConnections).toBe(0);
  });

  describe('deleteWalletDatabase', () => {
    it('deletes the files and the key', async () => {
      makeDatabaseWithMark('alice');
      writeFileSync(join(folder.path, `${DATABASE}-wal`), 'old');
      writeFileSync(join(folder.path, `${DATABASE}-shm`), 'old');
      await deleteWalletDatabase();
      expect([fileExists(), fileExists('-wal'), fileExists('-shm')]).toEqual([false, false, false]);
      expect(mockPhone.secureItems.size).toBe(0);
    });

    it('succeeds when there is nothing to delete', async () => {
      await expect(deleteWalletDatabase()).resolves.toBeUndefined();
    });

    it('keeps the key while the database is open', async () => {
      open('alice');
      await expect(deleteWalletDatabase()).rejects.toThrow('currently open');
      expect(mockPhone.secureItems.size).toBe(1);
    });
  });
});
