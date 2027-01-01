// The wallet's lifecycle on top of WDK's React Native hooks: create,
// restore, unlock, and read the mnemonic.
//
// WDK keeps one encrypted seed per wallet id in the Keychain/Keystore and
// runs the wallet in a Bare worklet. This app manages exactly one wallet
// (WALLET_ID).
//
// Never log or render the mnemonic outside the explicit "reveal" screen.
import { useCallback, useMemo } from 'react';
import { createSecureStorage, useWalletManager, useWdkApp, type UseWalletManagerResult } from '@tetherto/wdk-react-native-core';

import { WALLET_ID } from '../config/wdk';
import { clearHighestIssuedAddress } from '../settings/appSettings';
import { normalizeMnemonic, recoveryPhraseProblem } from './recoveryPhrase';

export type WalletStatus =
  /** The WDK worklet is starting (or restarting). */
  | 'starting'
  /** No wallet on this device: onboarding must create or restore one. */
  | 'no-wallet'
  /** A wallet exists but is not loaded into the worklet yet. */
  | 'locked'
  /** Unlocked and ready for balances, addresses and sends. */
  | 'ready'
  | 'error';

export type WalletLifecycle = {
  status: WalletStatus;
  /** Safe-to-show error text when status is 'error'. */
  error?: string;
  createWallet: () => Promise<void>;
  /**
   * Restore from a phrase. Deletes any wallet already on the device first,
   * without asking: the caller must confirm (onboarding does). Throws on an
   * invalid phrase before it deletes anything.
   *
   * `beforeReplace` deletes what the app derived from the old phrase. It runs
   * once the new phrase is known to be valid. If it throws, the old wallet stays.
   */
  restoreWallet: (mnemonic: string, beforeReplace: () => Promise<void>) => Promise<void>;
  unlock: () => Promise<void>;
  /** The phrase, for the reveal screen. Keep it out of state and logs. */
  getMnemonic: () => Promise<string>;
  /**
   * True if the Keychain/Keystore holds an encrypted seed for WALLET_ID.
   * WDK's wallet list lives in a separate MMKV file and can be empty while
   * the seed still exists (e.g. after an app data migration), so the launch
   * gate checks the seed itself.
   */
  hasStoredWallet: () => Promise<boolean>;
};

function hasStoredWallet(): Promise<boolean> {
  return createSecureStorage().hasWallet(WALLET_ID);
}

/** restoreWallet's steps, outside the hook so that a test can check their order. */
export async function replaceWallet(
  manager: Pick<UseWalletManagerResult, 'status' | 'lock' | 'deleteWallet' | 'restoreWallet'>,
  mnemonic: string,
  beforeReplace: () => Promise<void>,
): Promise<void> {
  // WDK's worklet would refuse a bad phrase only after the stored wallet is gone.
  const problem = recoveryPhraseProblem(mnemonic);
  if (problem) throw new Error(problem);
  await beforeReplace();
  // Onboarding only, after the person confirmed: the wallet already on
  // the device (an unfinished onboarding, or one an earlier install left
  // in the Keychain) is deleted. WDK refuses to restore over an existing
  // id otherwise.
  if (manager.status === 'UNLOCKED') await manager.lock();
  if (await hasStoredWallet()) await manager.deleteWallet(WALLET_ID);
  await manager.restoreWallet(normalizeMnemonic(mnemonic), WALLET_ID);
  // Last: if a step above fails, the old wallet may still be here, and
  // starting again at its first address could give one out twice.
  clearHighestIssuedAddress();
}

export function useWalletLifecycle(): WalletLifecycle {
  const { state } = useWdkApp();
  const manager = useWalletManager();

  const status: WalletStatus = (() => {
    switch (state.status) {
      case 'READY':
        return 'ready';
      case 'NO_WALLET':
        return 'no-wallet';
      case 'LOCKED':
        return 'locked';
      case 'ERROR':
        return 'error';
      default:
        return 'starting';
    }
  })();

  const createWallet = useCallback(async () => {
    await manager.createWallet(WALLET_ID);
  }, [manager]);

  const restoreWallet = useCallback(
    (mnemonic: string, beforeReplace: () => Promise<void>) => replaceWallet(manager, mnemonic, beforeReplace),
    [manager],
  );

  const unlock = useCallback(async () => {
    await manager.unlock(WALLET_ID);
  }, [manager]);

  const getMnemonic = useCallback(async () => {
    const phrase = await manager.getMnemonic(WALLET_ID);
    if (!phrase) throw new Error('No recovery phrase stored for this wallet');
    return phrase;
  }, [manager]);

  return useMemo(
    () => ({
      status,
      error: state.status === 'ERROR' ? state.error.message : undefined,
      createWallet,
      restoreWallet,
      unlock,
      getMnemonic,
      hasStoredWallet,
    }),
    [status, state, createWallet, restoreWallet, unlock, getMnemonic],
  );
}
