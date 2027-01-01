// Small, non-secret app settings in a plain (unencrypted) MMKV file.
//
// Only flags and preferences belong here. Secrets live in the Keychain or
// WDK's own encrypted storage.
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { createMMKV, useMMKVBoolean } from 'react-native-mmkv';

export const appStorage = createMMKV({ id: 'app-settings' });

const ONBOARDING_COMPLETE = 'onboarding-complete-v1';
const PUBKY_SET_UP = 'pubky-set-up-v1';
const HIGHEST_ISSUED_ADDRESS = 'highest-issued-address-v1';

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

/**
 * The highest Bitcoin account index whose address may have been given to
 * somebody. 0 when there is none: account 0 is the spending account. Below 0 while
 * IssuedAddresses owes a skip after a restore.
 *
 * An address must never be given out twice, so the number is never deleted: a
 * sign-out deletes Paykit's database, and a wallet that was replaced can be
 * restored on this phone. Each wallet has its own number, and `spendingAddress`,
 * its address of account 0, tells them apart.
 */
export function getHighestIssuedAddress(spendingAddress: string): number {
  return appStorage.getNumber(highestIssuedAddressKey(spendingAddress)) ?? 0;
}

export function saveHighestIssuedAddress(spendingAddress: string, accountIndex: number): void {
  appStorage.set(highestIssuedAddressKey(spendingAddress), accountIndex);
}

/** A hash, because this file is not encrypted and stays when the wallet is gone. */
function highestIssuedAddressKey(spendingAddress: string): string {
  return `${HIGHEST_ISSUED_ADDRESS}:${bytesToHex(sha256(utf8ToBytes(spendingAddress)))}`;
}
