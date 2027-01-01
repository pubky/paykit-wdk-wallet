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

export class PaymentRecords {
  constructor(private readonly database: SqlDatabase) {
    outsideTransaction(database, () => database.exec(CREATE_TABLE));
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

  /** Adds the payment, or updates the state of a known one. A payment that is paid stays paid. */
  save({ attemptId, payee, requestHash, asset, amount, state }: Omit<PaymentRecord, 'createdAtMs'>): void {
    outsideTransaction(this.database, () =>
      this.database.run(
        `INSERT INTO payments (attempt_id, payee, request_hash, asset, amount, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (attempt_id) DO UPDATE SET state = excluded.state WHERE state != 'paid'`,
        [attemptId, payee, requestHash, asset, amount, state, Date.now()],
      ),
    );
  }
}
