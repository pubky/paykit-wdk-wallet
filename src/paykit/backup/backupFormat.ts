// What a backup holds, and its form as JSON text.
import { isAppRows, type AppRows } from './appRows';
import { BackupUnusableError, FORMAT_VERSION } from './sealedFile';

export type Backup = {
  /** Bare z-base-32. */
  publicKey: string;
  /** Paykit's app ID, 16 bytes as hex. */
  appId: string;
  /** The ID under which this phone signs for the identity, 16 bytes as hex. Undefined when it does not sign. */
  signerId?: string;
  takenAtMs: number;
  /** What `wallet.backup()` gave. Take it before the rows, so that they hold every payment that it knows. */
  paykitBackup: ArrayBuffer;
  /** The highest Bitcoin account index whose address was given out. 0 when there is none. */
  highestIssuedAddress: number;
  rows: AppRows;
};

/** The same in JSON. Paykit's backup is UTF-8 text. */
type BackupJson = Omit<Backup, 'paykitBackup'> & { version: number; paykitBackup: string };

export function writeBackup({ paykitBackup, ...rest }: Backup): string {
  const json: BackupJson = {
    version: FORMAT_VERSION,
    ...rest,
    // Fails on other bytes, because Paykit must get back exactly the same.
    paykitBackup: new TextDecoder('utf-8', { fatal: true }).decode(paykitBackup),
  };
  return JSON.stringify(json);
}

/** Checks everything. Throws a BackupUnusableError if anything is wrong, or if it is not the backup of `publicKey`. */
export function readBackup(text: string, publicKey: string): Backup {
  const json = parse(text);
  if (!isBackupJson(json) || json.publicKey !== publicKey) throw new BackupUnusableError();
  const { appId, signerId, takenAtMs, paykitBackup, highestIssuedAddress, rows } = json;
  return {
    publicKey,
    appId,
    signerId,
    takenAtMs,
    paykitBackup: new Uint8Array(new TextEncoder().encode(paykitBackup)).buffer,
    highestIssuedAddress,
    rows,
  };
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Not the error itself: it can quote the text.
    throw new BackupUnusableError();
  }
}

function isBackupJson(value: unknown): value is BackupJson {
  if (typeof value !== 'object' || value === null) return false;
  const json = value as Record<keyof BackupJson, unknown>;
  return (
    json.version === FORMAT_VERSION &&
    typeof json.publicKey === 'string' &&
    isId(json.appId) &&
    (json.signerId === undefined || isId(json.signerId)) &&
    Number.isSafeInteger(json.takenAtMs) &&
    typeof json.paykitBackup === 'string' &&
    Number.isSafeInteger(json.highestIssuedAddress) &&
    (json.highestIssuedAddress as number) >= 0 &&
    isAppRows(json.rows)
  );
}

function isId(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}
