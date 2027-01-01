// Pays contacts: the Payment Requests that they sent, and payments without one.
//
// Money can move only in `pay`, once for each review that the user approved.
// Nothing here pays again by itself. Only requests and Private Payment Lists
// are paid, never an address that the contact shows to everyone.
import {
  ConfirmedResolution,
  OneTimeRequestStatus,
  PaymentDecision_Tags,
  PaymentOutcome_Tags,
  PaymentStage,
  RefusalKind_Tags,
  WalletError,
  type Amount,
  type NativeWalletInterface,
  type OneTimeRequest,
  type PaymentEntry,
  type PaymentOptions,
  type PaymentRefusalInterface,
  type PaymentResult,
  type ShownDestination,
} from '@synonymdev/react-native-paykit';

import { BTC_CHAIN } from '../../config/btcChain';
import { EVM_CHAIN } from '../../config/evmChain';
import { toPaykitDecimal } from '../../wallet/amounts';
import { identityToPubky, pubkyToIdentity } from '../homeserver/z32';
import type { JournalView } from '../method';
import { mayBeSentAgain } from '../method/payer';
import { readAmount } from './amounts';
import { toHex } from './bytes';
import {
  codeOf,
  isRefusal,
  isSavedForLater,
  logPaykitError,
  PaykitError,
  paymentFailureFrom,
  withPaykitErrors,
} from './paykitErrors';
import type { PaymentRecord, PaymentRecords } from './paymentRecords';
import { readNote, readPeerText } from './peerText';
import type {
  OutgoingPayment,
  PaymentConfirmation,
  PaymentFailure,
  PaymentReview,
  ReceivedRequest,
} from './peopleTypes';

type PayingWallet = Pick<
  NativeWalletInterface,
  | 'requests'
  | 'rejectRequest'
  | 'requestDestinationPreview'
  | 'contactDestinationPreview'
  | 'payRequest'
  | 'payWithoutRequest'
  | 'payments'
  | 'paymentOutcomes'
  | 'acknowledgePaymentOutcome'
  | 'reconcile'
  | 'resolveConfirmedAttempt'
>;

/** What to show next on the way to a payment. */
export type PaymentPreview =
  | { step: 'review'; review: PaymentReview }
  /** Give this same object to `confirmWarning` once the user agrees. */
  | { step: 'warning'; warning: PaymentConfirmation }
  | { step: 'failed'; failure: PaymentFailure };

/** After `on-its-way` and `unsure`, the payment may still be made. Do not pay again. */
export type PayAnswer = 'paid' | 'on-its-way' | PaymentFailure;

/**
 * `done` means that the answer is saved. `not-needed` means that there was nothing
 * to save it for. After a failure, the user can give the answer again later.
 */
export type DoubtAnswer = 'done' | 'not-needed' | PaymentFailure;

/** One thing to pay. */
type Target = {
  payee: string;
  /** Null for a payment without a request. */
  requestHash: string | null;
  endpoints: string[];
  preview(options: PaymentOptions): Promise<ShownDestination[]>;
  pay(options: PaymentOptions): Promise<PaymentResult>;
};

/** What the user agreed to. */
type Confirmed = {
  shown: PaymentConfirmation;
  /** Paykit's own object. */
  refusal?: PaymentRefusalInterface;
  /** The attempt IDs of the earlier payments that may have been made. */
  earlier?: string[];
};

/** What `pay` sends for a review. */
type Approved = { target: Target; options: PaymentOptions; confirmed: Confirmed[] };

const PRIVATE_ONLY: PaymentOptions = {
  endpoint: undefined,
  listApp: undefined,
  publicEndpointsConfirmed: false,
  unconfirmedIdentityConfirmed: false,
  confirmedRefusals: [],
  expectedPayloadHash: undefined,
  expectedAmount: undefined,
  earlyPaymentConfirmed: false,
};

export class Paying {
  /** By payee. Dropping a payee's entry also voids the reviews whose preview is still under way. */
  private readonly reviews = new Map<string, WeakMap<PaymentReview, Approved>>();
  /** What each review is about. Unlike `reviews`, this is never voided. */
  private readonly targets = new WeakMap<PaymentReview, Target>();
  private readonly warnings = new WeakMap<PaymentConfirmation, { target: Target; confirmed: Confirmed[] }>();
  /** The payees of the pay calls that Paykit has not answered yet. */
  private readonly unanswered = new Set<string>();

