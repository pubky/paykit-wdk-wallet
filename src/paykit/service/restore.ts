// Brings the wallet back from its backup: on a new phone, after a sign-out, or
// on a phone that another one took over from.
//
// The app goes on record last. After a crash in between, the next launch does
// all of it again, and repeating it is safe.
import type { NativeWalletInterface, WalletHomeserver, WalletHostInterface } from '@synonymdev/react-native-paykit';

import type { PubkyIdentity } from '../../pubky/identity';
import { writeAppRows } from '../backup/appRows';
import { readBackupFile } from '../backup/backupFile';
import { readBackup, type Backup } from '../backup/backupFormat';
import { backupKeyFrom, BackupUnusableError, openBackup } from '../backup/sealedFile';
import type { IssuedAddresses } from '../method/issuedAddresses';
import type { SqlDatabase } from '../store';
import { toBuffer } from './bytes';
import { saveJoined, type EnrolmentSetup } from './enrol';
import { PaykitError, withPaykitErrors } from './paykitErrors';

export type RestoreSetup = Pick<EnrolmentSetup, 'records' | 'loadSignerId' | 'saveSignerId'> & {
  host: Pick<WalletHostInterface, 'restore'>;
  homeserver: Pick<WalletHomeserver, 'get'>;
  database: SqlDatabase;
  addresses: Pick<IssuedAddresses, 'skipAfterRestore'>;
  /** Runs once a backup is found and opened. */
  onRestoring: () => void;
};

/**
 * Restores the identity's app, and returns its open wallet. Undefined when this
 * phone has an enrolment on record, or when there is no backup for sure. Only
 * then may a new app be enrolled: its first backup replaces the old one.
 */
export function restoreApp(setup: RestoreSetup, identity: PubkyIdentity): Promise<NativeWalletInterface | undefined> {
  return withPaykitErrors(async () => {
    const { publicKey } = identity;
    if (setup.records.load(publicKey)) return undefined;
    const backup = await fetchBackup(setup, identity);
    if (!backup) return undefined;
    return restore(setup, backup, (await setup.loadSignerId(publicKey)) ?? backup.signerId);
  });
}

/**
 * Makes this phone go on with its app after another phone took over. That one
 * pauses then. Call this only when the user asks for it, and with the wallet closed.
 */
export function takeAppBack(setup: RestoreSetup, identity: PubkyIdentity): Promise<NativeWalletInterface> {
  return withPaykitErrors(async () => {
    const { publicKey } = identity;
    const record = setup.records.load(publicKey);
    const backup = await fetchBackup(setup, identity);
    // Another app's backup would leave this one behind, with what only it knows.
    if (record?.step !== 'joined' || backup?.appId !== record.appId) throw new PaykitError('backup-unusable');
    // The ID on this phone is from before the other one signed.
    return restore(setup, backup, backup.signerId);
  });
}

async function fetchBackup({ homeserver }: RestoreSetup, { publicKey, secret }: PubkyIdentity): Promise<Backup | undefined> {
  const file = await readBackupFile(homeserver, publicKey);
  if (!file) return undefined;
  const key = backupKeyFrom(secret);
  try {
    return readBackup(openBackup(key, publicKey, file), publicKey);
  } catch (error) {
    throw error instanceof BackupUnusableError ? new PaykitError('backup-unusable') : error;
  } finally {
    key.fill(0);
  }
}

async function restore(
  { host, records, saveSignerId, database, addresses, onRestoring }: RestoreSetup,
  backup: Backup,
  signerId: string | undefined,
): Promise<NativeWalletInterface> {
  onRestoring();
  // Before Paykit, because it can ask the payment method about them at once.
  writeAppRows(database, backup.rows);
  await addresses.skipAfterRestore(backup.highestIssuedAddress);
  if (signerId) await saveSignerId(backup.publicKey, signerId);
  const wallet = await host.restore(toBuffer(backup.appId), backup.paykitBackup);
  return saveJoined(records, backup.publicKey, wallet);
}
