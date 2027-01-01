// What a backup holds, and its form as JSON text.
import { PaykitError } from '../service/paykitErrors';
import type { SavedSigner } from '../service/signerIdStorage';
import { copyToBuffer } from '../store/copyToBuffer';
import { isAppRows, type AppRows } from './appRows';

export type Backup = {
  /** Paykit's app ID, 16 bytes as hex. */
  appId: string;
  /** Under which ID this phone signs for the identity. Undefined when it does not sign. */
  signer?: SavedSigner;
  /** What `wallet.backup()` gave. Take it before the rows, so that they hold every payment that it knows. */
  paykitBackup: ArrayBuffer;
  /** The highest Bitcoin account index whose address was given out. 0 when there is none. */
  highestIssuedAddress: number;
  rows: AppRows;
};

/** The same in JSON. Paykit's backup is UTF-8 text. */
type BackupJson = Omit<Backup, 'paykitBackup'> & { paykitBackup: string };

export function writeBackup({ paykitBackup, ...rest }: Backup): string {
  const json: BackupJson = {
    ...rest,
    // Fails on other bytes, because Paykit must get back exactly the same.
    paykitBackup: new TextDecoder('utf-8', { fatal: true }).decode(paykitBackup),
  };
  return JSON.stringify(json);
}

/** Checks everything. Throws the PaykitError `backup-unusable` if anything is wrong. */
export function readBackup(text: string): Backup {
  const json = parse(text);
  if (!isBackupJson(json)) throw new PaykitError('backup-unusable');
  const { appId, signer, paykitBackup, highestIssuedAddress, rows } = json;
  return {
    appId,
    signer,
    paykitBackup: copyToBuffer(new TextEncoder().encode(paykitBackup)),
    highestIssuedAddress,
    rows,
  };
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Not the error itself: it can quote the text.
    throw new PaykitError('backup-unusable');
  }
}

function isBackupJson(value: unknown): value is BackupJson {
  if (typeof value !== 'object' || value === null) return false;
  const json = value as Record<keyof BackupJson, unknown>;
  return (
    isId(json.appId) &&
    (json.signer === undefined || isSigner(json.signer)) &&
    typeof json.paykitBackup === 'string' &&
    isCount(json.highestIssuedAddress) &&
    isAppRows(json.rows)
  );
}

function isSigner(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const { id, sinceMs } = value as Record<keyof SavedSigner, unknown>;
  return isId(id) && isCount(sinceMs);
}

function isCount(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isId(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}
