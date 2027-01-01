// The one Paykit wallet of this app: sets it up, opens it, keeps it running
// and closes it again.
//
// Two open wallets on one database would damage each other, so everything that
// opens or closes one goes through `inTurn`. Never call this service, or the
// wallet, from inside a callback that Paykit waits for: both would hang.
import { signIn, signInAs, signOut, signUp } from '../../pubky/account';
import { AccountError, type AccountFailure } from '../../pubky/accountErrors';
import { configurePubkyClient } from '../../pubky/client';
import { withIdentitySecret, type PubkyIdentity } from '../../pubky/identity';
import { deleteSession, loadSession } from '../../pubky/sessionStorage';
import { createSerialQueue } from '../../serialQueue';
import { clearSetUpPubky, getSetUpPubky, saveSetUpPubky } from '../../settings/appSettings';
import { deleteWalletDatabase } from '../store';
import { backupFailureFrom, type BackupFailure, type BackupStatus } from './backupKeeper';
import type { FeedState, StopReason } from './hostLoop';
import { OpenWallet, type PendingRequests } from './openWallet';
import { failureFrom, logPaykitError, UnusableBackupError, withPaykitErrors, type PaykitFailure } from './paykitErrors';
import type { People } from './people';
import { deleteSignerId } from './signerIdStorage';

export type PaykitState =
  | { state: 'not-set-up' }
  | { state: 'working'; step: 'signing-in' | 'connecting' | 'restoring' | 'signing-out' }
  | { state: 'ready'; connection: 'connecting' | 'online' | 'offline' }
  /** Another app or device signs for the identity. Only the user may change that. */
  | { state: 'signer-elsewhere' }
  /** The user removed this app from the identity. A retry restores another app from the backup, or makes a new one. */
  | { state: 'removed' }
  /** The wallet is open but does nothing until the reason is gone. It goes on by itself then. */
  | { state: 'stopped'; reason: StopReason }
  | {
      state: 'failed';
      failure: Exclude<ConnectFailure, 'signer-elsewhere' | 'removed'>;
      /** With `backup-unusable`: the SHA-256 of the file that `startOver` gives up. */
      unusableFile?: string;
    };

export type ConnectFailure = AccountFailure | PaykitFailure;

/** `publicKey` is the pubky that is signed in on this phone, until a sign-out has finished. */
export type PaykitStatus = PaykitState & { publicKey?: string };

/** With an invite code this makes an account. Without one it signs in to an existing account. */
export type SetUpRequest = { code: string } | { signIn: true };

type ReadPhrase = () => Promise<string>;

/** The shortest time between two sign-ins after a refused session, so that they never become a loop. */
const SIGN_IN_PAUSE_MS = 60_000;

const NO_BACKUP: BackupStatus = { failing: false };
const NOTHING_PENDING: PendingRequests = { newApp: false, takeOver: false };

export class PaykitService {
  private status = this.withPubky(getSetUpPubky() ? { state: 'working', step: 'connecting' } : { state: 'not-set-up' });
  private backupStatus = NO_BACKUP;
  private readonly listeners = new Set<() => void>();
  private readonly inTurn = createSerialQueue();

  private readPhrase: ReadPhrase = () => Promise.reject(new Error('Call start first'));
  private started = false;
  private inForeground = true;
  private signInQueued = false;
  /** On the clock of `performance.now`, which does not jump when the phone's clock is corrected. */
  private nextSignInAt = 0;
  private open: OpenWallet | undefined;
  /** The pubky of a sign-out that has not finished. */
  private signingOut: string | undefined;
  /** What `retry` runs. */
  private lastAttempt: () => Promise<void> = async () => {};
  private pending = { ...NOTHING_PENDING };

  readonly getSnapshot = (): PaykitStatus => this.status;

  /** How the backups go since the app started. */
  readonly getBackupStatus = (): BackupStatus => this.backupStatus;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /**
   * Contacts, requests and payments, while the wallet is open. Its calls do not
   * go through `inTurn`: a slow payment would block a sign-out. A call that the
   * closing wallet cuts off ends as if the app had stopped.
   */
  get people(): People | undefined {
    return this.open?.people;
  }

