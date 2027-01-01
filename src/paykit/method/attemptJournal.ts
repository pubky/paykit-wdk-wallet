// Remembers every payment that Paykit asked for, so that none is made twice.
//
//   started ──▶ signed ──▶ paid
//      └──────────┴──────▶ failed
//
// A state never goes back. `signed` means that the raw transaction is on disk:
// only then may it be sent, and a repeat sends the same bytes.
//
// The journal lives in Paykit's own encrypted database, because Paykit's state
// and these payments must be lost or kept together.
import type { SqlDatabase, SqlValue } from '../store';
// Not from ../store: that loads expo-sqlite, which unit tests do not have.
import { outsideTransaction } from '../store/transaction';
import type { Payment, SignedTransaction } from './rail';

export type Attempt = { payment: Payment; startedAtMs: number } & (
  | { state: 'started' }
  | { state: 'signed'; signed: SignedTransaction }
  | { state: 'paid'; proof: Record<string, string>; paidAtMs: number | undefined }
  | { state: 'failed' }
);

export type SignedAttempt = Extract<Attempt, { state: 'signed' }>;

type Row = {
  attempt_id: string;
  endpoint: string;
  payer: string;
  payee: string;
  address: string;
  amount: string;
  state: Attempt['state'];
  tx_id: string | null;
  raw_tx: string | null;
  proof: string | null;
  paid_at: number | null;
  created_at: number;
};

// `amount` is text: a bigint can be larger than SQLite's integers.
export const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS payment_attempts (
  attempt_id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  payer TEXT NOT NULL,
  payee TEXT NOT NULL,
  address TEXT NOT NULL,
  amount TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('started', 'signed', 'paid', 'failed')),
  tx_id TEXT,
  raw_tx TEXT,
  proof TEXT,
  paid_at INTEGER,
  created_at INTEGER NOT NULL
)`;

/** What the user said about a payment without a clear end. */
export type SettledAs = (attemptId: string) => 'paid' | 'not-paid' | undefined;

/** Enough to hold the highest nonce, because nonces go up from one payment to the next. */
const LAST_SENT = 20;

export class AttemptJournal {
  private readonly listeners = new Set<() => void>();

  /**
   * `settledAs` says how the user called an attempt that the network says nothing
   * about. Its row stays as it is, because the transaction can still run. If it
   * does, `paid` counts.
   */
  constructor(
    private readonly database: SqlDatabase,
    readonly settledAs: SettledAs = () => undefined,
  ) {
    outsideTransaction(database, () => database.exec(CREATE_TABLE));
  }

  find(attemptId: string): Attempt | undefined {
    return this.read('WHERE attempt_id = ?', [attemptId])[0];
  }

  stateOf(attemptId: string): Attempt['state'] | undefined {
    return this.find(attemptId)?.state;
  }

  startedAtMs(attemptId: string): number | undefined {
    return this.find(attemptId)?.startedAtMs;
  }

  /**
   * Calls `listener` after each write, until the returned function is called.
   * It runs inside a Paykit callback, so it must never wait for the wallet.
   */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** The endpoint's transactions that may have been sent and are not settled. */
  signed(endpoint: string): SignedAttempt[] {
    return this.read(`WHERE state = 'signed' AND endpoint = ? ORDER BY created_at`, [endpoint]) as SignedAttempt[];
  }

  /** The endpoint's last transactions that are paid, or signed for a payment that started after `signedSinceMs`. */
  lastSent(endpoint: string, signedSinceMs: number): SignedTransaction[] {
    return outsideTransaction(this.database, () =>
      this.database.all<{ id: string; raw: string }>(
        `SELECT tx_id AS id, raw_tx AS raw FROM payment_attempts
         WHERE endpoint = ? AND (state = 'paid' OR (state = 'signed' AND created_at > ?))
         ORDER BY rowid DESC LIMIT ${LAST_SENT}`,
        [endpoint, signedSinceMs],
      ),
    );
  }

  /** Whether a payment to this address was made or may still be, as far as the user knows. */
  hasPaidTo(endpoint: string, address: string): boolean {
    return this.read(`WHERE state != 'failed' AND endpoint = ? AND address = ?`, [endpoint, address]).some(
      ({ state, payment }) => state === 'paid' || this.settledAs(payment.attemptId) !== 'not-paid',
    );
  }

  /** Throws if the attempt is already known. */
  start({ attemptId, endpoint, payer, payee, address, amount }: Payment): void {
    this.write(
      `INSERT INTO payment_attempts (attempt_id, endpoint, payer, payee, address, amount, state, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'started', ?)`,
      [attemptId, endpoint, payer, payee, address, amount.toString(), Date.now()],
    );
  }

  /** The transaction is on disk when this returns. If it throws, do not send it. */
  saveSigned(attemptId: string, { id, raw }: SignedTransaction): void {
    this.write(`UPDATE payment_attempts SET state = 'signed', tx_id = ?, raw_tx = ? WHERE attempt_id = ? AND state = 'started'`, [
      id,
      raw,
      attemptId,
    ]);
    const saved = this.find(attemptId);
    if (saved?.state !== 'signed' || saved.signed.raw !== raw) throw new Error('The attempt was not waiting for a transaction');
  }

  /** An attempt that is already paid or failed stays as it is. */
  markPaid(attemptId: string, proof: Record<string, string>, paidAtMs: number | undefined): void {
    this.write(
      `UPDATE payment_attempts SET state = 'paid', proof = ?, paid_at = ? WHERE attempt_id = ? AND state = 'signed'`,
      [JSON.stringify(proof), paidAtMs ?? null, attemptId],
    );
  }

  /** Only when no money moved and none will. An attempt that is already paid stays paid. */
  markFailed(attemptId: string): void {
    this.write(`UPDATE payment_attempts SET state = 'failed' WHERE attempt_id = ? AND state IN ('started', 'signed')`, [
      attemptId,
    ]);
  }

  private read(where: string, params: SqlValue[] = []): Attempt[] {
    return outsideTransaction(this.database, () =>
      this.database.all<Row>(`SELECT * FROM payment_attempts ${where}`, params).map(attemptFrom),
    );
  }

  private write(sql: string, params: SqlValue[]): void {
    outsideTransaction(this.database, () => this.database.run(sql, params));
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // The write is done. An error here would make the payment look unsaved.
      }
    }
  }
}

function attemptFrom(row: Row): Attempt {
  const payment: Payment = {
    attemptId: row.attempt_id,
    endpoint: row.endpoint,
    payer: row.payer,
    payee: row.payee,
    address: row.address,
    amount: BigInt(row.amount),
  };
  const startedAtMs = row.created_at;
  switch (row.state) {
    case 'signed':
      return { payment, startedAtMs, state: 'signed', signed: { id: row.tx_id!, raw: row.raw_tx! } };
    case 'paid':
      return { payment, startedAtMs, state: 'paid', proof: JSON.parse(row.proof!), paidAtMs: row.paid_at ?? undefined };
    default:
      return { payment, startedAtMs, state: row.state };
  }
}
