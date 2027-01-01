import { useEffect, useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import type { BackupStatus } from './backupKeeper';
import { paykitService, type PaykitStatus } from './paykitService';
import type { PeopleSnapshot } from './peopleTypes';

/**
 * Runs Paykit while the app runs. Call it once, in the navigator. `active`
 * says that the wallet is ready, so that its recovery phrase can be read.
 */
export function usePaykitLifecycle(active: boolean, readPhrase: () => Promise<string>): void {
  useEffect(() => {
    if (active) void paykitService.start(readPhrase);
  }, [active, readPhrase]);

  useEffect(() => {
    // 'inactive' is not the background: iOS reports it for a system prompt too.
    const follow = (state: AppStateStatus) => {
      if (state === 'active') paykitService.enterForeground();
      if (state === 'background') paykitService.enterBackground();
    };
    follow(AppState.currentState);
    const subscription = AppState.addEventListener('change', follow);
    return () => subscription.remove();
  }, []);
}

export function usePaykitStatus(): PaykitStatus {
  return useSyncExternalStore(paykitService.subscribe, paykitService.getSnapshot);
}

export function useBackupStatus(): BackupStatus {
  return useSyncExternalStore(paykitService.subscribe, paykitService.getBackupStatus);
}

/** Undefined while no wallet is open. Make changes with `paykitService.people`. */
export function usePeople(): PeopleSnapshot | undefined {
  // The status changes each time a wallet has opened or closed.
  usePaykitStatus();
  const { people } = paykitService;
  return useSyncExternalStore(people?.subscribe ?? subscribeToNothing, () => people?.getSnapshot());
}

const subscribeToNothing = () => () => {};
