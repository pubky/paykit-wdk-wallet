// Small, non-secret app settings in a plain (unencrypted) MMKV file.
//
// Only flags and preferences belong here. Secrets live in the Keychain or
// WDK's own encrypted storage.
import { createMMKV, useMMKVBoolean } from 'react-native-mmkv';

export const appStorage = createMMKV({ id: 'app-settings' });

const ONBOARDING_COMPLETE = 'onboarding-complete-v1';
const PUBKY_SET_UP = 'pubky-set-up-v1';

/**
 * Wallet ready: set once the user finishes onboarding with a wallet on this
 * device. The navigator shows the tabs only after this.
 *
 * It says nothing about Pubky and Paykit: they have their own flag below.
 */
export function useOnboardingComplete(): [boolean, (complete: boolean) => void] {
  const [value, setValue] = useMMKVBoolean(ONBOARDING_COMPLETE, appStorage);
  return [value ?? false, (complete: boolean) => setValue(complete)];
}

/**
 * The public key of the identity that is signed in on this phone. Undefined
 * when Pubky was never set up, so a launch then reads no Keychain item for it.
 */
export function getSetUpPubky(): string | undefined {
  return appStorage.getString(PUBKY_SET_UP);
}

export function saveSetUpPubky(publicKey: string): void {
  appStorage.set(PUBKY_SET_UP, publicKey);
}

export function clearSetUpPubky(): void {
  appStorage.remove(PUBKY_SET_UP);
}
