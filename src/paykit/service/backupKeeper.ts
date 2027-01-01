// Keeps the backup of an open wallet up to date: makes a new one soon after
// something changed, and tries a failed one again.
//
// The backup holds the app's signing key, so nothing of it goes to a log.
import type { NativeWalletInterface, WalletHomeserver } from '@synonymdev/react-native-paykit';

import { withIdentitySecret } from '../../pubky/identity';
import { createSerialQueue } from '../../serialQueue';
import { readAppRows } from '../backup/appRows';
import { replaceBackupFile } from '../backup/backupFile';
import { writeBackup } from '../backup/backupFormat';
import { backupKeyFrom, sealBackup } from '../backup/sealedFile';
import type { IssuedAddresses } from '../method/issuedAddresses';
import type { SqlDatabase } from '../store';
import { toHex } from './bytes';
import { codeOf, logPaykitError } from './paykitErrors';
import type { loadSignerId } from './signerIdStorage';

/** Changes often come together, and one backup is enough for them. */
const GATHER_MS = 3_000;

/** A failed backup is tried again after this long, then after twice as long each time. */
const FIRST_RETRY_PAUSE_MS = 10_000;
const LONGEST_RETRY_PAUSE_MS = 5 * 60_000;

export type BackupStatus = {
  /** Undefined before the first one. */
  lastBackupAtMs?: number;
  /** Whether the last try failed. */
  failing: boolean;
};

export type BackupKeeperOptions = {
  wallet: Pick<NativeWalletInterface, 'appId' | 'backup'>;
  database: SqlDatabase;
  homeserver: Pick<WalletHomeserver, 'put'>;
  addresses: Pick<IssuedAddresses, 'highest'>;
  /** Bare z-base-32. */
  publicKey: string;
  loadSignerId: typeof loadSignerId;
  readPhrase: () => Promise<string>;
  /** Runs when the status changes, with only the fields that are new. */
  onStatus: (status: BackupStatus) => void;
};

export class BackupKeeper {
  private readonly inTurn = createSerialQueue();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retryPauseMs = FIRST_RETRY_PAUSE_MS;
  private feedPosition: string | undefined;
  /** What the last backup was made of. */
  private backedUp: string | undefined;
  private failing = false;
  private stopped = false;

  constructor(private readonly options: BackupKeeperOptions) {}

  /**
   * Makes a backup after a short pause, if something has changed. This only
   * starts a timer, so a callback that Paykit waits for may call it too.
   */
  soon(feedPosition = this.feedPosition): void {
    this.feedPosition = feedPosition;
    if (this.timer === undefined) this.startTimer(GATHER_MS);
  }

  /** Makes the backup that is due at once, because timers stop in the background. */
  enterBackground(): void {
    if (this.timer !== undefined) void this.run();
  }

  /** Makes a backup now, also when nothing seems to have changed. Throws if it fails. */
  now(): Promise<void> {
    return this.inTurn(async () => {
      this.backedUp = undefined;
      await this.backUp();
    });
  }

  /** Call it before the wallet closes. A run that is under way then writes nothing any more. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private startTimer(ms: number): void {
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = setTimeout(() => void this.run(), ms);
  }

  private async run(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    try {
      await this.inTurn(() => this.backUp());
      this.retryPauseMs = FIRST_RETRY_PAUSE_MS;
      if (this.failing) this.report({ failing: false });
    } catch (error) {
      if (this.stopped) return;
      logPaykitError(error);
      if (!this.failing) this.report({ failing: true });
      this.startTimer(this.retryPauseMs);
      this.retryPauseMs = Math.min(this.retryPauseMs * 2, LONGEST_RETRY_PAUSE_MS);
    }
  }

  private async backUp(): Promise<void> {
    if (this.stopped) return;
    const { wallet, homeserver, publicKey } = this.options;
    // Read before Paykit's backup, so that the next run sees what changes from here on.
    const state = JSON.stringify([this.feedPosition, await this.readApp()]);
    if (state === this.backedUp) return;

    let paykitBackup: ArrayBuffer;
    try {
      paykitBackup = await wallet.backup();
    } catch (error) {
      // Another copy of this app took over, so the newest backup is its own.
      if (codeOf(error) === 'paused') return;
      throw error;
    }
    const appId = toHex(await wallet.appId());
    // After Paykit's backup, so that it knows no payment that is missing here.
    const app = await this.readApp();
    const takenAtMs = Date.now();
    const file = await this.seal(writeBackup({ publicKey, appId, takenAtMs, paykitBackup, ...app }));
    if (this.stopped) return;
    await replaceBackupFile(homeserver, publicKey, file);
    this.backedUp = state;
    this.report({ failing: false, lastBackupAtMs: takenAtMs });
  }

  /** The app's own part. The rows come last, and in one go. */
  private async readApp() {
    const { database, addresses, publicKey, loadSignerId } = this.options;
    const signerId = await loadSignerId(publicKey);
    const highestIssuedAddress = await addresses.highest();
    return { signerId, highestIssuedAddress, rows: readAppRows(database) };
  }

  private seal(text: string): Promise<Uint8Array> {
    const { readPhrase, publicKey } = this.options;
    return withIdentitySecret(readPhrase, async (identity) => {
      // With another phrase's key, nobody could open it.
      if (identity.publicKey !== publicKey) throw new Error('The recovery phrase has changed');
      const key = backupKeyFrom(identity.secret);
      try {
        return sealBackup(key, publicKey, text);
      } finally {
        key.fill(0);
      }
    });
  }

  private report(status: BackupStatus): void {
    this.failing = status.failing;
    if (!this.stopped) this.options.onStatus(status);
  }
}
