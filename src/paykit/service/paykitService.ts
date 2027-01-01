// The one Paykit wallet of this app: sets it up, opens it, keeps it running
// and closes it again.
//
// Two open wallets on one database would damage each other, so everything that
// opens or closes one goes through `inTurn`. Never call this service, or the
// wallet, from inside a callback that Paykit waits for: both would hang.
import { bytesToHex } from '@noble/hashes/utils';
import {
  AppApprovalOutcome,
  WalletEnrollment,
  WalletError,
  WalletError_Tags,
  WalletHost,
  type NativeWallet,
} from '@synonymdev/react-native-paykit';
import { getRandomValues } from 'expo-crypto';

import { signIn, signOut, signUp } from '../../pubky/account';
import { AccountError, type AccountFailure } from '../../pubky/accountErrors';
import { configurePubkyClient } from '../../pubky/client';
import { withIdentitySecret, type PubkyIdentity } from '../../pubky/identity';
import { deleteSession, loadSession } from '../../pubky/sessionStorage';
import { clearSetUpPubky, getSetUpPubky, saveSetUpPubky } from '../../settings/appSettings';
import { createWalletHomeserver } from '../homeserver';
import { pubkyClient } from '../homeserver/pubkyClient';
import { createSerialQueue } from '../homeserver/serialQueue';
import { sessionIsCurrent } from '../homeserver/sessionIsCurrent/sessionIsCurrent';
import { deleteWalletDatabase, openWalletDatabase, SqliteWalletStore, type SqlDatabase } from '../store';
import { enrol, restoreSigner, takeOverSigning, type EnrolmentSetup } from './enrol';
import { EnrolmentError, enrolmentFailureFrom, withEnrolmentErrors, type EnrolmentFailure } from './enrolmentErrors';
import { EnrolmentRecords } from './enrolmentRecord';
import { grantApprover } from './grantApprover';
import { HostLoop, type FeedState, type StopReason } from './hostLoop';
import { placeholderDeclaration, placeholderEndpoints, placeholderMethod } from './placeholderMethod';
import { deleteSignerId, loadSignerId, saveSignerId } from './signerIdStorage';

/** The longest that Paykit takes to leave. */
const LEAVE_LIMIT_MS = 5_000n;

/** How often the host guide ("Approve an app") wants resumeAppApprovals on a return to the front. */
const APPROVALS_INTERVAL_MS = 60 * 60 * 1000;

export type PaykitState =
  | { state: 'not-set-up' }
  | { state: 'working'; step: 'signing-in' | 'connecting' | 'signing-out' }
  | { state: 'ready'; connection: 'connecting' | 'online' | 'offline' }
  /** Another app or device signs for the identity. Only the user may change that. */
  | { state: 'signer-elsewhere' }
  /** The user removed this app from the identity. A retry connects it as a new app. */
  | { state: 'removed' }
  /** The wallet is open but does nothing until the reason is gone. It goes on by itself then. */
  | { state: 'stopped'; reason: StopReason }
  | { state: 'failed'; failure: AccountFailure | EnrolmentFailure };

/** `publicKey` is the pubky that is signed in on this phone. */
export type PaykitStatus = PaykitState & { publicKey?: string };

/** With an invite code this makes an account. Without one it signs in to an existing account. */
export type SetUpRequest = { code: string } | { signIn: true };

type ReadPhrase = () => Promise<string>;

type OpenWallet = {
  wallet: NativeWallet;
  setup: EnrolmentSetup;
  host: WalletHost;
  database: SqlDatabase;
  loop: HostLoop;
  /** The last resumeAppApprovals. It uses the database, so wait for it before closing that. */
  approvals: Promise<void>;
  approvalsDueAt: number;
};

export class PaykitService {
  private status = withPubky(getSetUpPubky() ? { state: 'working', step: 'connecting' } : { state: 'not-set-up' });
  private readonly listeners = new Set<() => void>();
  private readonly inTurn = createSerialQueue();

  private readPhrase: ReadPhrase = () => Promise.reject(new Error('Call start first'));
  private started = false;
  private inForeground = true;
  private signedInAgain = false;
  private open: OpenWallet | undefined;
  /** What `retry` runs. */
  private lastAttempt: () => Promise<void> = async () => {};

  readonly getSnapshot = (): PaykitStatus => this.status;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Opens the wallet at launch, if Pubky is set up. Later calls only replace `readPhrase`. */
  async start(readPhrase: ReadPhrase): Promise<void> {
    this.readPhrase = readPhrase;
    if (this.started) return;
    this.started = true;
    await this.inTurn(async () => {
      if (getSetUpPubky()) await this.attempt(() => this.connect());
    });
  }

