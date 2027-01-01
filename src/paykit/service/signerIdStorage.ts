// Keeps the ID under which this phone signs for the identity. It is no secret.
//
// It is outside the database on purpose. iOS keeps Keychain items when the app
// is deleted, and after a reinstall this ID lets the app sign again without
// taking the role from another device.
import * as SecureStore from 'expo-secure-store';

const SIGNER_ID_ITEM = 'paykit-signer-id';

type SignerIdRecord = { publicKey: string; signerId: string };

/** `signerId` is 16 bytes as hex. */
export async function saveSignerId(publicKey: string, signerId: string): Promise<void> {
  const record: SignerIdRecord = { publicKey, signerId };
  await SecureStore.setItemAsync(SIGNER_ID_ITEM, JSON.stringify(record), {
    // Another phone gets it from our own backup, together with the app that it belongs to.
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
}

/** The signer ID of `publicKey`. Undefined when there is none, or only another identity's. */
export async function loadSignerId(publicKey: string): Promise<string | undefined> {
  const stored = await SecureStore.getItemAsync(SIGNER_ID_ITEM);
  if (stored === null) return undefined;
  const record = JSON.parse(stored) as SignerIdRecord;
  return record.publicKey === publicKey ? record.signerId : undefined;
}

export async function deleteSignerId(): Promise<void> {
  await SecureStore.deleteItemAsync(SIGNER_ID_ITEM);
}
