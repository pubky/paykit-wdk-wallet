// The few synchronous calls the store needs from a SQLite library. The app
// uses expo-sqlite (openWalletDatabase.ts) and the tests use node:sqlite.

export type SqlValue = string | number | Uint8Array | null;

export interface SqlDatabase {
  exec(sql: string): void;
  run(sql: string, params?: SqlValue[]): void;
  get<Row>(sql: string, params?: SqlValue[]): Row | undefined;
  all<Row>(sql: string, params?: SqlValue[]): Row[];
  close(): void;
}