  /** Signs the wallet's identity up or in, then connects Paykit. Failures go to the status. */
  setUp(request: SetUpRequest): Promise<void> {
    return this.inTurn(async () => {
      if (getSetUpPubky()) return;
      await this.attempt(async () => {
        this.setState({ state: 'working', step: 'signing-in' });
        const session =
          'code' in request ? await signUp(this.readPhrase, request.code) : await signIn(this.readPhrase);
        saveSetUpPubky(session.publicKey);
        // An attempt of its own, so that a retry does not use the code again.
        await this.attempt(() => this.connect());
      });
    });
  }

  /** Call this only when the user asks for it. */
  retry(): Promise<void> {
    return this.inTurn(async () => {
      if (this.status.state !== 'ready') await this.lastAttempt();
    });
  }

  /** Makes this phone the signer. Call this only when the user asks for it. */
  takeOverSigning(): Promise<void> {
    return this.inTurn(async () => {
      if (this.status.state === 'signer-elsewhere') await this.attempt(() => this.connect({ takeOver: true }));
    });
  }

  /**
   * Leaves Paykit and Pubky. Works offline and without an open wallet too, but
   * then the app stays listed there. The signer ID stays, for a later sign-in.
   */
  signOut(): Promise<void> {
    return this.inTurn(async () => {
      const publicKey = getSetUpPubky();
      await this.attempt(async () => {
        this.setState({ state: 'working', step: 'signing-out' });
        await this.closeWallet({ leave: true });
        // First, so that a launch after a crash in here does not connect again.
        clearSetUpPubky();
        if (publicKey) await signOut(publicKey);
        await deleteWalletDatabase();
        this.setState({ state: 'not-set-up' });
      });
    });
  }

  /**
   * Deletes everything that Pubky and Paykit keep on this phone. Call it before
   * the recovery phrase is replaced, and keep the phrase if this throws.
   * Nothing is told to the servers: the app stays listed there.
   */
  forgetIdentity(): Promise<void> {
    return this.inTurn(async () => {
      try {
        await this.closeWallet();
        await deleteWalletDatabase();
        await deleteSession();
        await deleteSignerId();
        clearSetUpPubky();
        this.setState({ state: 'not-set-up' });
      } catch (error) {
        this.setState(stateAfter(error));
        throw error;
      }
    });
  }

  enterForeground(): void {
    if (this.inForeground) return;
    this.inForeground = true;
    this.signedInAgain = false;
    if (this.open) this.run(this.open);
  }

  /** The wallet stays open. */
  enterBackground(): void {
    this.inForeground = false;
    void this.open?.loop.enterBackground();
  }

  /** Opens the wallet, and enrols it first if that is not finished. */
  private async connect({ takeOver = false } = {}): Promise<void> {
    const { status } = this;
    const asNewApp = status.state === 'removed' || (status.state === 'failed' && status.failure === 'start-over');
    this.setState({ state: 'working', step: 'connecting' });
    await this.closeWallet();
    await configurePubkyClient();

    await withIdentitySecret(this.readPhrase, async (identity) => {
      if (identity.publicKey !== getSetUpPubky()) {
        // Another phrase. Its own set-up replaces what the old identity left.
        clearSetUpPubky();
        this.setState({ state: 'not-set-up' });
        return;
      }
      if (!(await loadSession(identity.publicKey))) await signIn(this.readPhrase);
      this.open = await withEnrolmentErrors(() => this.openWallet(identity, { asNewApp, takeOver }));
      this.setState({ state: 'ready', connection: 'connecting' });
      if (this.inForeground) this.run(this.open);
    });
  }

  private async openWallet(
    identity: PubkyIdentity,
    { asNewApp, takeOver }: { asNewApp: boolean; takeOver: boolean },
  ): Promise<OpenWallet> {
    const database = openWalletDatabase(identity.publicKey);
    try {
      const store = new SqliteWalletStore(database);
      const homeserver = createWalletHomeserver({
        client: pubkyClient,
        session: async (pubky) => {
          const session = await loadSession(pubky);
          return session && { secret: session.grantSecret, homeserver: session.homeserver };
        },
        sessionIsCurrent,
        onSessionRejected: () => this.signInAgain(),
      });
      const host = new WalletHost(store, homeserver, placeholderMethod, placeholderDeclaration, placeholderEndpoints);
      const setup: EnrolmentSetup = {
        enrollment: new WalletEnrollment(store),
        host,
        records: new EnrolmentRecords(database),
        loadSignerId,
        saveSignerId,
        // Not getRandomBytes: in a dev build it can fall back to Math.random.
        randomBytes: (length) => getRandomValues(new Uint8Array(length)),
      };

      if (asNewApp) setup.records.clear();
      if (takeOver) await takeOverSigning(setup, identity);
      // The bindings return the class, which also has uniffiDestroy.
      const wallet = (await enrol(setup, identity)) as NativeWallet;
      const loop = new HostLoop(wallet, (state) => this.setState(stateFromFeed(state)));
      return { wallet, setup, host, database, loop, approvals: Promise.resolve(), approvalsDueAt: 0 };
    } catch (error) {
      database.close();
      throw error;
    }
  }