  constructor(
    private readonly wallet: PayingWallet,
    private readonly records: PaymentRecords,
    private readonly journal: JournalView,
    /** Asks for a `resumePayments` soon. Paykit settles open payments there. */
    private readonly resumeSoon: () => void,
    /** When this phone last restored its app. Undefined when it never did. */
    private readonly restoredAtMs?: number,
  ) {}

  /** The requests that we received. One in an asset that this wallet does not have is left out. */
  async requests(): Promise<ReceivedRequest[]> {
    const { entries } = await this.wallet.requests();
    const payments = this.records.all();
    const requestsOf = (some: PaymentRecord[]) => new Set(some.map(({ requestHash }) => requestHash));
    const paid = requestsOf(payments.filter(({ state }) => state === 'paid'));
    const beingPaid = requestsOf(payments.filter((payment) => this.mayStillBeSent(payment)));
    return entries.flatMap((request) => {
      const amount = readAmount(request.amount);
      if (!amount) return [];
      const id = toHex(request.id.requestHash);
      const state = requestStateFrom(request);
      return {
        id,
        payee: identityToPubky(request.id.payee),
        ...amount,
        note: readNote(request.metadataJson),
        // Paykit says "paid" a little later than our own record.
        state: paid.has(id) ? 'paid' : state === 'may-be-paid' && beingPaid.has(id) ? 'unsure' : state,
        stopReason: readPeerText(request.stopReason),
        createdAtMs: Number(request.createdAtMs),
      };
    });
  }

  /** The payments that we made, the newest first. */
  payments(): OutgoingPayment[] {
    return this.records.all().flatMap((payment) => {
      const { attemptId, payee, requestHash, asset, amount, state } = payment;
      const read = readAmount({ asset, value: amount });
      const createdAtMs = this.startOf(payment);
      return read ? [{ id: attemptId, payee, requestId: requestHash, ...read, state, createdAtMs }] : [];
    });
  }

  async previewRequest(id: string): Promise<PaymentPreview> {
    let request: OneTimeRequest | undefined;
    try {
      request = await this.find(id);
    } catch (error) {
      return { step: 'failed', failure: failureBeforePaying(error) };
    }
    if (!request) return { step: 'failed', failure: 'other' };
    const requestId = request.id;
    return this.preview({
      payee: identityToPubky(requestId.payee),
      requestHash: id,
      endpoints: [BTC_CHAIN.endpointId, EVM_CHAIN.endpointId],
      preview: (options) => this.wallet.requestDestinationPreview(requestId, options),
      pay: (options) => this.wallet.payRequest(requestId, options),
    });
  }

  /** For a payment without a request, which is always in USD₮. */
  previewContact(pubky: string, usdtAmount: bigint): Promise<PaymentPreview> {
    const payee = pubkyToIdentity(pubky);
    const amount: Amount = { asset: 'usdt', value: toPaykitDecimal(usdtAmount, 'usdt') };
    return this.preview({
      payee: pubky,
      requestHash: null,
      endpoints: [EVM_CHAIN.endpointId],
      preview: (options) => this.wallet.contactDestinationPreview(payee, amount, options),
      pay: (options) => this.wallet.payWithoutRequest(payee, amount, options),
    });
  }

  /** Goes on with a preview after the user agreed to its warning. Another warning can follow. */
  async confirmWarning(warning: PaymentConfirmation): Promise<PaymentPreview> {
    const next = this.warnings.get(warning);
    return next ? this.preview(next.target, next.confirmed) : { step: 'failed', failure: 'changed' };
  }

  /** A new preview of the same payment, for when `pay` answered `changed`. */
  async previewAgain(review: PaymentReview): Promise<PaymentPreview> {
    const target = this.targets.get(review);
    return target ? this.preview(target) : { step: 'failed', failure: 'changed' };
  }

