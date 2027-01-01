// Keeps an open wallet up to date while the app is in front: reads what comes
// in, acts on it, settles open payments, waits for more, and sends what is queued.
//
// Paykit keeps its "duty" events until the app acknowledges them. The app stores
// none: what it shows comes from Paykit's own lists. So it acknowledges them as
// soon as it has stored what follows from those lists.
import {
  DeliveryEvent_Tags,
  FeedWake,
  PaymentStage,
  ReconciliationFinish_Tags,
  WalletError,
  WalletError_Tags,
  WalletEventData_Tags,
  type NativeWalletInterface,
  type WalletEvent,
} from '@synonymdev/react-native-paykit';

import { failureFrom, logPaykitError } from './paykitErrors';

/** Paykit shortens this to the longest wait that the Dispatch allows, which is 25 seconds now. */
const FEED_WAIT_SECONDS = 60;

/** Without news, queued messages are sent again after this long, then after twice as long each time. */
const FIRST_FLUSH_PAUSE_MS = 60_000;
const LONGEST_FLUSH_PAUSE_MS = 60 * 60_000;

/**
 * An open payment, and one to us that cannot be confirmed yet, is looked up again
 * after this long, then after twice as long each time. A new one starts this
 * again. The loop checks this only between waits for the feed, so a pause can be
 * one wait longer: on a quiet feed the first takes about 50 seconds.
 */
const FIRST_PAYMENT_PAUSE_MS = 30_000;
const LONGEST_PAYMENT_PAUSE_MS = 10 * 60_000;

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

export type LoopWallet = Pick<
  NativeWalletInterface,
  | 'receive'
  | 'finishReconciliation'
  | 'unacknowledgedEvents'
  | 'acknowledgeEvents'
  | 'payments'
  | 'resumePayments'
  | 'flush'
  | 'feedWait'
  | 'failedReadPauseMs'
>;

/** What the app does with what came in. Each one can be repeated at any time. */
export type HostDuties = {
  /** `wholeRead` is false while Paykit still holds messages of ours back. */
  matchOrders(wholeRead: boolean): Promise<void>;
  /** `waits` says that a payment to us still waits for a confirmation, and `unchecked` that one was never looked at. */
  credit(): Promise<{ waits: boolean; unchecked: boolean; changed: boolean }>;
  /** This and `takeOutcomes` answer whether they changed something that the screens show. */
  syncContacts(): Promise<boolean>;
  takeOutcomes(): Promise<boolean>;
  /** Brings the screens up to date. */
  refresh(): Promise<void>;
};

export class HostLoop {
  private abort: AbortController | undefined;
  private state: FeedState | undefined;
  /** The feed position at the last flush that a read caused. Undefined after a failed read. */
  private flushedAt: string | undefined;
  private readonly flushPause = new GrowingPause(FIRST_FLUSH_PAUSE_MS, LONGEST_FLUSH_PAUSE_MS);
  /** Resume after the next whole read, also when no payment is known to be open. */
  private resumeOwed = true;
  private readonly resumePause = new GrowingPause(FIRST_PAYMENT_PAUSE_MS, LONGEST_PAYMENT_PAUSE_MS);
  /** The attempt IDs of the payments that were open at the last check. */
  private openPayments: string[] = [];
  private resumeAsked = false;
  private creditsWait = false;
  /** One pass checks only a few payments to us. This says that some had no turn yet. */
  private creditsUnchecked = false;
  private readonly creditPause = new GrowingPause(FIRST_PAYMENT_PAUSE_MS, LONGEST_PAYMENT_PAUSE_MS);
  /** Whether a flush has ended since the last syncContacts. It may have reached a contact. */
  private hasFlushed = false;
  /** Whether something has changed since the last refresh. */
  private refreshOwed = false;
  /** Settles when no call of the loop runs any more. */
  ended: Promise<void> = Promise.resolve();

