// Brings the wallet back from its backup: on a new phone, after a sign-out, or
// on a phone that another one took over from.
//
// The app goes on record last. After a crash in between, the next launch does
// all of it again, and repeating it is safe.
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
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
import type { ReplaceableBackup } from './enrolmentRecord';
import { codeOf, failureFrom, logPaykitError, PaykitError, UnusableBackupError, withPaykitErrors } from './paykitErrors';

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
 * `enrol` has to go on: with the app on record, or because there is for sure no
 * backup, or only the one that the new app may replace.
 */
export function restoreApp(setup: RestoreSetup, identity: PubkyIdentity): Promise<NativeWalletInterface | undefined> {
  return withPaykitErrors(async () => {
    const { publicKey } = identity;
    const record = setup.records.load(publicKey);
    if (record?.step === 'accepted' || record?.step === 'joined') return undefined;
    // Also with an unfinished enrolment: another phone can have enrolled and made a backup since.
    const backup = await fetchBackup(setup.homeserver, identity, record?.mayReplace);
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
    // A removed app never comes back, so the new one may replace its backup.
    const mayReplace = record?.step === 'joined' ? { appId: record.appId } : record?.mayReplace;
    const backup = await fetchBackup(setup.homeserver, identity, mayReplace);
    if (backup) return restore(setup, publicKey, backup);
    startRecord(setup, publicKey, mayReplace);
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

type FoundBackup = Backup & { fileHash: string };

/**
 * Undefined when there is no backup for sure, or only the one that the app may
 * replace. Throws an UnusableBackupError for any other one that does not open.
 */
export async function fetchBackup(
  homeserver: Pick<WalletHomeserver, 'get'>,
  { publicKey, secret }: PubkyIdentity,
  mayReplace?: ReplaceableBackup,
): Promise<FoundBackup | undefined> {
  const file = await readBackupFile(homeserver, publicKey);
  if (!file) return undefined;
  const fileHash = bytesToHex(sha256(file));
  if (fileHash === mayReplace?.fileHash) return undefined;
  let backup: Backup;
  try {
    backup = readBackup(openBackup(secret, publicKey, file));
  } catch {
    throw new UnusableBackupError(fileHash);
  }
  return backup.appId === mayReplace?.appId ? undefined : { ...backup, fileHash };
}

async function restore(
  { host, records, loadSigner, saveSignerId, database, addresses, onRestoring }: RestoreSetup,
  publicKey: string,
  { appId, signer, paykitBackup, highestIssuedAddress, rows, fileHash }: FoundBackup,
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
    // The code `backup` is the name of the input that Paykit could not read.
    if (codeOf(error) !== 'backup' && failureFrom(error) !== 'backup-unusable') throw error;
    logPaykitError(error);
    throw new UnusableBackupError(fileHash);
  }
  return saveJoined(records, publicKey, wallet, { restoredAtMs: Date.now() });
}