  /** Paykit must be done with the database before that closes, so the order matters. */
  private async closeWallet({ leave = false } = {}): Promise<void> {
    const { open } = this;
    if (!open) return;
    this.open = undefined;

    open.loop.stop();
    await open.approvals;
    if (leave) {
      // An app that left never comes back: a later sign-in must enrol a new one.
      open.setup.records.clear();
      // Every answer, also an error, means that this phone is done.
      await open.wallet.leaveDispatch(LEAVE_LIMIT_MS).catch(() => {});
    }
    await open.wallet.shutdown().catch(() => console.warn('Paykit did not confirm that it released its store'));
    await open.loop.ended;
    open.wallet.uniffiDestroy();
    open.database.close();
  }

  /** Starts the work that an open wallet does while the app is in front. */
  private run(open: OpenWallet): void {
    open.loop.start();
    if (Date.now() >= open.approvalsDueAt) open.approvals = this.resumeApprovals(open);
  }

  /** The signer's periodic work, such as renewing this app's own certificate. */
  private async resumeApprovals(open: OpenWallet): Promise<void> {
    open.approvalsDueAt = Infinity;
    const done = await withIdentitySecret(this.readPhrase, (identity) => resumeAppApprovals(open, identity)).catch(
      // Not a problem: the device that signs does this work.
      (error) => failureFrom(error) === 'signer-elsewhere',
    );
    open.approvalsDueAt = done ? Date.now() + APPROVALS_INTERVAL_MS : 0;
  }

  /**
   * The homeserver refused the session. Paykit waits for the call that found
   * this out, so the sign-in only gets a place in the queue here.
   */
  private signInAgain(): void {
    if (this.signedInAgain) return;
    this.signedInAgain = true;
    void this.inTurn(async () => {
      if (!getSetUpPubky()) return;
      await signIn(this.readPhrase).catch(() => console.warn('Could not sign in to the homeserver again'));
    });
  }

  /** Runs `action`, shows its failure in the status and keeps it for `retry`. */
  private async attempt(action: () => Promise<void>): Promise<void> {
    this.lastAttempt = () => this.attempt(action);
    try {
      await action();
    } catch (error) {
      this.setState(stateAfter(error));
    }
  }

  private setState(state: PaykitState): void {
    this.status = withPubky(state);
    this.listeners.forEach((listener) => listener());
  }
}

export const paykitService = new PaykitService();

function withPubky(state: PaykitState): PaykitStatus {
  return { ...state, publicKey: getSetUpPubky() };
}

function stateAfter(error: unknown): PaykitState {
  if (error instanceof AccountError) return { state: 'failed', failure: error.failure };
  const failure = failureFrom(error);
  if (failure === 'signer-elsewhere' || failure === 'removed') return { state: failure };
  return { state: 'failed', failure };
}

function failureFrom(error: unknown): EnrolmentFailure {
  return error instanceof EnrolmentError ? error.failure : enrolmentFailureFrom(error);
}

function stateFromFeed(state: FeedState): PaykitState {
  switch (state) {
    case 'online':
    case 'offline':
      return { state: 'ready', connection: state };
    case 'removed':
      return { state };
    default:
      return { state: 'stopped', reason: state };
  }
}

/** Returns whether nothing is left to do for now. */
async function resumeAppApprovals({ host, setup }: OpenWallet, identity: PubkyIdentity): Promise<boolean> {
  const resume = async () => {
    const result = await host.resumeAppApprovals(identity.secret.buffer as ArrayBuffer, grantApprover);
    if (needsRestore(result.periodicWorkError)) throw result.periodicWorkError;
    return result;
  };

  let result;
  try {
    result = await resume();
  } catch (error) {
    if (!needsRestore(error)) throw error;
    await restoreSigner(setup, identity);
    result = await resume();
  }

  const signerId = bytesToHex(new Uint8Array(result.signerId));
  if (signerId !== (await loadSignerId(identity.publicKey))) await saveSignerId(identity.publicKey, signerId);
  return !result.periodicWorkError && result.approvals.every(({ outcome }) => outcome !== AppApprovalOutcome.Pending);
}

function needsRestore(error: unknown): boolean {
  // instanceOf throws for undefined.
  return !!error && WalletError.instanceOf(error) && error.tag === WalletError_Tags.SignerRestoreRequired;
}
