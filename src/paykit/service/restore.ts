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
import { openBackup } from '../backup/sealedFile';
import type { IssuedAddresses } from '../method/issuedAddresses';
import type { SqlDatabase } from '../store';
import { toBuffer } from './bytes';
import { saveJoined, type EnrolmentSetup } from './enrol';
import { codeOf, logPaykitError, PaykitError, withPaykitErrors } from './paykitErrors';

export type RestoreSetup = Pick<EnrolmentSetup, 'records' | 'saveSignerId'> & {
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
    return backup && restore(setup, publicKey, backup);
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
    return restore(setup, publicKey, backup);
  });
}

async function fetchBackup({ homeserver }: RestoreSetup, { publicKey, secret }: PubkyIdentity): Promise<Backup | undefined> {
  const file = await readBackupFile(homeserver, publicKey);
  return file && readBackup(openBackup(secret, publicKey, file));
}

async function restore(
  { host, records, saveSignerId, database, addresses, onRestoring }: RestoreSetup,
  publicKey: string,
  { appId, signerId, paykitBackup, highestIssuedAddress, rows }: Backup,
): Promise<NativeWalletInterface> {
  onRestoring();
  // Before Paykit, because it can ask the payment method about them at once.
  writeAppRows(database, rows);
  await addresses.skipAfterRestore(highestIssuedAddress);
  // Also over the one on this phone: iOS can keep an old one after a reinstall.
  if (signerId) await saveSignerId(publicKey, signerId);
  let wallet: NativeWalletInterface;
  try {
    wallet = await host.restore(toBuffer(appId), paykitBackup);
  } catch (error) {
    // The code is the name of the input that Paykit could not read.
    if (codeOf(error) !== 'backup') throw error;
    logPaykitError(error);
    throw new PaykitError('backup-unusable');
  }
  return saveJoined(records, publicKey, wallet);
}
