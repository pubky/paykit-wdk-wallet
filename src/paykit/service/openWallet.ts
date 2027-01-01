// One open Paykit wallet with its database, its loop and the signer's work.
// Close it before another one is opened: two on one database would damage
// each other.
import { WalletEnrollment, WalletHost, type NativeWallet, type WalletHomeserver } from '@synonymdev/react-native-paykit';
import { getRandomValues } from 'expo-crypto';

import { withIdentitySecret, type PubkyIdentity } from '../../pubky/identity';
import { loadSession } from '../../pubky/sessionStorage';
import { createWalletHomeserver } from '../homeserver';
import { pubkyClient } from '../homeserver/pubkyClient';
import { sessionIsCurrent } from '../homeserver/sessionIsCurrent/sessionIsCurrent';
import { pubkyToIdentity } from '../homeserver/z32';
import { createPaymentMethod } from '../method';
import { withTimeLimit } from '../method/timeLimit';
import { openWalletDatabase, SqliteWalletStore, type SqlDatabase } from '../store';
import { BackupKeeper, type BackupStatus } from './backupKeeper';
import { enrol, startRecord, type EnrolmentSetup } from './enrol';
import { EnrolmentRecords, type ReplaceableBackup } from './enrolmentRecord';
import { HostLoop, type FeedState } from './hostLoop';
import { failureFrom } from './paykitErrors';
import { PaymentRecords } from './paymentRecords';
import { People, type PeopleOptions } from './people';
import { replaceApp, restoreApp, takeAppBack, type RestoreSetup } from './restore';
import { resumeAppApprovals, takeOverSigning } from './signer';
import { loadSigner, saveSignerId } from './signerIdStorage';

/** The user waits for the backup of a sign-out. */
const LAST_BACKUP_LIMIT_MS = 15_000;

/** How often the host guide ("Approve an app") wants resumeAppApprovals on a return to the front. */
const APPROVALS_INTERVAL_MS = 60 * 60 * 1000;

/** What the user asked for and has not happened yet. */
export type PendingRequests = {
  /**
   * Forget the enrolment on record and make a new app, unless there is a backup of
   * another one to restore. After a start over, the backup that the user gave up.
   */
  newApp: false | 'if-no-backup' | ReplaceableBackup;
  /** Make this phone the signer first. */
  takeOver: boolean;
};

export type OpenWalletOptions = {
  /** `open` sets each one to false as soon as that is done, also when a later step fails. */
  pending: PendingRequests;
  /** Restore the newest backup over the app of this phone, because another phone took over from it. */
  takeBack: boolean;
  readPhrase: () => Promise<string>;
  /** Runs while `open` restores a backup. */
  onRestoring: () => void;
  onFeedState: (state: FeedState) => void;
  onBackupStatus: (status: BackupStatus) => void;
  /** Paykit waits for the call that reports this, so only note it. */
  onSessionRejected: () => void;
};

export class OpenWallet {
  readonly people: People;
  private readonly loop: HostLoop;
  /** The last resumeAppApprovals. It uses the database, so wait for it before closing that. */
  private approvals: Promise<void> = Promise.resolve();
  private approvalsDueAt = 0;

  private constructor(
    private readonly wallet: NativeWallet,
    private readonly setup: EnrolmentSetup,
    private readonly database: SqlDatabase,
    private readonly homeserver: WalletHomeserver,
    private readonly backups: BackupKeeper,
    private readonly readPhrase: () => Promise<string>,
    onFeedState: (state: FeedState) => void,
    peopleOptions: Omit<PeopleOptions, 'resumeSoon' | 'backUpSoon'>,
  ) {
    this.people = new People(wallet, {
      ...peopleOptions,
      resumeSoon: () => this.loop.resumeSoon(),
      backUpSoon: () => this.backups.changed(),
    });
    this.loop = new HostLoop(wallet, this.people.duties, onFeedState, (feedPosition) => this.backups.soon(feedPosition));
  }

