// The user's contacts, in Paykit's encrypted database.
import type { SqlDatabase, SqlValue } from '../store';
// Not from ../store: that loads expo-sqlite, which unit tests do not have.
import { outsideTransaction } from '../store/transaction';

export type ContactRecord = {
  /** Bare z-base-32. */
  pubky: string;
  name: string;
  /** The message that carries the contact's current Private Payment List. */
  listMessageId: string | null;
  /** Whether the contact's wallet has ever accepted a message of ours. */
  linked: boolean;
  addedAtMs: number;
};

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS contacts (
  pubky TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  list_message_id TEXT,
  linked INTEGER NOT NULL DEFAULT 0 CHECK (linked IN (0, 1)),
  added_at INTEGER NOT NULL
)`;

export class ContactRecords {
  constructor(private readonly database: SqlDatabase) {
    outsideTransaction(database, () => database.exec(CREATE_TABLE));
  }

  /** By name. */
  all(): ContactRecord[] {
    return outsideTransaction(this.database, () =>
      this.database
        .all<Omit<ContactRecord, 'linked'> & { linked: number }>(
          `SELECT pubky, name, list_message_id AS listMessageId, linked, added_at AS addedAtMs
           FROM contacts ORDER BY name COLLATE NOCASE, pubky`,
        )
        .map((row) => ({ ...row, linked: row.linked === 1 })),
    );
  }

  /** Throws if the contact is already known. */
  add(pubky: string, name: string): void {
    this.write('INSERT INTO contacts (pubky, name, added_at) VALUES (?, ?, ?)', [pubky, name, Date.now()]);
  }

  rename(pubky: string, name: string): void {
    this.write('UPDATE contacts SET name = ? WHERE pubky = ?', [name, pubky]);
  }

  saveListMessage(pubky: string, messageId: string): void {
    this.write('UPDATE contacts SET list_message_id = ? WHERE pubky = ?', [messageId, pubky]);
  }

  markLinked(pubky: string): void {
    this.write('UPDATE contacts SET linked = 1 WHERE pubky = ?', [pubky]);
  }

  remove(pubky: string): void {
    this.write('DELETE FROM contacts WHERE pubky = ?', [pubky]);
  }

  private write(sql: string, params: SqlValue[]): void {
    outsideTransaction(this.database, () => this.database.run(sql, params));
  }
}
