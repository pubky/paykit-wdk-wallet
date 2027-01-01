// A SqlDatabase on node:sqlite, with a hook to make a statement fail.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { SqlDatabase, SqlValue } from '../sqlDatabase';

export type NodeDatabase = SqlDatabase & {
  /** Runs before each statement. Throw from it to make the statement fail. */
  beforeStatement: (sql: string) => void;
};

/** An empty BLOB becomes NULL, as it can in expo-sqlite on iOS. */
const bindable = (params: SqlValue[]) =>
  params.map((value) => (value instanceof Uint8Array && value.length === 0 ? null : value));

export function openNodeDatabase(path: string): NodeDatabase {
  const connection = new DatabaseSync(path);
  const database: NodeDatabase = {
    beforeStatement: () => {},
    exec: (sql) => {
      database.beforeStatement(sql);
      connection.exec(sql);
    },
    run: (sql, params = []) => {
      database.beforeStatement(sql);
      connection.prepare(sql).run(...bindable(params));
    },
    get: <Row>(sql: string, params: SqlValue[] = []) => {
      database.beforeStatement(sql);
      return connection.prepare(sql).get(...bindable(params)) as Row | undefined;
    },
    all: <Row>(sql: string, params: SqlValue[] = []) => {
      database.beforeStatement(sql);
      return connection.prepare(sql).all(...bindable(params)) as Row[];
    },
    close: () => connection.close(),
  };
  return database;
}

/** A new folder for one test's files. */
export function makeTemporaryFolder(): { path: string; remove: () => void } {
  const path = mkdtempSync(join(tmpdir(), 'paykit-store-'));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}