  /** Pays what the review shows, and nothing else. A review works once: after any answer, the next try needs a new one. */
  async pay(review: PaymentReview): Promise<PayAnswer> {
    const { payee } = review;
    // A second call would wait behind the first one, and then pay once more.
    if (this.unanswered.has(payee)) return 'in-progress';
    const approved = this.reviews.get(payee)?.get(review);
    if (!approved) return 'changed';

    this.unanswered.add(payee);
    this.reviews.delete(payee);
    const end = () => {
      this.unanswered.delete(payee);
      // Those that were opened meanwhile.
      this.reviews.delete(payee);
    };

    const { requestHash } = approved.target;
    let earlier: PaymentRecord[];
    let failure: PaymentFailure | undefined;
    try {
      await this.refresh();
      earlier = this.records.all().filter((payment) => payment.payee === payee);
      // Without a request, each call is a new payment, so every open one counts.
      const open = earlier.filter(
        (payment) => isOpenPayment(payment) && (requestHash === null || payment.requestHash === requestHash),
      );
      const warnedOf = approved.confirmed.flatMap((confirmed) => confirmed.earlier ?? []);
      if (open.some((payment) => this.mayStillBeSent(payment)) || this.mayBeMissing(warnedOf)) failure = 'in-progress';
      // The next preview then starts with the warning. For a request, Paykit gives its own.
      else if (requestHash === null && hasUnconfirmed(open, approved.confirmed)) failure = 'changed';
    } catch (error) {
      earlier = [];
      failure = failureBeforePaying(error);
    }
    if (failure) {
      end();
      return failure;
    }

    const known = new Set(earlier.map(({ attemptId }) => attemptId));
    const isPaid = async () => {
      await this.refresh();
      return this.records
        .all()
        .some(
          (payment) =>
            payment.payee === payee &&
            payment.requestHash === requestHash &&
            payment.state === 'paid' &&
            !known.has(payment.attemptId),
        );
    };
    return new Promise((resolve) => {
      // Paykit answers only after it has recorded the payment, which can take long. The journal knows earlier.
      const stopListening = this.journal.onChange(() => {
        isPaid().then(
          (paid) => paid && resolve('paid'),
          () => {}, // The answer of the call still comes.
        );
      });
      void this.send(approved).then((answer) => {
        stopListening();
        end();
        resolve(answer);
      });
    });
  }

  /** Throws a PaykitError if it fails. */
  reject(id: string): Promise<void> {
    return withPaykitErrors(async () => {
      const request = await this.find(id);
      if (!request) throw new PaykitError('try-again');
      try {
        await this.wallet.rejectRequest(request.id, undefined);
      } catch (error) {
        if (!isSavedForLater(error)) throw error;
      }
    });
  }

  /** Ends the doubt about a request that may be paid. Only the user's own answer may call this. */
  async resolveDoubt(id: string, answer: 'paid' | 'not-paid'): Promise<DoubtAnswer> {
    try {
      await this.refresh();
      const mine = this.records.all().filter(({ requestHash }) => requestHash === id);
      // Its transaction can still go out, and then the request could be paid twice.
      if (answer === 'not-paid' && mine.some((payment) => this.mayStillBeSent(payment))) return 'in-progress';

      const { doubtful } = await this.wallet.reconcile();
      const attempts = doubtful
        .filter(({ requestHash }) => requestHash && toHex(requestHash) === id)
        .flatMap((payment) => payment.attempts);
      if (attempts.length === 0) {
        // After "not paid" Paykit has no doubt any more, but the user can find out later that it was paid.
        const calledNotPaid = mine.filter(({ attemptId }) => this.records.settledAs(attemptId) === 'not-paid');
        if (answer === 'not-paid' || calledNotPaid.length === 0) return 'not-needed';
        calledNotPaid.forEach(({ attemptId }) => this.records.saveAnswer(attemptId, 'paid'));
        return 'done';
      }
      const attemptIds = attempts.map((attempt) => attempt.attemptId());
      if (answer === 'not-paid' && this.mayBeMissing(attemptIds)) return 'in-progress';

      // "Not paid" is about the request, so it holds for each payment of it, also one that Paykit has no doubt about.
      const answered = answer === 'paid' ? attemptIds : [...attemptIds, ...mine.map(({ attemptId }) => attemptId)];
      // Ours first: once Paykit has the answer it has no doubt any more, and never says what the user answered.
      const takeBack = new Map([...new Set(answered)].map((attemptId) => [attemptId, this.records.saveAnswer(attemptId, answer)]));
      const resolution = answer === 'paid' ? ConfirmedResolution.Paid : ConfirmedResolution.Failed;
      try {
        for (const attempt of attempts) {
          await this.wallet.resolveConfirmedAttempt(attempt, resolution);
          takeBack.delete(attempt.attemptId());
        }
      } catch (error) {
        if (isRefusal(error)) takeBack.forEach((undo) => undo());
        // Without a refusal Paykit may have the answer, so ours stays. It is saved only if we have those payments.
        if (!attemptIds.every((attemptId) => this.records.settledAs(attemptId) === answer)) throw error;
        logPaykitError(error);
      }
      this.resumeSoon();
      return 'done';
    } catch (error) {
      return failureBeforePaying(error);
    }
  }

