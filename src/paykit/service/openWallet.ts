// One open Paykit wallet with its database, its loop and the signer's work.
// Close it before another one is opened: two on one database would damage
// each other.
import { WalletEnrollment, WalletHost, type NativeWallet, type WalletHomeserver } from '@synonymdev/react-native-paykit';
import { getRandomValues } from 'expo-crypto';

import { EVM_NETWORK } from '../../config/wdk';
import { withIdentitySecret, type PubkyIdentity } from '../../pubky/identity';
import { loadSession } from '../../pubky/sessionStorage';
import { createWalletHomeserver } from '../homeserver';
import { pubkyClient } from '../homeserver/pubkyClient';
import { sessionIsCurrent } from '../homeserver/sessionIsCurrent/sessionIsCurrent';
import { z32 } from '../homeserver/z32';
import { createPaymentMethod } from '../method';
import { withTimeLimit } from '../method/timeLimit';
import { addressAt } from '../method/wdkAccounts';
import { openWalletDatabase, SqliteWalletStore, type SqlDatabase } from '../store';
import { enrol, type EnrolmentSetup } from './enrol';
import { EnrolmentRecords } from './enrolmentRecord';
import { HostLoop, type FeedState } from './hostLoop';
import { failureFrom } from './paykitErrors';
import { People, type PeopleOptions } from './people';
import { resumeAppApprovals, takeOverSigning } from './signer';
import { loadSignerId, saveSignerId } from './signerIdStorage';

/** The longest that Paykit takes to leave. */
const LEAVE_LIMIT_MS = 5_000n;

/** WDK has no time limit of its own. */
const ADDRESS_LIMIT_MS = 5_000;

/** How often the host guide ("Approve an app") wants resumeAppApprovals on a return to the front. */
const APPROVALS_INTERVAL_MS = 60 * 60 * 1000;

/** What the user asked for and has not happened yet. */
export type PendingRequests = {
  /** Forget the enrolment on record and make a new app. */
  asNewApp: boolean;
  /** Make this phone the signer first. */
  takeOver: boolean;
};

export type OpenWalletOptions = {
  /** `open` sets each one to false as soon as it is done, also when a later step fails. */
  pending: PendingRequests;
  readPhrase: () => Promise<string>;
  onFeedState: (state: FeedState) => void;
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
    private readonly readPhrase: () => Promise<string>,
    onFeedState: (state: FeedState) => void,
    peopleOptions: Omit<PeopleOptions, 'resumeSoon'>,
  ) {
    this.people = new People(wallet, { ...peopleOptions, resumeSoon: () => this.loop.resumeSoon() });
    this.loop = new HostLoop(wallet, this.people.duties, onFeedState);
  }

  /** Enrols the wallet first if that is not finished. */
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
      const { method, addresses, journal } = createPaymentMethod(database);
      const setup: EnrolmentSetup = {
        enrollment: new WalletEnrollment(store),
        host: new WalletHost(store, homeserver, method, method.declaration, method.endpoints),
        records: new EnrolmentRecords(database),
        loadSignerId,
        saveSignerId,
        randomBytes,
      };

      const { pending } = options;
      if (pending.asNewApp) {
        setup.records.clear();
        pending.asNewApp = false;
      }
      if (pending.takeOver) {
        await takeOverSigning(setup, identity);
        pending.takeOver = false;
      }
      // The bindings return the class, which also has uniffiDestroy.
      wallet = (await enrol(setup, identity)) as NativeWallet;
      return new OpenWallet(wallet, setup, database, homeserver, options.readPhrase, options.onFeedState, {
        database,
        ownPubky: identity.publicKey,
        addresses,
        journal,
        ownUsdtAddress: () => withTimeLimit(ADDRESS_LIMIT_MS, () => addressAt(EVM_NETWORK, 0)),
        randomBytes,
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
    this.loop.start();
    if (Date.now() >= this.approvalsDueAt) this.approvals = this.resumeApprovals();
  }

  /**
   * Looks up whether the user has moved to another homeserver, and reports that
   * to `onSessionRejected`. Paykit may not ask for it. Uses no database, so
   * `close` does not wait for it.
   */
  checkSession(publicKey: string): void {
    const identity = z32.decode(publicKey).buffer as ArrayBuffer;
    void this.homeserver.sessionIsCurrent(identity).catch(() => {});
  }

  /** The wallet stays open. */
  enterBackground(): void {
    void this.loop.enterBackground();
  }

  /**
   * Paykit must be done with the database before that closes, so the order
   * matters. Both are closed even when this throws.
   */
  async close({ leave = false } = {}): Promise<void> {
    this.loop.stop();
    await this.approvals;
    try {
      if (leave) await this.leave();
    } finally {
      await this.wallet.shutdown().catch(() => console.warn('Paykit did not confirm that it released its store'));
      await this.loop.ended;
      this.wallet.uniffiDestroy();
      this.database.close();
    }
  }

  private async leave(): Promise<void> {
    // An app that left never comes back: a later sign-in must enrol a new one.
    this.setup.records.clear();
    // Every answer, also an error, means that this phone is done.
    await this.wallet.leaveDispatch(LEAVE_LIMIT_MS).catch(() => {});
  }

  private async resumeApprovals(): Promise<void> {
    this.approvalsDueAt = Infinity;
    const done = await withIdentitySecret(this.readPhrase, (identity) => resumeAppApprovals(this.setup, identity)).catch(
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
