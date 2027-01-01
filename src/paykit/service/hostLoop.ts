// Keeps an open wallet up to date while the app is in front: reads what comes
// in, settles open payments, waits for more, and sends what is queued.
//
// Paykit keeps its "duty" events and the outcomes of payments until the app
// acknowledges them. This version stores neither, so it acknowledges none.
import {
  FeedWake,
  WalletError,
  WalletError_Tags,
  type NativeWalletInterface,
} from '@synonymdev/react-native-paykit';

import { failureFrom } from './paykitErrors';

/** Paykit shortens this to the longest wait that the Dispatch allows. */
const FEED_WAIT_SECONDS = 60;

/** Without news, queued messages are sent again after this long, then after twice as long each time. */
const FIRST_FLUSH_PAUSE_MS = 60_000;
const LONGEST_FLUSH_PAUSE_MS = 60 * 60_000;

/** iOS gives an app about this long after it leaves the front. */
const BACKGROUND_FLUSH_MS = 5_000;

export type StopReason =
  /** Another copy of this app took over, such as one restored on a new phone. */
  | 'other-device'
  /** The phone's clock is too far off to sign. */
  | 'clock-wrong'
  /** The encrypted database failed. */
  | 'storage'
  /** The Dispatch or the identity's signer has to fix something first. */
  | 'account-problem';

/** How the last read went. Only `removed` is final: the loop goes on after all others. */
export type FeedState = 'online' | 'offline' | 'removed' | StopReason;

export type LoopWallet = Pick<NativeWalletInterface, 'receive' | 'resumePayments' | 'flush' | 'feedWait' | 'failedReadPauseMs'>;

export class HostLoop {
  private abort: AbortController | undefined;
  private state: FeedState | undefined;
  /** The feed position at the last flush that a read caused. Undefined after a failed read. */
  private flushedAt: string | undefined;
  private flushPauseMs = FIRST_FLUSH_PAUSE_MS;
  /** On the clock of `performance.now`. */
  private nextFlushAt = 0;
  /** Settles when no call of the loop runs any more. */
  ended: Promise<void> = Promise.resolve();

  /** `hasOpenPayments` says whether a payment still waits for its outcome. `onState` runs when the state changes. */
  constructor(
    private readonly wallet: LoopWallet,
    private readonly hasOpenPayments: () => boolean,
    private readonly onState: (state: FeedState) => void,
  ) {}

  /** Call it when the wallet opens, and when the app returns to the front. */
  start(): void {
    if (this.state === 'removed') return;
    this.stop();
    const abort = new AbortController();
    this.abort = abort;
    // A read that was under way when the loop stopped still runs to its end.
    this.ended = this.ended.then(() => this.run(abort.signal));
  }

  /** Ends the wait for the feed. The wallet stays open. */
  stop(): void {
    this.abort?.abort();
  }

  /** Call it when the app leaves the front. */
  async enterBackground(): Promise<void> {
    this.stop();
    // This ends only our wait: Paykit goes on sending while the app runs.
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), BACKGROUND_FLUSH_MS);
    await this.flush(limit.signal);
    clearTimeout(timer);
  }

  private async run(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    this.flushNow();

    while (!signal.aborted) {
      try {
        await this.readAll(signal);
        await this.waitForFeed(signal);
      } catch (error) {
        if (signal.aborted || isClosed(error)) return;
        const state = feedStateFrom(error);
        this.report(state);
        if (state === 'removed') return;
        // The network may have been away, so the next good read flushes.
        this.flushedAt = undefined;
        await pause(Number(await this.wallet.failedReadPauseMs()), signal);
      }
    }
  }

  private async readAll(signal: AbortSignal): Promise<void> {
    let report;
    do {
      report = await this.wallet.receive();
    } while (report.more && !report.stopped && !signal.aborted);

    if (!signal.aborted) {
      this.report(report.stopped ? 'account-problem' : 'online');
      if (!report.stopped) await this.resumePayments();
    }

    // Reading can queue messages. Without news there is nothing to send, and
    // each flush asks every contact that could not be reached again.
    const position = `${report.generation}:${report.sequence}`;
    if (position !== this.flushedAt) {
      this.flushedAt = position;
      this.flushNow();
    } else {
      this.flushIfDue();
    }
  }

  /**
   * Returns when it is time to read again. Before ReadLater, and before a
   * ReadNow that came early, feedWait has already made the pause that is due.
   */
  private async waitForFeed(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const wake = await this.wallet.feedWait(FEED_WAIT_SECONDS, { signal });
      if (wake !== FeedWake.Quiet) return;
      // A new block brings no news on the feed.
      if (this.paymentsAreOpen()) await this.resumePayments();
      this.flushIfDue();
    }
  }

  /**
   * Paykit asks the payment method about each open payment, and sends the proof
   * of one that is settled. It repeats no payment before the feed was read to its
   * end. Like a read, this runs to its end when the loop stops.
   */
  private async resumePayments(): Promise<void> {
    // The next one tries again. If the wallet was closed, the loop's next call says so.
    await this.wallet.resumePayments().catch(() => {});
  }

  private paymentsAreOpen(): boolean {
    try {
      return this.hasOpenPayments();
    } catch {
      // The database failed or was closed. Paykit uses the same one, and reports it.
      return false;
    }
  }

  private flushNow(nextPauseMs = FIRST_FLUSH_PAUSE_MS): void {
    this.flushPauseMs = nextPauseMs;
    this.nextFlushAt = performance.now() + nextPauseMs;
    // Not awaited: a contact that does not answer can hold it for a minute.
    void this.flush();
  }

  private flushIfDue(): void {
    if (performance.now() < this.nextFlushAt) return;
    this.flushNow(Math.min(this.flushPauseMs * 2, LONGEST_FLUSH_PAUSE_MS));
  }

  /** A message that could not be sent stays queued for the next flush. */
  private async flush(signal?: AbortSignal): Promise<void> {
    await this.wallet.flush(signal && { signal }).catch(() => {});
  }

  private report(state: FeedState): void {
    if (state === this.state) return;
    this.state = state;
    this.onState(state);
  }
}

function isClosed(error: unknown): boolean {
  return WalletError.instanceOf(error) && error.tag === WalletError_Tags.Closed;
}

function feedStateFrom(error: unknown): FeedState {
  if (WalletError.instanceOf(error) && error.tag === WalletError_Tags.Recovery) {
    return error.inner.failure.code() === 'paused' ? 'other-device' : 'account-problem';
  }
  const failure = failureFrom(error);
  switch (failure) {
    case 'try-again':
      return 'offline';
    case 'removed':
    case 'clock-wrong':
    case 'storage':
      return failure;
    default:
      return 'account-problem';
  }
}

/** Waits `ms`, or until `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener('abort', end);
  });
}
