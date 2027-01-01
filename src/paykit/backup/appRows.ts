// The rows of the app's own tables in a backup: reads them, checks them, and
// writes them back.
//
// The database can have rows already, when the user takes back a phone that
// another one took over from. So each table says which row wins.
import { CREATE_TABLE as CREATE_ATTEMPTS } from '../method/attemptJournal';
import { CREATE_TABLE as CREATE_ISSUED_ADDRESSES } from '../method/issuedAddresses';
import { CREATE_TABLE as CREATE_CONTACTS } from '../service/contactRecords';
import { CREATE_TABLE as CREATE_CREDITS } from '../service/creditRecords';
import { CREATE_TABLE as CREATE_ORDERS } from '../service/orderRecords';
import { addNotPaidColumn, CREATE_TABLE as CREATE_PAYMENTS } from '../service/paymentRecords';
import type { SqlDatabase, SqlValue } from '../store';
// Not from ../store: that loads expo-sqlite, which unit tests do not have.
import { inTransaction, outsideTransaction } from '../store/transaction';

/** One row, by column name. */
export type Row = Record<string, string | number | null>;

type Table = {
  create: string;
  /** Runs before the backup's rows are written. */
  prepare?: (database: SqlDatabase) => void;
  /** The columns in the backup, each with the check of its values. */
  columns: Record<string, (value: unknown) => boolean>;
  /** What happens to a row that the database has already. */
  onConflict?: string;
  /** Which rows of a backup are written. All of them when this is missing. */
  isRestored?: (row: Row) => boolean;
  /** Checks what one column alone does not show. */
  isValidRow?: (row: Row) => boolean;
};

const isText = (value: unknown) => typeof value === 'string';
const isTextOrNull = (value: unknown) => value === null || isText(value);
const isInteger = (value: unknown) => Number.isSafeInteger(value);
const isIntegerOrNull = (value: unknown) => value === null || isInteger(value);
const isOneOf =
  (...values: unknown[]) =>
  (value: unknown) =>
    values.includes(value);

const TABLES = {
  contacts: {
    create: CREATE_CONTACTS,
    // A restore withdraws the lists, and the restored app knows nothing of a contact that only this phone has.
    prepare: (database) => database.exec('UPDATE contacts SET linked = 0, list_message_id = NULL'),
    // Without list_message_id, so that each contact gets the list again.
    columns: { pubky: isText, name: isText, linked: isOneOf(0, 1) },
    onConflict: 'ON CONFLICT (pubky) DO UPDATE SET name = excluded.name, linked = excluded.linked',
  },
  orders: {
    create: CREATE_ORDERS,
    columns: {
      reference: isText,
      payer: isText,
      asset: isText,
      amount: isText,
      note: isText,
      state: isOneOf('saved', 'sent', 'not-sent'),
      created_at: isInteger,
    },
    onConflict: `ON CONFLICT (reference) DO UPDATE SET state = excluded.state
      WHERE state = 'saved' OR excluded.state = 'sent'`,
  },
  credits: {
    create: CREATE_CREDITS,
    columns: {
      record: isText,
      payer: isText,
      reference: isTextOrNull,
      asset: isText,
      amount: isText,
      credited_at: isInteger,
    },
    onConflict: 'ON CONFLICT DO NOTHING',
  },
  payments: {
    create: CREATE_PAYMENTS,
    prepare: addNotPaidColumn,
    columns: {
      attempt_id: isText,
      payee: isText,
      request_hash: isTextOrNull,
      asset: isText,
      amount: isText,
      state: isOneOf('on-its-way', 'unsure', 'paid', 'failed'),
      created_at: isInteger,
      called_not_paid: isOneOf(0, 1),
    },
    // The user's answer stays, whoever has it. Only "paid" is stronger.
    onConflict: `ON CONFLICT (attempt_id) DO UPDATE SET
        state = excluded.state, called_not_paid = excluded.called_not_paid
      WHERE state != 'paid' AND (called_not_paid = 0 OR excluded.state = 'paid')`,
    isValidRow: ({ state, called_not_paid }) => called_not_paid === 0 || state === 'failed' || state === 'paid',
  },
  payment_attempts: {
    create: CREATE_ATTEMPTS,
    columns: {
      attempt_id: isText,
      endpoint: isText,
      payer: isText,
      payee: isText,
      address: isText,
      amount: (value) => isText(value) && /^\d+$/.test(value as string),
      state: isOneOf('started', 'signed', 'paid', 'failed'),
      tx_id: isTextOrNull,
      raw_tx: isTextOrNull,
      proof: isTextOrNull,
      paid_at: isIntegerOrNull,
      created_at: isInteger,
    },
    // The more final state wins: paid, then failed, then signed, then started.
    onConflict: `ON CONFLICT (attempt_id) DO UPDATE SET
        state = excluded.state, tx_id = excluded.tx_id, raw_tx = excluded.raw_tx,
        proof = excluded.proof, paid_at = excluded.paid_at
      WHERE state = 'started'
        OR (state = 'signed' AND excluded.state = 'failed')
        OR (state != 'paid' AND excluded.state = 'paid')`,
    // For a started attempt the journal answers that nothing was sent. That is true only on the phone
    // that wrote it: it may have paid after the backup. Without a row, a restored phone answers
    // "pending", and Paykit keeps the payment in doubt instead of paying it twice.
    isRestored: ({ state }) => state !== 'started',
    isValidRow: hasItsEvidence,
  },
  issued_addresses: {
    create: CREATE_ISSUED_ADDRESSES,
    columns: {
      account_index: isInteger,
      script: isText,
      address: isText,
      payer: isText,
      purpose: isOneOf('request', 'list'),
      issued_at: isInteger,
    },
    onConflict: 'ON CONFLICT DO NOTHING',
  },
} satisfies Record<string, Table>;

