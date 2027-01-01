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
import { saveJoined, startRecord, type EnrolmentSetup } from './enrol';
import { codeOf, logPaykitError, PaykitError, withPaykitErrors } from './paykitErrors';

export type RestoreSetup = Pick<EnrolmentSetup, 'records' | 'randomBytes' | 'loadSigner' | 'saveSignerId'> & {
  host: Pick<WalletHostInterface, 'restore'>;
  homeserver: Pick<WalletHomeserver, 'get'>;
  database: SqlDatabase;
  addresses: Pick<IssuedAddresses, 'skipAfterRestore'>;
  /** Runs once a backup is found and opened, before anything else. */
  onRestoring: () => void;
};

/**
 * Restores the identity's app, and returns its open wallet. Undefined when
 * `enrol` has to go on: with the app on record, with the new one that the user
 * asked for, or because there is no backup for sure.
 */
export function restoreApp(setup: RestoreSetup, identity: PubkyIdentity): Promise<NativeWalletInterface | undefined> {
  return withPaykitErrors(async () => {
    const { publicKey } = identity;
    const record = setup.records.load(publicKey);
    if (record?.startedOver || record?.step === 'accepted' || record?.step === 'joined') return undefined;
    // Also with an unfinished enrolment: another phone can have enrolled and made a backup since.
    const backup = await fetchBackup(setup.homeserver, identity);
    return backup && restore(setup, publicKey, backup);
  });
}

/**
 * As `restoreApp`, for when the app on record was removed from the identity or
 * can never finish its enrolment. Without the backup of another app, this puts a
 * new enrolment on record for `enrol`. Call it only when the user asks for it.
 */
export function replaceApp(setup: RestoreSetup, identity: PubkyIdentity): Promise<NativeWalletInterface | undefined> {
  return withPaykitErrors(async () => {
    const { publicKey } = identity;
    const record = setup.records.load(publicKey);
    const backup = await fetchBackup(setup.homeserver, identity);
    const isOfRemovedApp = record?.step === 'joined' && backup?.appId === record.appId;
    if (backup && !isOfRemovedApp) return restore(setup, publicKey, backup);
    // A removed app never comes back, so the new one may replace its backup.
    startRecord(setup, publicKey, isOfRemovedApp || undefined);
    return undefined;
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
    const backup = await fetchBackup(setup.homeserver, identity);
    // Another app's backup would leave this one behind, with what only it knows.
    if (record?.step !== 'joined' || backup?.appId !== record.appId) throw new PaykitError('backup-unusable');
    // The next launch loads this app, also after a crash during the restore. It must know then that payments can be missing.
    setup.records.save({ ...record, restoredAtMs: Date.now() });
    return restore(setup, publicKey, backup);
  });
}

/** Undefined when there is no backup for sure. Throws the PaykitError `backup-unusable` for one that does not open. */
export async function fetchBackup(
  homeserver: Pick<WalletHomeserver, 'get'>,
  { publicKey, secret }: PubkyIdentity,
): Promise<Backup | undefined> {
  const file = await readBackupFile(homeserver, publicKey);
  return file && readBackup(openBackup(secret, publicKey, file));
}

async function restore(
  { host, records, loadSigner, saveSignerId, database, addresses, onRestoring }: RestoreSetup,
  publicKey: string,
  { appId, signer, paykitBackup, highestIssuedAddress, rows }: Backup,
): Promise<NativeWalletInterface> {
  onRestoring();
  // Before Paykit, because it can ask the payment method about them at once.
  writeAppRows(database, rows);
  await addresses.skipAfterRestore(highestIssuedAddress);
  // The newer one signs. iOS can keep an old one after a reinstall, and this phone can have taken over since the backup.
  const local = await loadSigner(publicKey);
  if (signer && (!local || signer.sinceMs > local.sinceMs)) await saveSignerId(publicKey, signer.id, signer.sinceMs);
  let wallet: NativeWalletInterface;
  try {
    wallet = await host.restore(toBuffer(appId), paykitBackup);
  } catch (error) {
    // The code is the name of the input that Paykit could not read.
    if (codeOf(error) !== 'backup') throw error;
    logPaykitError(error);
    throw new PaykitError('backup-unusable');
  }
  return saveJoined(records, publicKey, wallet, { restoredAtMs: Date.now() });
}
