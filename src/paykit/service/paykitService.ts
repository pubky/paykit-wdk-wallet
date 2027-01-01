// The one Paykit wallet of this app: sets it up, opens it, keeps it running
// and closes it again.
//
// Two open wallets on one database would damage each other, so everything that
// opens or closes one goes through `inTurn`. Never call this service, or the
// wallet, from inside a callback that Paykit waits for: both would hang.
import { signIn, signInAs, signOut, signUp } from '../../pubky/account';
import { AccountError, type AccountFailure } from '../../pubky/accountErrors';
import { configurePubkyClient } from '../../pubky/client';
import { withIdentitySecret } from '../../pubky/identity';
import { deleteSession, loadSession } from '../../pubky/sessionStorage';
import { clearSetUpPubky, getSetUpPubky, saveSetUpPubky } from '../../settings/appSettings';
import { createSerialQueue } from '../homeserver';
import { deleteWalletDatabase } from '../store';
import type { FeedState, StopReason } from './hostLoop';
import { OpenWallet } from './openWallet';
import { failureFrom, withPaykitErrors, type PaykitFailure } from './paykitErrors';
import { deleteSignerId } from './signerIdStorage';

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
  | { state: 'failed'; failure: AccountFailure | Exclude<PaykitFailure, 'signer-elsewhere' | 'removed'> };

/** `publicKey` is the pubky that is signed in on this phone. */
export type PaykitStatus = PaykitState & { publicKey?: string };

/** With an invite code this makes an account. Without one it signs in to an existing account. */
export type SetUpRequest = { code: string } | { signIn: true };

type ReadPhrase = () => Promise<string>;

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
    this.open?.run();
  }

  /** The wallet stays open. */
  enterBackground(): void {
    this.inForeground = false;
    this.open?.enterBackground();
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
      if (!(await loadSession(identity.publicKey))) await signInAs(identity);
      this.open = await withPaykitErrors(() =>
        OpenWallet.open(identity, {
          asNewApp,
          takeOver,
          readPhrase: () => this.readPhrase(),
          onFeedState: (state) => this.setState(stateFromFeed(state)),
          onSessionRejected: () => this.signInAgain(),
        }),
      );
      this.setState({ state: 'ready', connection: 'connecting' });
      if (this.inForeground) this.open.run();
    });
  }

  private async closeWallet(options?: { leave: boolean }): Promise<void> {
    const { open } = this;
    this.open = undefined;
    await open?.close(options);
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
