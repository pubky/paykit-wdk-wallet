// Encrypts the backup with a key that only the recovery phrase gives.
//
// The file is the format version (1 byte), a random nonce (24 bytes) and the
// XChaCha20-Poly1305 ciphertext. The backup holds the app's signing key, so never
// put the text, the key or an error from a call that was given them in a log.
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import { getRandomValues } from 'expo-crypto';

export const FORMAT_VERSION = 1;

/** Keeps this key apart from every other key that comes from the same secret. Never change it. */
const KEY_INFO = 'paykit-wdk-wallet/v1/backup';
const NONCE_START = 1;
const NONCE_END = NONCE_START + 24;

/** The backup does not open or cannot be read, and trying again does not help. */
export class BackupUnusableError extends Error {
  constructor() {
    super('The backup cannot be used');
  }
}

/** Clear the key when you are done with it. */
export function backupKeyFrom(identitySecret: Uint8Array): Uint8Array {
  return hkdf(sha256, identitySecret, undefined, KEY_INFO, 32);
}

export function sealBackup(key: Uint8Array, publicKey: string, text: string): Uint8Array {
  // Not getRandomBytes: in a dev build it can fall back to Math.random.
  const nonce = getRandomValues(new Uint8Array(NONCE_END - NONCE_START));
  const sealed = xchacha20poly1305(key, nonce, associatedData(publicKey)).encrypt(utf8ToBytes(text));
  return concatBytes(Uint8Array.of(FORMAT_VERSION), nonce, sealed);
}

/** Throws a BackupUnusableError for another key, public key or version, and for a changed file. */
export function openBackup(key: Uint8Array, publicKey: string, file: Uint8Array): string {
  if (file[0] !== FORMAT_VERSION) throw new BackupUnusableError();
  try {
    const nonce = file.subarray(NONCE_START, NONCE_END);
    const bytes = xchacha20poly1305(key, nonce, associatedData(publicKey)).decrypt(file.subarray(NONCE_END));
    return new TextDecoder().decode(bytes);
  } catch {
    throw new BackupUnusableError();
  }
}

/** Not secret, but the file opens only with the same values. */
function associatedData(publicKey: string): Uint8Array {
  return concatBytes(Uint8Array.of(FORMAT_VERSION), utf8ToBytes(publicKey));
}