  /**
   * `onState` runs when the state changes. `backUpSoon` only asks for a backup.
   * It gets the feed position after a read, which can move that without any event.
   */
  constructor(
    private readonly wallet: LoopWallet,
    private readonly duties: HostDuties,
    private readonly onState: (state: FeedState) => void,
    private readonly backUpSoon: (feedPosition?: string) => void,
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

  /** Resumes open payments when the current wait for the feed ends, which takes 25 seconds at most. */
  resumeSoon(): void {
    this.resumeAsked = true;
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
    this.resumeOwed = true;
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
        // The network may have been away, so the next good read resumes and flushes.
        this.resumeOwed = true;
        this.flushedAt = undefined;
        await pause(Number(await this.wallet.failedReadPauseMs()), signal);
      }
    }
  }

  private async readAll(signal: AbortSignal): Promise<void> {
    let report;
    let heldBack = false;
    let hasQueued = false;
    do {
      report = await this.wallet.receive();
      heldBack ||= report.events.some(isKeptBatchesWaiting);
    } while (report.more && !report.stopped && !signal.aborted);

    const position = `${report.generation}:${report.sequence}`;
    if (!signal.aborted) {
      this.report(report.stopped ? 'account-problem' : 'online');
      if (!report.stopped) {
        hasQueued = await this.doDuties(heldBack);
        this.backUpSoon(position);
      }
    }

    // Reading can queue messages. Without news there is nothing to send, and
    // each flush asks every contact that could not be reached again.
    if (hasQueued || position !== this.flushedAt) {
      this.flushedAt = position;
      this.flushNow();
    } else {
      this.flushIfDue();
    }
  }

  /**
   * What is due after each whole read. Like the read, it runs to its end when the
   * loop stops. True if it queued messages that only a flush sends.
   */
  private async doDuties(heldBack: boolean): Promise<boolean> {
    let hasFinished = false;
    await this.attempt(async () => {
      const finish = await this.wallet.finishReconciliation();
      // Without a report there was nothing to finish.
      hasFinished = finish.tag === ReconciliationFinish_Tags.Done && finish.inner.report !== undefined;
    });
    // Before the duties: what comes in during them is not acknowledged this time.
    let events: WalletEvent[] = [];
    await this.attempt(async () => {
      events = await this.wallet.unacknowledgedEvents();
    });

    const hasMatched = await this.attempt(() => this.duties.matchOrders(!heldBack));
    // What the read brought shows now, because the next steps can take long.
    await this.refresh();
    // Nothing is acknowledged before each payment to us was checked once.
    const hasCredited = (await this.credit()) && !this.creditsUnchecked;
    // The read may have brought a new payment, so start with the short pause.
    this.creditPause.restart();
    const hasSynced = await this.syncContacts();
    const resumed = await this.resumeIfDue({ afterWholeRead: true });
    const hasTaken = await this.takeOutcomes();
    if (this.refreshOwed) await this.refresh();

    const lastEvent = events.at(-1)?.id;
    if (lastEvent && hasMatched && hasCredited && hasSynced && hasTaken) {
      await this.attempt(() => this.wallet.acknowledgeEvents(lastEvent));
    }
    return hasFinished || resumed;
  }

  /** True if `duty` worked. One that failed is due again after the next read, and does not stop the others. */
  private async attempt(duty: () => Promise<void>): Promise<boolean> {
    try {
      await duty();
      return true;
    } catch (error) {
      // If the wallet was closed, the loop's next call says so.
      if (!isClosed(error)) logPaykitError(error);
      // It may have done a part of its work.
      this.refreshOwed = true;
      return false;
    }
  }

  private credit(): Promise<boolean> {
    return this.attempt(async () => {
      // Stays true if this fails.
      this.creditsWait = true;
      const { waits, unchecked, changed } = await this.duties.credit();
      this.creditsWait = waits;
      this.creditsUnchecked = unchecked;
      this.refreshOwed ||= changed;
    });
  }

  private syncContacts(): Promise<boolean> {
    this.hasFlushed = false;
    return this.attempt(async () => {
      const changed = await this.duties.syncContacts();
      this.refreshOwed ||= changed;
    });
  }

  private takeOutcomes(): Promise<boolean> {
    return this.attempt(async () => {
      const changed = await this.duties.takeOutcomes();
      this.refreshOwed ||= changed;
    });
  }

  private refresh(): Promise<boolean> {
    this.refreshOwed = false;
    return this.attempt(() => this.duties.refresh());
  }

  /**
   * Returns when it is time to read again. Before ReadLater, and before a
   * ReadNow that came early, feedWait has already made the pause that is due.
   */
  private async waitForFeed(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const wake = await this.wallet.feedWait(FEED_WAIT_SECONDS, { signal });
      if (wake !== FeedWake.Quiet) return;
      await this.doQuietDuties();
    }
  }

  /** A new block, and a contact that took our message, bring no news on the feed. */
  private async doQuietDuties(): Promise<void> {
    const resumed = await this.resumeIfDue();
    if (resumed) await this.takeOutcomes();

    if (this.creditsUnchecked) {
      await this.credit();
      this.creditPause.restart();
    } else if (this.creditsWait && this.creditPause.isOver()) {
      await this.credit();
      this.creditPause.grow();
    }

    if (this.hasFlushed) await this.syncContacts();

    if (this.refreshOwed) {
      await this.refresh();
      this.backUpSoon();
    }
    if (resumed) this.flushNow();
    else this.flushIfDue();
  }

  /**
   * Paykit asks the payment method about each open payment, and sends the proof
   * of one that is settled. It repeats no payment before the feed was read to its
   * end. Like a read, this runs to its end when the loop stops. It sends no
   * message that was queued before, so flush after it.
   */
  private async resume(): Promise<void> {
    this.resumeOwed = false;
    this.resumeAsked = false;
    this.refreshOwed = true;
    // The next one tries again. If the wallet was closed, the loop's next call says so.
    await this.wallet.resumePayments().catch(() => {});
  }

  /** Each resume goes through every payment that Paykit keeps, so only while one is open. True if it resumed. */
  private async resumeIfDue({ afterWholeRead = false } = {}): Promise<boolean> {
    if (this.resumeOwed && !afterWholeRead) return false;
    if (this.resumeOwed || this.resumeAsked) {
      await this.resume();
      this.resumePause.restart();
      return true;
    }
    if (!(this.resumePause.isOver() || this.resumePause.hasGrown())) return false;
    const before = this.openPayments;
    this.openPayments = await this.findOpenPayments();
    // A payment that stays open for ever must not slow down a new one.
    const hasNew = this.openPayments.some((id) => !before.includes(id));
    if (hasNew && this.resumePause.hasGrown()) this.resumePause.restart();
    if (!this.resumePause.isOver()) return false;
    if (this.openPayments.length > 0) {
      await this.resume();
      this.resumePause.grow();
      return true;
    }
    this.resumePause.restart();
    return false;
  }

  private async findOpenPayments(): Promise<string[]> {
    // If the database failed or was closed, the loop's next call says so.
    const payments = await this.wallet.payments().catch(() => []);
    return payments
      .filter(({ stage }) => stage !== PaymentStage.Finished && stage !== PaymentStage.Abandoned)
      .map(({ attemptId }) => attemptId);
  }

  // Neither waits for the flush: a contact that does not answer can hold it for a minute.
  private flushNow(): void {
    this.flushPause.restart();
    void this.flush();
  }

  private flushIfDue(): void {
    if (!this.flushPause.isOver()) return;
    this.flushPause.grow();
    void this.flush();
  }

  /** A message that could not be sent stays queued for the next flush. */
  private async flush(signal?: AbortSignal): Promise<void> {
    try {
      await this.wallet.flush(signal && { signal });
      this.hasFlushed = true;
    } catch {
      // The next flush tries again.
    }
  }

  private report(state: FeedState): void {
    if (state === this.state) return;
    this.state = state;
    this.onState(state);
  }
}

/** A pause that can double each time, up to `longestMs`. It is over until it first starts. */
class GrowingPause {
  private ms: number;
  /** On the clock of `performance.now`. */
  private endsAt = 0;

  constructor(
    private readonly firstMs: number,
    private readonly longestMs: number,
  ) {
    this.ms = firstMs;
  }

  isOver(): boolean {
    return performance.now() >= this.endsAt;
  }

  hasGrown(): boolean {
    return this.ms > this.firstMs;
  }

  /** Starts again with the first length. */
  restart(): void {
    this.start(this.firstMs);
  }

  /** Starts again, twice as long as the last time. */
  grow(): void {
    this.start(Math.min(this.ms * 2, this.longestMs));
  }

  private start(ms: number): void {
    this.ms = ms;
    this.endsAt = performance.now() + ms;
  }
}

/** Paykit still holds back what it could not send, such as a request of ours. */
function isKeptBatchesWaiting({ data }: WalletEvent): boolean {
  return data.tag === WalletEventData_Tags.Delivery && data.inner.event.tag === DeliveryEvent_Tags.KeptBatchesWaiting;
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
