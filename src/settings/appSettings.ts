// Small, non-secret app settings in a plain (unencrypted) MMKV file.
//
// Only flags and preferences belong here. Secrets live in the Keychain or
// WDK's own encrypted storage.
import { createMMKV, useMMKVBoolean } from 'react-native-mmkv';

export const appStorage = createMMKV({ id: 'app-settings' });

const ONBOARDING_COMPLETE = 'onboarding-complete-v1';

/**
 * Wallet ready: set once the user finishes onboarding with a wallet on this
 * device. The navigator shows the tabs only after this.
 *
 * It says nothing about a Paykit identity. The change that brings Paykit back
 * must use a separate enrolment flag: this one is already set on phones
 * that never enrolled.
 */
export function useOnboardingComplete(): [boolean, (complete: boolean) => void] {
  const [value, setValue] = useMMKVBoolean(ONBOARDING_COMPLETE, appStorage);
  return [value ?? false, (complete: boolean) => setValue(complete)];
}
