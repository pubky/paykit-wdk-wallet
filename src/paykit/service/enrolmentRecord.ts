// Remembers how far enrolment got, so that it can go on after a restart.
//
// The record lives in Paykit's own encrypted database. Both are then lost or
// kept together: a record without Paykit's state could never be finished.
import type { WalletScopes } from '@synonymdev/react-native-paykit';

import type { SqlDatabase } from '../store';
// Not from ../store: that loads expo-sqlite, which unit tests do not have.
import { outsideTransaction } from '../store/transaction';

/** What enrolment signs. Every retry must use the same values. All bytes are hex. */
export type AuthValues = {
  clientId: string;
  clientKey: string;
  capabilities: string;
  /** Secret: never log it. */
  authSecret: string;
  scopes: WalletScopes;
};

/**
 * The one backup that a new app may replace: that of the app that the user removed,
 * or the file that the user gave up, by the SHA-256 of its bytes. Both as hex.
 */
export type ReplaceableBackup = { appId: string; fileHash?: undefined } | { fileHash: string; appId?: undefined };

/** `publicKey` is the identity that enrols. `reference` names the enrolment in Paykit. */
export type EnrolmentRecord = (
  | { step: 'started'; publicKey: string; reference: string }
  | { step: 'prepared'; publicKey: string; reference: string; auth: AuthValues }
  | { step: 'accepted'; publicKey: string; reference: string }
  | { step: 'joined'; publicKey: string; appId: string }
) & {
  /** Missing when there is none, and once this app has made its first backup. */
  mayReplace?: ReplaceableBackup;
  /** When this phone last restored the app from its backup. Missing when it never did. The payment journal can lack payments of this app from then on. */
  restoredAtMs?: number;
};

export type EnrolmentRecordAt<Step extends EnrolmentRecord['step']> = Extract<EnrolmentRecord, { step: Step }>;

export class EnrolmentRecords {
  constructor(private readonly database: SqlDatabase) {
    outsideTransaction(database, () =>
      database.exec('CREATE TABLE IF NOT EXISTS enrolment (id INTEGER PRIMARY KEY CHECK (id = 1), record TEXT NOT NULL)'),
    );
  }

  /** The record of `publicKey`. Undefined when there is none, or only another identity's. */
  load(publicKey: string): EnrolmentRecord | undefined {
    return outsideTransaction(this.database, () => {
      const row = this.database.get<{ record: string }>('SELECT record FROM enrolment');
      const record = row && (JSON.parse(row.record) as EnrolmentRecord);
      return record?.publicKey === publicKey ? record : undefined;
    });
  }

  /** Replaces the record. It is on disk when this returns. */
  save(record: EnrolmentRecord): void {
    outsideTransaction(this.database, () =>
      this.database.run('INSERT OR REPLACE INTO enrolment (id, record) VALUES (1, ?)', [JSON.stringify(record)]),
    );
  }
}
