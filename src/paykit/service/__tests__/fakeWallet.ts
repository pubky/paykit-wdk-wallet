// An open Paykit wallet whose feed the test controls. Like the real one, it
// answers Closed after shutdown, and ends a feedWait only on an abort.
//
// Contacts, lists, requests and payments are kept in memory. The test fills in
// what the other side did. To make one call fail, use the mock itself:
// `wallet.keepPeer.mockRejectedValueOnce(new WalletError.RetryLater(failure('transport')))`.
import {
  KeptPeer,
  ListCall_Tags,
  MessageDelivery,
  OneTimeRequestStatus,
  PayeeStatus,
  PaymentDecision,
  PaymentOutcome,
  ReconciliationFinish,
  StoppedBy,
  WalletError,
  type Amount,
  type ConfirmedResolution,
  type DoubtfulAttemptInterface,
  type DoubtfulPayment,
  type FeedWake,
  type ListAnswer,
  type ListCall,
  type NativeWalletInterface,
  type OneTimeRequest,
  type PayeeRequest,
  type PaymentEntry,
  type PaymentOptions,
  type PaymentRefusalInterface,
  type PaymentResult,
  type PaymentStage,
  type PeerAnswer,
  type PrivateListEndpoint,
  type ReceiptDetails,
  type RefusalKind,
  type RequestDraft,
  type RequestId,
  type SentRequest,
  type ShownDestination,
  type WalletEvent,
  type WalletFailureInterface,
  type WalletNotice,
  type WalletReconciliation,
  type WalletReceiveReport,
} from '@synonymdev/react-native-paykit';

import { toBuffer, toHex } from '../bytes';

type AsyncOptions = { signal: AbortSignal };

/** Paykit's own WalletFailure exists only in native code. */
export const failure = (code: string, details: { keptBatch?: ArrayBuffer; refusal?: PaymentRefusalInterface } = {}) => ({
  failure: {
    code: () => code,
    keptBatch: () => details.keptBatch,
    refusal: () => details.refusal,
  } as WalletFailureInterface,
});

/** So does its PaymentRefusal. */
export const refusal = (kind: RefusalKind): PaymentRefusalInterface => ({
  kind: () => kind,
  reason: () => 'private text',
  attemptedFailure: () => undefined,
});

/** 32 bytes that differ for each number: a pubky's key, a hash or a record. */
export const bytes32 = (number: number): ArrayBuffer => toBuffer(number.toString(16).padStart(64, '0'));

export const report = (fields: Partial<WalletReceiveReport> = {}) =>
  ({ generation: 1n, sequence: 1n, more: false, stopped: false, events: [], ...fields }) as WalletReceiveReport;

/** What Paykit keeps of a request that this wallet sent, or of a payment to it without one. */
export const payeeRequest = (fields: Partial<PayeeRequest>) =>
  ({ status: PayeeStatus.Requested, divergent: false, recurring: false, periods: [], ...fields }) as PayeeRequest;

/** A request that this wallet received. */
export const receivedRequest = (fields: Partial<OneTimeRequest>) =>
  ({ status: OneTimeRequestStatus.Open, manualOnly: false, divergent: false, ...fields }) as OneTimeRequest;

/** What a payment call answers: it reports most errors here, and throws few. */
export const paymentResult = (answer: PaymentOutcome | WalletError): PaymentResult => ({
  decision: WalletError.instanceOf(answer)
    ? new PaymentDecision.Error({ error: answer })
    : new PaymentDecision.Outcome({ outcome: answer }),
  publicFailures: [],
});

type PeopleCalls = Pick<
  NativeWalletInterface,
  | 'keptPeer'
  | 'keepPeer'
  | 'removePeers'
  | 'queueLists'
  | 'withdrawListFrom'
  | 'messageDelivery'
  | 'sendRequest'
  | 'cancelSentRequest'
  | 'payeeActivity'
  | 'confirmPayment'
  | 'notices'
  | 'requests'
  | 'rejectRequest'
  | 'requestDestinationPreview'
  | 'contactDestinationPreview'
  | 'payRequest'
  | 'payWithoutRequest'
  | 'payments'
  | 'paymentOutcomes'
  | 'acknowledgePaymentOutcome'
  | 'finishReconciliation'
  | 'unacknowledgedEvents'
  | 'acknowledgeEvents'
  | 'backup'
  | 'reconcile'
  | 'resolveConfirmedAttempt'
>;

export class FakeWallet implements PeopleCalls {
  /** The names of the calls, in order. */
  readonly calls: string[] = [];
  /** What the next receives answer. After these, nothing is new. */
  readonly reads: (WalletReceiveReport | Error | Promise<WalletReceiveReport>)[] = [];
  /** The stage of each payment that the wallet knows. Its place here is its attempt ID. */
  stages: PaymentStage[] = [];
  /** More payments that the wallet knows, in full. */
  readonly entries: PaymentEntry[] = [];