  /** Copies Paykit's payments to our own table. */
  async refresh(): Promise<void> {
    const payments = await this.wallet.payments();
    const saved = new Map(this.records.all().map(({ attemptId, state }) => [attemptId, state]));
    for (const payment of payments) {
      const { attemptId, payee, requestHash, amount, paid } = payment;
      const state = this.stateOf(payment);
      const before = saved.get(attemptId);
      if (state === before) continue;
      // Only an outcome tells that a payment is unsure. The list goes on to show it as open.
      if (state === 'on-its-way' && before === 'unsure') continue;
      const moved = paid ?? amount;
      this.records.save({
        attemptId,
        payee: identityToPubky(payee),
        requestHash: requestHash ? toHex(requestHash) : null,
        asset: moved.asset,
        amount: moved.value,
        state,
      });
    }
  }

  /**
   * Saves how payments ended, and only then tells Paykit to forget it. If anything
   * fails, Paykit gives it again. True if there was something to save.
   */
  async takeOutcomes(): Promise<boolean> {
    const outcomes = await this.wallet.paymentOutcomes();
    await this.refresh();
    const records = new Map(this.records.all().map((payment) => [payment.attemptId, payment]));
    // An outcome without a payment has nowhere to be saved, so Paykit keeps it.
    const known = outcomes.filter(({ inner }) => records.has(inner.attemptId));
    for (const { tag, inner } of known) {
      const state = stateFromOutcome(tag);
      // For any other outcome, what `refresh` saved is all there is to know.
      if (state) this.records.save({ ...records.get(inner.attemptId)!, state });
    }
    for (const outcome of known) await this.wallet.acknowledgePaymentOutcome(outcome);
    return known.length > 0;
  }

  private async find(id: string): Promise<OneTimeRequest | undefined> {
    const { entries } = await this.wallet.requests();
    return entries.find((request) => toHex(request.id.requestHash) === id);
  }

