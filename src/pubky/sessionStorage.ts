// Keeps the Pubky session in the Keychain or Keystore. Its grant secret gives
// full access to the user's homeserver: treat it like a password.
import * as SecureStore from 'expo-secure-store';

const SESSION_ITEM = 'pubky-session';

export type PubkySession = {
  publicKey: string;
  /** Public key of the homeserver that the session is for. */
  homeserver: string;
  grantSecret: string;
};

export async function saveSession(session: PubkySession): Promise<void> {
  await SecureStore.setItemAsync(SESSION_ITEM, JSON.stringify(session), {
    // Paykit also runs while the phone is locked, and the session must not move to another one.
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
}

/** The saved session of `publicKey`. Undefined when there is none, or only another identity's. */
export async function loadSession(publicKey: string): Promise<PubkySession | undefined> {
  const stored = await SecureStore.getItemAsync(SESSION_ITEM);
  if (stored === null) return undefined;
  try {
    const session = JSON.parse(stored) as PubkySession;
    return session.publicKey === publicKey ? session : undefined;
  } catch {
    // Not rethrown: the error can quote the secret. A new sign-in replaces the record.
    return undefined;
  }
}

export async function deleteSession(): Promise<void> {
  await SecureStore.deleteItemAsync(SESSION_ITEM);
}
