// Keeps the backup of an open wallet up to date: makes a new one soon after
// something changed, and tries a failed one again.
//
// The backup holds the app's signing key, so nothing of it goes to a log.
import type { NativeWalletInterface, WalletHomeserver } from '@synonymdev/react-native-paykit';

import { withIdentitySecret, type PubkyIdentity } from '../../pubky/identity';
import { createSerialQueue } from '../../serialQueue';
import { readAppRows } from '../backup/appRows';
import { replaceBackupFile } from '../backup/backupFile';
import { writeBackup } from '../backup/backupFormat';
import { sealBackup } from '../backup/sealedFile';
import type { IssuedAddresses } from '../method/issuedAddresses';
import type { SqlDatabase } from '../store';
import { toHex } from './bytes';
import type { EnrolmentRecords, ReplaceableBackup } from './enrolmentRecord';
import { codeOf, logPaykitError, PaykitError } from './paykitErrors';
import { fetchBackup } from './restore';
import type { loadSigner } from './signerIdStorage';

/** Changes often come together, and one backup is enough for them. */
const GATHER_MS = 3_000;

/** A failed backup is tried again after this long, then after twice as long each time. */
const FIRST_RETRY_PAUSE_MS = 10_000;
const LONGEST_RETRY_PAUSE_MS = 5 * 60_000;

export type BackupFailure =
  /** The backup on the homeserver is of another app, or does not open. It stays as it is. */
  | 'other-app'
  /** Another copy of this app took over, so this one makes no backups. */
  | 'paused'
  /** Any other reason. It can work later. */
  | 'failed';

export type BackupStatus = {
  /** Undefined before the first one. */
  lastBackupAtMs?: number;
  /** Why the last try failed, if it did. */
  failing: false | Exclude<BackupFailure, 'paused'>;
};

export type BackupKeeperOptions = {
  wallet: Pick<NativeWalletInterface, 'appId' | 'backup'>;
  database: SqlDatabase;
  homeserver: Pick<WalletHomeserver, 'get' | 'put'>;
  records: Pick<EnrolmentRecords, 'load' | 'save'>;
  addresses: Pick<IssuedAddresses, 'highest'>;
  /** Bare z-base-32. */
  publicKey: string;
  loadSigner: typeof loadSigner;
  readPhrase: () => Promise<string>;
  /** Runs when the status changes, with only the fields that are new. */
  onStatus: (status: BackupStatus) => void;
};

export class BackupKeeper {
  private readonly inTurn = createSerialQueue();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retryPauseMs = FIRST_RETRY_PAUSE_MS;
  private feedPosition: string | undefined;
  /** Counts the changes that only Paykit may know of. */
  private changes = 0;
  /** What the last backup was made of. */
  private backedUp: string | undefined;
  private failing: BackupStatus['failing'] = false;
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

  /** As `soon`, for a change that the app's rows need not show, such as a rejected request. */
  changed(): void {
    this.changes += 1;
    this.soon();
  }

  /** Makes the backup that is due at once, because timers stop in the background. */
  enterBackground(): void {
    if (this.timer !== undefined) void this.run();
  }

  /** Makes a backup now, also when nothing seems to have changed. If it throws, `backupFailureFrom` says why. */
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
      const failing = backupFailureFrom(error);
      // The newest backup is then the other copy's.
      if (this.stopped || failing === 'paused') return;
      logPaykitError(error);
      if (this.failing !== failing) this.report({ failing });
      this.startTimer(this.retryPauseMs);
      this.retryPauseMs = Math.min(this.retryPauseMs * 2, LONGEST_RETRY_PAUSE_MS);
    }
  }

  private async backUp(): Promise<void> {
    if (this.stopped) return;
    const { wallet, homeserver, records, publicKey } = this.options;
    // Read before Paykit's backup, so that the next run sees what changes from here on.
    const state = JSON.stringify([this.changes, this.feedPosition, await this.readApp()]);
    if (state === this.backedUp) return;

    const paykitBackup = await wallet.backup();
    const appId = toHex(await wallet.appId());
    // After Paykit's backup, so that it knows no payment that is missing here.
    const app = await this.readApp();
    const text = writeBackup({ appId, paykitBackup, ...app });
    const record = records.load(publicKey);
    const file = await this.withIdentity(async (identity) => {
      await this.requireNoOtherApp(identity, appId, record?.mayReplace);
      return sealBackup(identity.secret, publicKey, text);
    });
    if (this.stopped) return;
    await replaceBackupFile(homeserver, publicKey, file);
    if (record?.mayReplace && !this.stopped) records.save({ ...record, mayReplace: undefined });
    this.backedUp = state;
    this.report({ failing: false, lastBackupAtMs: Date.now() });
  }

  /** The app's own part. The rows come last, and in one go. */
  private async readApp() {
    const { database, addresses, publicKey, loadSigner } = this.options;
    const signer = await loadSigner(publicKey);
    const highestIssuedAddress = await addresses.highest();
    return { signer, highestIssuedAddress, rows: readAppRows(database) };
  }

  /** One app never replaces the backup of another one: what only that one knows would be lost. */
  private async requireNoOtherApp(identity: PubkyIdentity, appId: string, mayReplace?: ReplaceableBackup): Promise<void> {
    const existing = await fetchBackup(this.options.homeserver, identity, mayReplace);
    if (existing && existing.appId !== appId) throw new PaykitError('backup-unusable');
  }

  private withIdentity(action: (identity: PubkyIdentity) => Promise<Uint8Array>): Promise<Uint8Array> {
    const { readPhrase, publicKey } = this.options;
    return withIdentitySecret(readPhrase, async (identity) => {
      // With another phrase's key, nobody could open it.
      if (identity.publicKey !== publicKey) throw new Error('The recovery phrase has changed');
      return action(identity);
    });
  }

  private report(status: BackupStatus): void {
    this.failing = status.failing;
    if (!this.stopped) this.options.onStatus(status);
  }
}

/** Why `now` threw. */
export function backupFailureFrom(error: unknown): BackupFailure {
  if (codeOf(error) === 'paused') return 'paused';
  return error instanceof PaykitError && error.failure === 'backup-unusable' ? 'other-app' : 'failed';
}