  /** Asks where the payment would go. This pays nothing. */
  private async preview(target: Target, confirmed: Confirmed[] = []): Promise<PaymentPreview> {
    const reviews = this.reviews.get(target.payee) ?? new WeakMap<PaymentReview, Approved>();
    this.reviews.set(target.payee, reviews);

    const warn = (next: Confirmed): PaymentPreview => {
      // A newer warning of the same kind takes the place of the earlier one.
      const others = confirmed.filter(({ shown }) => shown.kind !== next.shown.kind);
      this.warnings.set(next.shown, { target, confirmed: [...others, next] });
      return { step: 'warning', warning: next.shown };
    };

    const confirmedRefusals = confirmed.flatMap(({ refusal }) => refusal ?? []);
    let destinations: ShownDestination[];
    try {
      if (target.requestHash === null) {
        const neverEnded = await this.neverEndedTo(target.payee);
        if (hasUnconfirmed(neverEnded, confirmed)) {
          return warn({ shown: { kind: 'earlier-may-be-paid' }, earlier: neverEnded.map(({ attemptId }) => attemptId) });
        }
      }
      destinations = await target.preview({ ...PRIVATE_ONLY, confirmedRefusals });
    } catch (error) {
      const next = warningFrom(error);
      return next ? warn(next) : { step: 'failed', failure: failureBeforePaying(error) };
    }

    const destination = destinations.find(({ identifier }) => target.endpoints.includes(identifier));
    const amount = destination && readAmount(destination.amount);
    if (!amount) return { step: 'failed', failure: 'cannot-pay-this' };
    const confirmations = confirmed.map(({ shown }) => shown);
    for (const refusal of destination.confirmations) {
      const kind = refusal.kind();
      if (kind.tag === RefusalKind_Tags.Blocked) return { step: 'failed', failure: 'blocked' };
      // The user cannot agree to something that we cannot show.
      if (kind.tag !== RefusalKind_Tags.PricedByRate && kind.tag !== RefusalKind_Tags.Transfer) {
        return { step: 'failed', failure: 'cannot-pay-this' };
      }
      const { asset, value } = kind.inner.requested;
      confirmations.push({
        kind: kind.tag === RefusalKind_Tags.PricedByRate ? 'priced-by-rate' : 'other-amount',
        // The payee chose the name of the asset.
        asked: { asset: readPeerText(asset), amount: value },
      });
    }

    const review: PaymentReview = { payee: target.payee, ...amount, address: destination.payload, confirmations };
    // With these, Paykit pays exactly what the review shows, or refuses.
    const options: PaymentOptions = {
      ...PRIVATE_ONLY,
      endpoint: destination.identifier,
      listApp: destination.appId,
      expectedPayloadHash: destination.payloadHash,
      expectedAmount: destination.amount,
      confirmedRefusals: [...confirmedRefusals, ...destination.confirmations],
    };
    reviews.set(review, { target, options, confirmed });
    this.targets.set(review, target);
    return { step: 'review', review };
  }

  /** The open payments to this person that are too old to be sent again. They may still have been made. */
  private async neverEndedTo(payee: string): Promise<PaymentRecord[]> {
    await this.refresh();
    return this.records
      .all()
      .filter((payment) => payment.payee === payee && isOpenPayment(payment) && !this.mayStillBeSent(payment));
  }

  /** Whether the payment is open and its transaction may still be sent again. */
  private mayStillBeSent(payment: PaymentRecord): boolean {
    return isOpenPayment(payment) && mayBeSentAgain(this.startOf(payment));
  }

  /**
   * Whether one of these attempts can be from between the backup and the restore.
   * This phone has no record of such a payment, and its transaction may still run.
   */
  private mayBeMissing(attemptIds: string[]): boolean {
    if (this.restoredAtMs === undefined || !mayBeSentAgain(this.restoredAtMs)) return false;
    const known = new Set(this.records.all().map(({ attemptId }) => attemptId));
    return attemptIds.some((attemptId) => !known.has(attemptId));
  }

  /** The journal decides by its own time whether it sends a payment again, so that one comes first. */
  private startOf({ attemptId, createdAtMs }: PaymentRecord): number {
    return this.journal.startedAtMs(attemptId) ?? createdAtMs;
  }

  /** Makes the one pay call. Never throws. */
  private async send({ target, options }: Approved): Promise<PayAnswer> {
    try {
      const { decision } = await target.pay(options);
      if (decision.tag === PaymentDecision_Tags.Error) throw decision.inner.error;
      const { tag, inner } = decision.inner.outcome;
      if (tag === PaymentOutcome_Tags.Failed) return 'failed';
      if (tag !== PaymentOutcome_Tags.Paid) this.resumeSoon();
      if (stateFromOutcome(tag) === 'paid' || this.journal.stateOf(inner.attemptId) === 'paid') return 'paid';
      return tag === PaymentOutcome_Tags.Pending ? 'on-its-way' : 'unsure';
    } catch (error) {
      logPaykitError(error);
      const failure = paymentFailureFrom(error);
      if (failure === 'unsure') this.resumeSoon();
      return failure;
    }
  }

