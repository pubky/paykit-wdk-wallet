// The one backup file on the user's homeserver. Each new backup replaces it.
import type { WalletHomeserver } from '@synonymdev/react-native-paykit';

import { DEFAULT_MAX_READ_BYTES } from '../homeserver/walletHomeserver';
import { pubkyToIdentity } from '../homeserver/z32';
import { copyToBuffer } from '../store/copyToBuffer';

const PATH = '/priv/paykit-wdk-wallet/v1/backup';

const READ_LIMIT_MS = 10_000n;

/**
 * Undefined only when there is no backup for sure. Every other failure throws a
 * HomeserverError. Never enrol a new app after one: its first backup would
 * replace the one that could not be read.
 */
export async function readBackupFile(
  homeserver: Pick<WalletHomeserver, 'get'>,
  publicKey: string,
): Promise<Uint8Array | undefined> {
  const file = await homeserver.get(pubkyToIdentity(publicKey), PATH, READ_LIMIT_MS);
  return file && new Uint8Array(file);
}

/** When this throws, the file may still have been replaced. */
export async function replaceBackupFile(
  homeserver: Pick<WalletHomeserver, 'put'>,
  publicKey: string,
  file: Uint8Array,
): Promise<void> {
  // The homeserver would take it, but a restore could never read it.
  if (file.length > DEFAULT_MAX_READ_BYTES) throw new Error('The backup is too large');
  await homeserver.put(pubkyToIdentity(publicKey), PATH, copyToBuffer(file));
}