  /** On a phone without the identity's app, restores that from its backup, or enrols a new one. */
  static async open(identity: PubkyIdentity, options: OpenWalletOptions): Promise<OpenWallet> {
    const database = openWalletDatabase(identity.publicKey);
    let wallet: NativeWallet | undefined;
    try {
      const store = new SqliteWalletStore(database);
      const homeserver = createWalletHomeserver({
        client: pubkyClient,
        session: async (pubky) => {
          const session = await loadSession(pubky);
          return session && { secret: session.grantSecret, homeserver: session.homeserver };
        },
        sessionIsCurrent,
        onSessionRejected: options.onSessionRejected,
      });
      const { publicKey } = identity;
      const records = new EnrolmentRecords(database);
      const payments = new PaymentRecords(database);
      // Paykit asks about payments during the restore already, before that is on record.
      let isRestoring = false;
      const { method, addresses, journal, ownUsdtAddress } = createPaymentMethod(
        database,
        () => isRestoring || records.load(publicKey)?.restoredAtMs !== undefined,
        (attemptId) => payments.settledAs(attemptId),
      );
      const setup: EnrolmentSetup & RestoreSetup = {
        enrollment: new WalletEnrollment(store),
        host: new WalletHost(store, homeserver, method, method.declaration, method.endpoints),
        records,
        loadSigner,
        saveSignerId,
        randomBytes,
        homeserver,
        database,
        addresses,
        onRestoring: () => {
          isRestoring = true;
          options.onRestoring();
        },
      };

      const { pending, takeBack, readPhrase } = options;
      if (typeof pending.newApp === 'object') {
        // On record at once, so that a retry after a later failure does not ask the user again.
        startRecord(setup, publicKey, pending.newApp);
        pending.newApp = false;
      }
      if (pending.takeOver) {
        await takeOverSigning(setup, identity);
        pending.takeOver = false;
      }
      const bringBack = takeBack ? takeAppBack : pending.newApp ? replaceApp : restoreApp;
      const restored = await bringBack(setup, identity);
      pending.newApp = false;
      const opened = restored ?? (await enrol(setup, identity));
      // The bindings return the class, which also has uniffiDestroy.
      wallet = opened as NativeWallet;
      const backups = new BackupKeeper({
        wallet,
        database,
        homeserver,
        addresses,
        records,
        publicKey,
        loadSigner,
        readPhrase,
        onStatus: options.onBackupStatus,
      });
      return new OpenWallet(wallet, setup, database, homeserver, backups, readPhrase, options.onFeedState, {
        database,
        ownPubky: publicKey,
        addresses,
        journal,
        ownUsdtAddress,
        randomBytes,
        restoredAtMs: records.load(publicKey)?.restoredAtMs,
      });
    } catch (error) {
      // Paykit must let go of the database, or the next wallet could not open it.
      await wallet?.shutdown().catch(() => {});
      database.close();
      throw error;
    }
  }

  /** Starts the work that an open wallet does while the app is in front. */
  run(): void {
    // Not only after a read: without a connection there is none.
    this.people.refreshSoon();
    // Its first whole read asks for a backup.
    this.loop.start();
    if (Date.now() >= this.approvalsDueAt) this.approvals = this.resumeApprovals();
  }

  /**
   * Looks up whether the user has moved to another homeserver, and reports that
   * to `onSessionRejected`. Paykit may not ask for it. Uses no database, so
   * `close` does not wait for it.
   */
  checkSession(publicKey: string): void {
    void this.homeserver.sessionIsCurrent(pubkyToIdentity(publicKey)).catch(() => {});
  }

  /** The wallet stays open. */
  enterBackground(): void {
    void this.loop.enterBackground();
    this.backups.enterBackground();
  }

  /** Throws when it fails or takes too long. `backupFailureFrom` says why. */
  makeLastBackup(): Promise<void> {
    return withTimeLimit(LAST_BACKUP_LIMIT_MS, () => this.backups.now());
  }

  /**
   * Paykit must be done with the database before that closes, so the order
   * matters.
   */
  async close(): Promise<void> {
    this.loop.stop();
    this.backups.stop();
    await this.approvals;
    await this.wallet.shutdown().catch(() => console.warn('Paykit did not confirm that it released its store'));
    await this.loop.ended;
    this.wallet.uniffiDestroy();
    this.database.close();
  }

  private async resumeApprovals(): Promise<void> {
    this.approvalsDueAt = Infinity;
    const setup: EnrolmentSetup = {
      ...this.setup,
      saveSignerId: async (publicKey, signerId) => {
        await this.setup.saveSignerId(publicKey, signerId);
        this.backups.soon();
      },
    };
    const done = await withIdentitySecret(this.readPhrase, (identity) => resumeAppApprovals(setup, identity)).catch(
      // Not a problem: the device that signs does this work.
      (error) => failureFrom(error) === 'signer-elsewhere',
    );
    this.approvalsDueAt = done ? Date.now() + APPROVALS_INTERVAL_MS : 0;
  }
}

/** Not getRandomBytes: in a dev build it can fall back to Math.random. */
function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return getRandomValues(new Uint8Array(length));
}