  /** Opens the wallet at launch, if Pubky is set up. Later calls only replace `readPhrase`. */
  async start(readPhrase: ReadPhrase): Promise<void> {
    this.readPhrase = readPhrase;
    if (this.started) return;
    this.started = true;
    await this.inTurn(async () => {
      if (getSetUpPubky()) return this.attempt(() => this.connect());
      // A sign-out that the app did not survive, or a reinstall on iOS, can leave a session.
      await deleteSession().catch(() => console.warn('Could not delete the old Pubky session'));
      // From a forgetIdentity that failed before this.
      if (this.status.state === 'failed') this.setState({ state: 'not-set-up' });
    });
  }

  /** Signs the wallet's identity up or in, then connects Paykit. Failures go to the status. */
  setUp(request: SetUpRequest): Promise<void> {
    return this.inTurn(async () => {
      if (this.publicKey()) return;
      await this.attempt(async () => {
        this.setState({ state: 'working', step: 'signing-in' });
        const session =
          'code' in request ? await signUp(this.readPhrase, request.code) : await signIn(this.readPhrase);
        saveSetUpPubky(session.publicKey);
        this.nextSignInAt = 0;
        // What was asked for before a sign-out does not count any more.
        this.pending = { ...NOTHING_PENDING };
        // An attempt of its own, so that a retry does not use the code again.
        await this.attempt(() => this.connect());
      });
    });
  }

  /** Call this only when the user asks for it. After `backup-unusable` it only looks at the backup again. */
  retry(): Promise<void> {
    return this.inTurn(async () => {
      const { status } = this;
      if (status.state === 'ready') return;
      const failure = status.state === 'failed' ? status.failure : undefined;
      if (status.state === 'removed' || failure === 'start-over') this.pending.newApp = 'if-no-backup';
      await this.lastAttempt();
    });
  }

  /**
   * After `backup-unusable`: sets up a new app, which replaces that backup. Call
   * this only when the user has confirmed it. A backup that took its place
   * meanwhile is restored instead.
   */
  startOver(): Promise<void> {
    return this.inTurn(async () => {
      const { status } = this;
      if (status.state !== 'failed' || !status.unusableFile) return;
      this.pending.newApp = { fileHash: status.unusableFile };
      await this.lastAttempt();
    });
  }

  /** Makes this phone the signer. Call this only when the user asks for it. */
  takeOverSigning(): Promise<void> {
    return this.inTurn(async () => {
      if (this.status.state !== 'signer-elsewhere') return;
      this.pending.takeOver = true;
      await this.attempt(() => this.connect());
    });
  }

  /**
   * Goes on with Paykit on this phone after another one took over. That one
   * pauses then. Call this only when the user asks for it. Answers why it
   * failed. This phone then stays paused and loses nothing, but it can have
   * the contacts and payments of the backup already.
   */
  useThisPhone(): Promise<ConnectFailure | undefined> {
    return this.inTurn(async () => {
      if (this.status.state !== 'stopped' || this.status.reason !== 'other-device') return undefined;
      try {
        await this.connect({ takeBack: true });
        return undefined;
      } catch (error) {
        await this.attempt(() => this.connect());
        return connectFailureFrom(error);
      }
    });
  }

  /**
   * Makes a last backup, then deletes what Paykit and Pubky keep on this phone.
   * Signing in again brings it back from the backup.
   *
   * Answers why there is no such backup, and then does nothing. Ask the user
   * then whether to sign out all the same. That also works offline, but loses
   * what is new since the backup before.
   */
  signOut({ withoutBackup = false } = {}): Promise<BackupFailure | undefined> {
    return this.inTurn(async () => {
      const publicKey = this.publicKey();
      // A sign-out that has not finished has made its backup.
      if (publicKey && !this.signingOut && !withoutBackup) {
        const failure = await this.makeLastBackup();
        if (failure) return failure;
      }
      await this.attempt(async () => {
        // First, so that a launch after a crash in here does not connect again.
        // That launch deletes the session. The next set-up can use the database.
        this.signingOut = publicKey;
        clearSetUpPubky();
        this.setState({ state: 'working', step: 'signing-out' });
        await this.closeWallet();
        if (publicKey) await signOut(publicKey);
        await deleteWalletDatabase();
        this.signingOut = undefined;
        this.setState({ state: 'not-set-up' });
      });
      return undefined;
    });
  }