  /** Pubkys as hex. */
  readonly kept = new Set<string>();
  readonly blocked = new Set<string>();
  /** The list that each contact has now, by pubky as hex. */
  readonly lists = new Map<string, { msgId: string; endpoints: PrivateListEndpoint[] }>();
  /** By message ID. Every message starts as Queued. */
  readonly deliveries = new Map<string, MessageDelivery>();
  /** What payeeActivity lists. */
  readonly activity: PayeeRequest[] = [];
  /** What requests lists. */
  readonly received: OneTimeRequest[] = [];
  /** What both previews answer. */
  destinations: ShownDestination[] = [];
  readonly outcomes: PaymentOutcome[] = [];
  readonly events: WalletEvent[] = [];
  doubtful: DoubtfulPayment[] = [];
  /** What the user said about doubtful attempts, by attempt ID. */
  readonly resolutions = new Map<string, ConfirmedResolution>();
  readonly noticeList: WalletNotice[] = [];
  private lastNumber = 0;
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
    const staged = this.stages.map((stage, index) => ({ attemptId: String(index), stage }) as PaymentEntry);
    return [...staged, ...this.entries];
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

  keptPeer = jest.fn(async (peer: ArrayBuffer) => {
    this.begin('keptPeer');
    if (this.blocked.has(toHex(peer))) return KeptPeer.Blocked;
    return this.kept.has(toHex(peer)) ? KeptPeer.Kept : KeptPeer.NotKept;
  });

  keepPeer = jest.fn(async (peer: ArrayBuffer) => {
    this.begin('keepPeer');
    this.kept.add(toHex(peer));
  });

  removePeers = jest.fn(async (peers: ArrayBuffer[]): Promise<PeerAnswer[]> => {
    this.begin('removePeers');
    for (const peer of peers) this.kept.delete(toHex(peer));
    return peers.map((peer) => ({ peer, error: undefined }));
  });

  queueLists = jest.fn(async (calls: ListCall[]): Promise<ListAnswer[]> => {
    this.begin('queueLists');
    return calls.map((call) => {
      const { recipient } = call.inner;
      const key = toHex(recipient);
      if (call.tag === ListCall_Tags.Withdraw) {
        return { recipient, msgId: this.lists.delete(key) ? this.queueMessage() : undefined, error: undefined };
      }
      if (this.blocked.has(key)) {
        return { recipient, msgId: undefined, error: new WalletError.NeedsUser(failure('counterparty_blocked')) };
      }
      const { endpoints } = call.inner;
      const current = this.lists.get(key);
      const isSame = JSON.stringify(current?.endpoints) === JSON.stringify(endpoints);
      const msgId = current && isSame ? current.msgId : this.queueMessage();
      this.lists.set(key, { msgId, endpoints });
      return { recipient, msgId, error: undefined };
    });
  });

  withdrawListFrom = jest.fn(async (recipient: ArrayBuffer) => {
    this.begin('withdrawListFrom');
    this.lists.delete(toHex(recipient));
  });

  messageDelivery = jest.fn(async (msgId: string) => {
    this.begin('messageDelivery');
    return this.deliveries.get(msgId);
  });

  sendRequest = jest.fn(async (payer: ArrayBuffer, draft: RequestDraft): Promise<SentRequest> => {
    this.begin('sendRequest');
    const { amount, destination, paymentReference, metadataJson } = draft;
    const requestHash = this.newBytes();
    this.activity.push(
      payeeRequest({ record: this.newBytes(), payer, requestHash, amount, destination, paymentReference, metadataJson }),
    );
    const msgId = this.queueMessage();
    return { msgId, delivery: this.deliveries.get(msgId)!, request: { payee: bytes32(0), requestHash } };
  });

  cancelSentRequest = jest.fn(async (record: ArrayBuffer, _reason: string | undefined) => {
    this.begin('cancelSentRequest');
    const request = this.findActivity(record);
    if (request.status === PayeeStatus.Cancelled) throw new WalletError.Permanent(failure('cancelled'));
    // A proof that came first stays.
    if (request.status === PayeeStatus.Requested) {
      Object.assign(request, { status: PayeeStatus.Cancelled, stoppedBy: StoppedBy.Payee });
    }
    return this.queueMessage();
  });

  payeeActivity = jest.fn(async () => {
    this.begin('payeeActivity');
    return { entries: [...this.activity], leftOut: 0n, notLoaded: 0n, complete: true };
  });

  /** Answers the receipt's ID once there is a proof, and the same one each time. */
  confirmPayment = jest.fn(async (record: ArrayBuffer, _details: ReceiptDetails | undefined) => {
    this.begin('confirmPayment');
    const request = this.findActivity(record);
    if (request.status !== PayeeStatus.ProofReceived && request.status !== PayeeStatus.Receipted) return undefined;
    request.status = PayeeStatus.Receipted;
    return `receipt of ${toHex(record)}`;
  });