  private stateOf({ attemptId, paidByMethod, stage }: PaymentEntry): PaymentRecord['state'] {
    const attempt = this.journal.stateOf(attemptId);
    if (paidByMethod || attempt === 'paid') return 'paid';
    switch (stage) {
      case PaymentStage.Recorded:
      case PaymentStage.Attempted:
      case PaymentStage.Paying:
      case PaymentStage.AcceptanceOwed:
        return 'on-its-way';
      case PaymentStage.RailPaid:
        return 'paid';
      case PaymentStage.RailFailed:
      case PaymentStage.Finished:
      case PaymentStage.Abandoned:
        // Another app of the user can end a payment whose transaction is still out there.
        return attempt === 'signed' && this.records.settledAs(attemptId) !== 'not-paid' ? 'unsure' : 'failed';
      default:
        return 'unsure';
    }
  }
}

/** Whether nobody can say yet how the payment ends. */
function isOpenPayment({ state }: Pick<OutgoingPayment, 'state'>): boolean {
  return state === 'on-its-way' || state === 'unsure';
}

/** Whether the payment is open and its transaction may still be sent again. */
export function isOnItsWay(payment: OutgoingPayment): boolean {
  return isOpenPayment(payment) && mayBeSentAgain(payment.createdAtMs);
}

/** Whether the user has not agreed yet to pay although one of `payments` may have been made. */
function hasUnconfirmed(payments: PaymentRecord[], confirmed: Confirmed[]): boolean {
  const agreed = new Set(confirmed.flatMap(({ earlier }) => earlier ?? []));
  return payments.some(({ attemptId }) => !agreed.has(attemptId));
}

/** Undefined when the outcome alone does not tell. */
function stateFromOutcome(tag: PaymentOutcome_Tags): 'paid' | 'failed' | 'unsure' | undefined {
  switch (tag) {
    case PaymentOutcome_Tags.Paid:
    // The money moved in these too. Only Paykit's record of it is not complete.
    case PaymentOutcome_Tags.PaidUnreported:
    case PaymentOutcome_Tags.PaidOutcomeUnwritten:
    case PaymentOutcome_Tags.RecordHeld:
    case PaymentOutcome_Tags.RecordDivergent:
      return 'paid';
    case PaymentOutcome_Tags.Failed:
      return 'failed';
    case PaymentOutcome_Tags.Uncertain:
      return 'unsure';
    default:
      return undefined;
  }
}

function requestStateFrom({ status, divergent }: OneTimeRequest): ReceivedRequest['state'] {
  switch (status) {
    case OneTimeRequestStatus.Open:
    // Its preview starts with a warning.
    case OneTimeRequestStatus.Held:
      return divergent ? 'cannot-pay' : 'open';
    case OneTimeRequestStatus.BeingPaidHere:
    case OneTimeRequestStatus.BeingHandledByOtherWallet:
      return 'on-its-way';
    case OneTimeRequestStatus.MayBePaid:
      return 'may-be-paid';
    case OneTimeRequestStatus.Paid:
      return 'paid';
    case OneTimeRequestStatus.Rejected:
      return 'rejected';
    case OneTimeRequestStatus.Cancelled:
      return 'cancelled';
    case OneTimeRequestStatus.Expired:
      return 'expired';
    default:
      return 'cannot-pay';
  }
}

/** The refusals that hold a payment wherever it goes, and that the user may set aside. */
function warningFrom(error: unknown): Confirmed | undefined {
  if (!WalletError.instanceOf(error) || !WalletError.NeedsUser.instanceOf(error)) return undefined;
  const refusal = error.inner.failure.refusal();
  const kind = refusal?.kind();
  if (!refusal || !kind) return undefined;
  if (kind.tag === RefusalKind_Tags.HeldAfterRestore) return { refusal, shown: { kind: 'may-be-cancelled' } };
  // Without a doubt in it, Paykit takes no confirmation.
  if (kind.tag === RefusalKind_Tags.MayBePaid && kind.inner.doubt) {
    const { restored, unknown, orphaned, pendingAtMethod } = kind.inner.doubt;
    return { refusal, shown: { kind: 'may-be-paid' }, earlier: [...restored, ...unknown, ...orphaned, ...pendingAtMethod] };
  }
  return undefined;
}

/** For calls that pay nothing. There, only Paykit's word about an earlier payment means `unsure`. */
function failureBeforePaying(error: unknown): PaymentFailure {
  logPaykitError(error);
  const failure = paymentFailureFrom(error);
  return failure === 'unsure' && !codeOf(error)?.startsWith('may_be_paid') ? 'other' : failure;
}