  /**
   * Deletes everything that Pubky and Paykit keep on this phone, after a last
   * backup if that works. Call it before the recovery phrase is replaced, and
   * keep the phrase if this throws.
   */
  forgetIdentity(): Promise<void> {
    return this.inTurn(async () => {
      try {
        await this.makeLastBackup();
        await this.closeWallet();
        await deleteWalletDatabase();
        await deleteSession();
        await deleteSignerId();
        clearSetUpPubky();
        this.signingOut = undefined;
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
    this.open?.run();
  }

  /** The wallet stays open. */
  enterBackground(): void {
    this.inForeground = false;
    this.open?.enterBackground();
  }

  /** Opens the wallet, and enrols it first if that is not finished. `takeBack` is for `useThisPhone` only. */
  private async connect({ takeBack = false } = {}): Promise<void> {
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
      if (!(await loadSession(identity.publicKey))) await signInAs(identity);
      this.open = await this.openWallet(identity, takeBack);
      this.setState({ state: 'ready', connection: 'connecting' });
      if (this.inForeground) this.open.run();
      this.open.checkSession(identity.publicKey);
    });
  }

  /** If this fails and the homeserver refused the session, signs in and tries once more. */
  private async openWallet(identity: PubkyIdentity, takeBack: boolean): Promise<OpenWallet> {
    let sessionRejected = false;
    const open = () =>
      withPaykitErrors(() =>
        OpenWallet.open(identity, {
          pending: this.pending,
          takeBack,
          readPhrase: () => this.readPhrase(),
          onRestoring: () => this.setState({ state: 'working', step: 'restoring' }),
          onFeedState: (state) => this.setState(stateFromFeed(state)),
          onBackupStatus: (status) => this.setBackupStatus({ ...this.backupStatus, ...status }),
          onSessionRejected: () => {
            if (this.open) this.signInAgain();
            else sessionRejected = true;
          },
        }),
      );

    try {
      const wallet = await open();
      if (sessionRejected) this.signInAgain();
      return wallet;
    } catch (error) {
      if (!sessionRejected) throw error;
      await signInAs(identity);
      return open();
    }
  }

  private async closeWallet(): Promise<void> {
    const { open } = this;
    this.open = undefined;
    await open?.close();
  }

  /** Answers why it failed. Without an open wallet there is nobody to make it. */
  private async makeLastBackup(): Promise<BackupFailure | undefined> {
    if (!this.open) return 'failed';
    try {
      await this.open.makeLastBackup();
      return undefined;
    } catch (error) {
      logPaykitError(error);
      return backupFailureFrom(error);
    }
  }

  /**
   * The homeserver refused the session, or the user moved to another one.
   * Paykit can wait for the call that found this out, so the sign-in only gets
   * a place in the queue here.
   */
  private signInAgain(): void {
    if (this.signInQueued || performance.now() < this.nextSignInAt) return;
    this.signInQueued = true;
    void this.inTurn(async () => {
      if (getSetUpPubky()) {
        await signIn(this.readPhrase).catch(() => console.warn('Could not sign in to the homeserver again'));
        this.nextSignInAt = performance.now() + SIGN_IN_PAUSE_MS;
      }
      this.signInQueued = false;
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
    this.status = this.withPubky(state);
    // The next set-up can be another identity's.
    if (state.state === 'not-set-up') this.backupStatus = NO_BACKUP;
    this.listeners.forEach((listener) => listener());
  }

  private setBackupStatus(status: BackupStatus): void {
    this.backupStatus = status;
    this.listeners.forEach((listener) => listener());
  }

  private withPubky(state: PaykitState): PaykitStatus {
    return { ...state, publicKey: this.publicKey() };
  }

  private publicKey(): string | undefined {
    return getSetUpPubky() ?? this.signingOut;
  }
}

export const paykitService = new PaykitService();

function connectFailureFrom(error: unknown): ConnectFailure {
  return error instanceof AccountError ? error.failure : failureFrom(error);
}

function stateAfter(error: unknown): PaykitState {
  const failure = connectFailureFrom(error);
  if (failure === 'signer-elsewhere' || failure === 'removed') return { state: failure };
  return { state: 'failed', failure, unusableFile: error instanceof UnusableBackupError ? error.fileHash : undefined };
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
