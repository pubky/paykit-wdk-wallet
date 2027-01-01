// The payments that this wallet made through Paykit.
//
// Paykit's own list may drop a payment once it is finished. This one keeps it.
import type { SqlDatabase } from '../store';
// Not from ../store: that loads expo-sqlite, which unit tests do not have.
import { outsideTransaction } from '../store/transaction';

export type PaymentRecord = {
  /** As hex, like `requestHash`. */
  attemptId: string;
  /** Bare z-base-32. */
  payee: string;
  /** Null for a payment without a request. */
  requestHash: string | null;
  /** Asset and amount as Paykit writes them. */
  asset: string;
  amount: string;
  /** `unsure` means that nobody can say yet whether money moved. */
  state: 'on-its-way' | 'unsure' | 'paid' | 'failed';
  createdAtMs: number;
};

export const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS payments (
  attempt_id TEXT PRIMARY KEY,
  payee TEXT NOT NULL,
  request_hash TEXT,
  asset TEXT NOT NULL,
  amount TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('on-its-way', 'unsure', 'paid', 'failed')),
  created_at INTEGER NOT NULL
)`;

/** Call it after CREATE_TABLE: a table that an earlier version made has no such column. */
export function addNotPaidColumn(database: SqlDatabase): void {
  const columns = database.all<{ name: string }>('PRAGMA table_info(payments)');
  if (columns.some(({ name }) => name === 'called_not_paid')) return;
  database.exec('ALTER TABLE payments ADD COLUMN called_not_paid INTEGER NOT NULL DEFAULT 0');
}

export class PaymentRecords {
  constructor(private readonly database: SqlDatabase) {
    outsideTransaction(database, () => {
      database.exec(CREATE_TABLE);
      addNotPaidColumn(database);
    });
  }

  /** The newest first. */
  all(): PaymentRecord[] {
    return outsideTransaction(this.database, () =>
      this.database.all<PaymentRecord>(
        `SELECT attempt_id AS attemptId, payee, request_hash AS requestHash, asset, amount, state, created_at AS createdAtMs
         FROM payments ORDER BY rowid DESC`,
      ),
    );
  }

  /**
   * Adds the payment, or updates the state of a known one. A payment that is paid
   * stays paid. One that the user called not paid stays failed, until it is paid.
   */
  save({ attemptId, payee, requestHash, asset, amount, state }: Omit<PaymentRecord, 'createdAtMs'>): void {
    outsideTransaction(this.database, () =>
      this.database.run(
        `INSERT INTO payments (attempt_id, payee, request_hash, asset, amount, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (attempt_id) DO UPDATE SET state = excluded.state
           WHERE state != 'paid' AND (called_not_paid = 0 OR excluded.state = 'paid')`,
        [attemptId, payee, requestHash, asset, amount, state, Date.now()],
      ),
    );
  }

  /** Saves the user's answer that this payment was not made. The journal keeps its transaction, which could still run. */
  callNotPaid(attemptId: string): void {
    outsideTransaction(this.database, () =>
      this.database.run(`UPDATE payments SET state = 'failed', called_not_paid = 1 WHERE attempt_id = ? AND state != 'paid'`, [
        attemptId,
      ]),
    );
  }

  /** False again once the payment turns out to be paid. */
  isCalledNotPaid(attemptId: string): boolean {
    const row = outsideTransaction(this.database, () =>
      this.database.get(`SELECT 1 FROM payments WHERE attempt_id = ? AND called_not_paid = 1 AND state != 'paid'`, [attemptId]),
    );
    return row !== undefined;
  }
}
