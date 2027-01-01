// The Payment Requests that this wallet sent, one order for each.
//
// An order is saved before its request is sent. After a crash, its reference
// then shows whether Paykit has the request.
import type { SqlDatabase, SqlValue } from '../store';
// Not from ../store: that loads expo-sqlite, which unit tests do not have.
import { outsideTransaction } from '../store/transaction';

export type NewOrder = {
  /** The request's Payment Reference. Each order has its own. */
  reference: string;
  /** Bare z-base-32. */
  payer: string;
  /** Asset and amount as Paykit writes them. */
  asset: string;
  amount: string;
  /** Empty when there is none. */
  note: string;
};

export type Order = NewOrder & {
  /** `saved` means that it is not known yet whether the request was sent. */
  state: 'saved' | 'sent' | 'not-sent';
  createdAtMs: number;
};

export const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS orders (
  reference TEXT PRIMARY KEY,
  payer TEXT NOT NULL,
  asset TEXT NOT NULL,
  amount TEXT NOT NULL,
  note TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('saved', 'sent', 'not-sent')),
  created_at INTEGER NOT NULL
)`;

export class OrderRecords {
  constructor(private readonly database: SqlDatabase) {
    outsideTransaction(database, () => database.exec(CREATE_TABLE));
  }

  /** The newest first. */
  all(): Order[] {
    return outsideTransaction(this.database, () =>
      this.database.all<Order>(
        `SELECT reference, payer, asset, amount, note, state, created_at AS createdAtMs
         FROM orders ORDER BY rowid DESC`,
      ),
    );
  }

  /** It is on disk when this returns. Throws if the reference was used before. */
  save({ reference, payer, asset, amount, note }: NewOrder): void {
    this.write(
      `INSERT INTO orders (reference, payer, asset, amount, note, state, created_at)
       VALUES (?, ?, ?, ?, ?, 'saved', ?)`,
      [reference, payer, asset, amount, note, Date.now()],
    );
  }

  markSent(reference: string): void {
    this.write(`UPDATE orders SET state = 'sent' WHERE reference = ?`, [reference]);
  }

  /** Only when the request can never go out. An order that was sent stays sent. */
  markNotSent(reference: string): void {
    this.write(`UPDATE orders SET state = 'not-sent' WHERE reference = ? AND state = 'saved'`, [reference]);
  }

  private write(sql: string, params: SqlValue[]): void {
    outsideTransaction(this.database, () => this.database.run(sql, params));
  }
}
