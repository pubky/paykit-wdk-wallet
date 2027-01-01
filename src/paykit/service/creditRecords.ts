// The payments that this wallet received and confirmed.
//
// An order is paid when a credit names its reference. Nothing else says so.
import type { SqlDatabase } from '../store';
// Not from ../store: that loads expo-sqlite, which unit tests do not have.
import { outsideTransaction } from '../store/transaction';

export type Credit = {
  /** Paykit's record of the payment, as hex. */
  record: string;
  receiptId: string;
  /** Bare z-base-32. */
  payer: string;
  /** The order's reference. Null for a payment without a request. */
  reference: string | null;
  /** Asset and amount as Paykit writes them. */
  asset: string;
  amount: string;
  creditedAtMs: number;
};

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS credits (
  record TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL,
  payer TEXT NOT NULL,
  reference TEXT,
  asset TEXT NOT NULL,
  amount TEXT NOT NULL,
  credited_at INTEGER NOT NULL
)`;

export class CreditRecords {
  constructor(private readonly database: SqlDatabase) {
    outsideTransaction(database, () => database.exec(CREATE_TABLE));
  }

  /** The newest first. */
  all(): Credit[] {
    return outsideTransaction(this.database, () =>
      this.database.all<Credit>(
        `SELECT record, receipt_id AS receiptId, payer, reference, asset, amount, credited_at AS creditedAtMs
         FROM credits ORDER BY rowid DESC`,
      ),
    );
  }

  /** A record that is already credited stays as it is. */
  add({ record, receiptId, payer, reference, asset, amount }: Omit<Credit, 'creditedAtMs'>): void {
    outsideTransaction(this.database, () =>
      // Not INSERT OR IGNORE: that also hides a row that breaks another rule of the table.
      this.database.run(
        `INSERT INTO credits (record, receipt_id, payer, reference, asset, amount, credited_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (record) DO NOTHING`,
        [record, receiptId, payer, reference, asset, amount, Date.now()],
      ),
    );
  }
}