type TableName = keyof typeof TABLES;

export type AppRows = Record<TableName, Row[]>;

const tables = Object.entries(TABLES) as [TableName, Table][];

/** All rows of an open wallet, the oldest first. Nothing else runs in between, so they fit together. */
export function readAppRows(database: SqlDatabase): AppRows {
  return outsideTransaction(database, () => {
    const rows = tables.map(([name, { columns }]) => [
      name,
      database.all<Row>(`SELECT ${Object.keys(columns).join(', ')} FROM ${name} ORDER BY rowid`),
    ]);
    return Object.fromEntries(rows) as AppRows;
  });
}

/** Writes the rows of a backup, all or none. Writing the same ones again changes nothing. */
export function writeAppRows(database: SqlDatabase, rows: AppRows): void {
  inTransaction(database, () => {
    for (const [name, { create, prepare, columns, onConflict = '', isRestored = () => true }] of tables) {
      database.exec(create);
      prepare?.(database);
      const names = Object.keys(columns);
      const insert = `INSERT INTO ${name} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')}) ${onConflict}`;
      for (const row of rows[name].filter(isRestored)) {
        database.run(insert, names.map((column): SqlValue => row[column]!));
      }
    }
  });
}

/** Whether every table is there and every value can be used. */
export function isAppRows(value: unknown): value is AppRows {
  if (!isObject(value)) return false;
  return tables.every(([name, { columns, isValidRow = () => true }]) => {
    const rows = value[name];
    return Array.isArray(rows) && rows.every((row) => hasValidColumns(row, columns) && isValidRow(row));
  });
}

function hasValidColumns(row: unknown, columns: Table['columns']): row is Row {
  return isObject(row) && Object.entries(columns).every(([column, isValid]) => isValid(row[column]));
}

/** The journal relies on it: a signed or paid attempt has its transaction, and a paid one its proof. */
function hasItsEvidence({ state, tx_id, raw_tx, proof }: Row): boolean {
  if (state !== 'signed' && state !== 'paid') return true;
  if (tx_id === null || raw_tx === null) return false;
  return state === 'signed' || isJsonObject(proof);
}

function isJsonObject(text: unknown): boolean {
  try {
    return isObject(JSON.parse(text as string));
  } catch {
    return false;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
