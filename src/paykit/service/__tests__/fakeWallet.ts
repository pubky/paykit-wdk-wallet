// An open Paykit wallet whose feed the test controls. Like the real one, it
// answers Closed after shutdown or leaveDispatch, and ends a feedWait only on
// an abort or on leaveDispatch.
import {
  LeaveOutcome,
  WalletError,
  type FeedWake,
  type PaymentEntry,
  type PaymentStage,
  type WalletFailureInterface,
  type WalletReceiveReport,
} from '@synonymdev/react-native-paykit';

type AsyncOptions = { signal: AbortSignal };

/** Paykit's own WalletFailure exists only in native code. */
export const failure = (code: string) => ({ failure: { code: () => code } as WalletFailureInterface });

export const report = (fields: Partial<WalletReceiveReport> = {}) =>
  ({ generation: 1n, sequence: 1n, more: false, stopped: false, events: [], ...fields }) as WalletReceiveReport;

export class FakeWallet {
  /** The names of the calls, in order. */
  readonly calls: string[] = [];
  /** What the next receives answer. After these, nothing is new. */
  readonly reads: (WalletReceiveReport | Error | Promise<WalletReceiveReport>)[] = [];
  /** The stage of each payment that the wallet knows. Its place here is its attempt ID. */
  stages: PaymentStage[] = [];
  private lastRead = report();
  private closed = false;
  private endWait: { resolve: (wake: FeedWake) => void; reject: (error: Error) => void } | undefined;

  /** Runs on shutdown, before it answers. */
  onShutdown: () => Promise<void> = async () => {};

  get isWaiting(): boolean {
    return this.endWait !== undefined;
  }

  /** Ends the feedWait that is under way. */
  wake(wake: FeedWake): void {
    this.endWait?.resolve(wake);
  }

  count(call: string): number {
    return this.calls.filter((name) => name === call).length;
  }

  receive = jest.fn(async () => {
    this.begin('receive');
    const next = await (this.reads.shift() ?? { ...this.lastRead, more: false, stopped: false });
    if (next instanceof Error) throw next;
    this.lastRead = next;
    return next;
  });

  payments = jest.fn(async () => {
    this.begin('payments');
    return this.stages.map((stage, index) => ({ attemptId: String(index), stage }) as PaymentEntry);
  });

  resumePayments = jest.fn(async () => {
    this.begin('resumePayments');
    return [];
  });

  flush = jest.fn(async (_options?: AsyncOptions) => this.begin('flush'));

  feedWait = jest.fn(async (_seconds: number, options?: AsyncOptions) => {
    if (options?.signal.aborted) throw new Error('A Rust future was aborted');
    this.begin('feedWait');
    try {
      return await new Promise<FeedWake>((resolve, reject) => {
        this.endWait = { resolve, reject };
        options?.signal.addEventListener('abort', () => reject(new Error('A Rust future was aborted')));
      });
    } finally {
      this.endWait = undefined;
    }
  });

  failedReadPauseMs = jest.fn(async () => 1_000n);

  acknowledgeEvents = jest.fn(async () => {});

  leaveDispatch = jest.fn(async (_limitMs: bigint) => {
    this.begin('leaveDispatch');
    this.closed = true;
    this.endWait?.reject(new WalletError.Closed());
    return LeaveOutcome.Left;
  });

  shutdown = jest.fn(async () => {
    this.calls.push('shutdown');
    this.closed = true;
    await this.onShutdown();
  });

  uniffiDestroy = jest.fn(() => void this.calls.push('uniffiDestroy'));

  private begin(call: string): void {
    this.calls.push(call);
    if (this.closed) throw new WalletError.Closed();
  }
}