  notices = jest.fn(async () => {
    this.begin('notices');
    return [...this.noticeList];
  });

  requests = jest.fn(async () => {
    this.begin('requests');
    return { entries: [...this.received], leftOut: 0n, notLoaded: 0n, complete: true };
  });

  rejectRequest = jest.fn(async (id: RequestId, _reason: string | undefined) => {
    this.begin('rejectRequest');
    const request = this.received.find((one) => toHex(one.id.requestHash) === toHex(id.requestHash));
    if (!request) throw new WalletError.Permanent(failure('not_found'));
    Object.assign(request, { status: OneTimeRequestStatus.Rejected, stoppedBy: StoppedBy.Payer });
    return this.queueMessage();
  });

  requestDestinationPreview = jest.fn(async (_id: RequestId, _options: PaymentOptions) => {
    this.begin('requestDestinationPreview');
    return this.destinations;
  });

  contactDestinationPreview = jest.fn(async (_payee: ArrayBuffer, _amount: Amount, _options: PaymentOptions) => {
    this.begin('contactDestinationPreview');
    return this.destinations;
  });

  /** Both payments succeed, unless the test says otherwise with `paymentResult`. */
  payRequest = jest.fn(async (_id: RequestId, _options: PaymentOptions) => {
    this.begin('payRequest');
    return this.paid();
  });

  payWithoutRequest = jest.fn(async (_payee: ArrayBuffer, _amount: Amount, _options: PaymentOptions) => {
    this.begin('payWithoutRequest');
    return this.paid();
  });

  paymentOutcomes = jest.fn(async () => {
    this.begin('paymentOutcomes');
    return [...this.outcomes];
  });

  /** Takes only an outcome that paymentOutcomes gave. */
  acknowledgePaymentOutcome = jest.fn(async (outcome: PaymentOutcome) => {
    this.begin('acknowledgePaymentOutcome');
    const index = this.outcomes.indexOf(outcome);
    if (index < 0) throw new WalletError.NotSent(failure('usage'));
    this.outcomes.splice(index, 1);
  });

  finishReconciliation = jest.fn(async (): Promise<ReconciliationFinish> => {
    this.begin('finishReconciliation');
    return new ReconciliationFinish.Done({ report: undefined });
  });

  unacknowledgedEvents = jest.fn(async () => {
    this.begin('unacknowledgedEvents');
    return [...this.events];
  });

  /** Removes the events up to this one. */
  acknowledgeEvents = jest.fn(async (through: ArrayBuffer) => {
    this.begin('acknowledgeEvents');
    const index = this.events.findIndex(({ id }) => id && toHex(id) === toHex(through));
    if (index < 0) throw new WalletError.NotSent(failure('usage'));
    this.events.splice(0, index + 1);
  });

  backup = jest.fn(async (): Promise<ArrayBuffer> => {
    this.begin('backup');
    return new Uint8Array(new TextEncoder().encode('backup of Paykit')).buffer;
  });

  reconcile = jest.fn(async (): Promise<WalletReconciliation> => {
    this.begin('reconcile');
    return { resolved: [], doubtful: this.doubtful, payerSkipped: false };
  });

  resolveConfirmedAttempt = jest.fn(async (attempt: DoubtfulAttemptInterface, resolution: ConfirmedResolution) => {
    this.begin('resolveConfirmedAttempt');
    this.resolutions.set(attempt.attemptId(), resolution);
  });

  shutdown = jest.fn(async () => {
    this.calls.push('shutdown');
    this.closed = true;
    await this.onShutdown();
  });

  uniffiDestroy = jest.fn(() => void this.calls.push('uniffiDestroy'));

  private queueMessage(): string {
    this.lastNumber += 1;
    const msgId = `message-${this.lastNumber}`;
    this.deliveries.set(msgId, new MessageDelivery.Queued({ tries: 0n, lastError: undefined }));
    return msgId;
  }

  private newBytes(): ArrayBuffer {
    this.lastNumber += 1;
    return bytes32(this.lastNumber);
  }

  private findActivity(record: ArrayBuffer): PayeeRequest {
    const request = this.activity.find((one) => toHex(one.record) === toHex(record));
    if (!request) throw new WalletError.Permanent(failure('not_found'));
    return request;
  }

  private paid(): PaymentResult {
    this.lastNumber += 1;
    return paymentResult(new PaymentOutcome.Paid({ attemptId: `attempt-${this.lastNumber}`, proofMessageId: undefined }));
  }

  private begin(call: string): void {
    this.calls.push(call);
    if (this.closed) throw new WalletError.Closed();
  }
}
