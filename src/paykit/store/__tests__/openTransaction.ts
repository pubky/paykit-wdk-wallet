// Brings a database into the state that a failed COMMIT and a failed ROLLBACK leave.
import { SqliteWalletStore } from '../sqliteWalletStore';
import type { NodeDatabase } from './nodeDatabase';
import { bytes, put } from './walletStoreContract';

/** The transaction stays open, and cannot be ended before `rollbackWorks` is called. */
export function leaveTransactionOpen(database: NodeDatabase): { rollbackWorks: () => void } {
  const store = new SqliteWalletStore(database);
  store.acquire('wallet', bytes(1));
  database.beforeStatement = (sql) => {
    if (sql === 'COMMIT' || sql === 'ROLLBACK') throw new Error('disk I/O error');
  };
  expect(() => store.commitIf('wallet', bytes(1), [put([1])])).toThrow();
  return { rollbackWorks: () => void (database.beforeStatement = () => {}) };
}
