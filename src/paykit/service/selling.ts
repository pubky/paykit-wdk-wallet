// Asks contacts for money, and credits what they pay.
//
// Paykit sends a request by itself once it has it. So this never sends one
// again: two requests could both be paid. Only the user asks anew.
import { bytesToHex } from '@noble/hashes/utils';
import {
  MessageDelivery_Tags,
  NoticeSubject_Tags,
  PayeeStatus,
  RequestDestination,
  RequestDraft,
  WalletError,
  WalletError_Tags,
  type ListEndpoint,
  type NativeWalletInterface,
  type PayeeRequest,
} from '@synonymdev/react-native-paykit';

import { BTC_CHAIN } from '../../config/btcChain';
import { EVM_CHAIN } from '../../config/evmChain';
import { toPaykitDecimal } from '../../wallet/amounts';
import { identityToPubky, pubkyToIdentity } from '../homeserver/z32';
import type { IssuedAddresses } from '../method/issuedAddresses';
// Not from ../store: that loads expo-sqlite, which unit tests do not have.
import { copyToBuffer } from '../store/copyToBuffer';
import { readAmount } from './amounts';
import { toHex } from './bytes';
import type { Credit, CreditRecords } from './creditRecords';
import type { Order, OrderRecords } from './orderRecords';
import { codeOf, isSavedForLater, logPaykitError, PaykitError, withPaykitErrors } from './paykitErrors';
import { readPeerText } from './peerText';
import type { IncomingPayment, PaymentAsset, SentRequest } from './peopleTypes';

type SellingWallet = Pick<
  NativeWalletInterface,
  'sendRequest' | 'cancelSentRequest' | 'payeeActivity' | 'confirmPayment' | 'notices'
>;

export type NewRequest = {
  /** Bare z-base-32. */
  payer: string;
  asset: PaymentAsset;
  amount: bigint;
  /** Empty when there is none. */
  note: string;
};

/** One check can take 10 seconds, and the host loop waits for all of them. */
const CHECKS_PER_PASS = 5;

/** Why Paykit will not credit a payment, although the money may be here. */
type Refusal = Extract<SentRequest['state'], 'not-confirmed' | 'paid-too-late'>;

const REFUSALS: Partial<Record<string, Refusal>> = {
  maybe_credited: 'not-confirmed',
  settlement_bucket_full: 'not-confirmed',
  payment_time_outside: 'paid-too-late',
};

export class Selling {
  /** The references of the calls to sendRequest that have not ended. */
  private readonly asking = new Set<string>();
  /** Those, and the ones that ended after the last matchOrders. The last read may be older than their end. */
  private asked = new Set<string>();
  /**
   * The last check of each payment, by `versionOf`. So a payment that changes
   * counts as not checked yet, like all of them after the app starts again.
   */
  private readonly checks = new Map<string, { pass: number; refusal?: Refusal }>();
  private passes = 0;

  constructor(
    private readonly wallet: SellingWallet,
    private readonly orders: OrderRecords,
    private readonly credits: CreditRecords,
    private readonly addresses: Pick<IssuedAddresses, 'issue'>,
    private readonly ownUsdtAddress: () => Promise<string>,
    private readonly randomBytes: (length: number) => Uint8Array,
  ) {}

  /**
   * Sends a request and answers its ID. Also when nobody can say yet whether it
   * was sent: its state then is `sending`. Throws a PaykitError if it was not sent.
   */
  ask({ payer, asset, amount, note }: NewRequest): Promise<string> {
    return withPaykitErrors(async () => {
      const endpoint = await this.endpointFor(payer, asset);
      const reference = bytesToHex(this.randomBytes(16));
      const value = toPaykitDecimal(amount, asset);
      this.orders.save({ reference, payer, asset, amount: value, note });

      const draft = RequestDraft.create({
        amount: { asset, value },
        destination: new RequestDestination.Endpoints({ endpoints: [endpoint] }),
        paymentReference: reference,
        metadataJson: note ? noteMetadata(note) : undefined,
      });
      await this.send(reference, payer, draft);
      return reference;
    });
  }

  /** A payment that is already on its way still counts, and is credited. */
  cancel(reference: string): Promise<void> {
    return withPaykitErrors(async () => {
      const { entries } = await this.wallet.payeeActivity();
      const request = findRequest(entries, reference);
      // Paykit still holds it back, and can cancel it only after that.
      if (!request) throw new PaykitError('try-again');
      try {
        await this.wallet.cancelSentRequest(request.record, undefined);
      } catch (error) {
        if (codeOf(error) !== 'cancelled' && !isSavedForLater(error)) throw error;
      }
    });
  }

  /**
   * Finds out what became of the requests whose sending had no clear end. Call
   * it once after each read. `wholeRead` says that the read came to the end of
   * the feed, and that no report of it had a KeptBatchesWaiting event.
   */
  async matchOrders(wholeRead: boolean): Promise<void> {
    const { asked } = this;
    this.asked = new Set(this.asking);
    const unclear = this.orders.all().filter(({ state }) => state === 'saved');
    if (unclear.length === 0) return;

    const { entries, complete, leftOut } = await this.wallet.payeeActivity();
    const showsEveryRequest = wholeRead && complete && leftOut === 0n;
    for (const { reference } of unclear) {
      if (findRequest(entries, reference)) this.orders.markSent(reference);
      else if (showsEveryRequest && !asked.has(reference)) this.orders.markNotSent(reference);
    }
  }

  /**
   * Checks a few payments, and credits those that Paykit confirms. New ones come
   * first, then those whose last check is the oldest. If one still `waits`, call
   * it again after a pause, because a new block brings no news on the feed.
   * `unchecked` says that one was never checked, so call it again soon. `changed`
   * says that a payment was credited or refused.
   */
  async credit(): Promise<{ waits: boolean; unchecked: boolean; changed: boolean }> {
    const references = new Set(this.orders.all().map(({ reference }) => reference));
    const { entries } = await this.wallet.payeeActivity();
    const due = this.uncredited(entries).filter(
      (entry) =>
        // A request that this install did not send belongs to another app of the user.
        (!entry.requestHash || references.has(entry.paymentReference ?? '')) && !this.refusalOf(entry),
    );
    this.passes += 1;
    const lastPass = (entry: PayeeRequest) => this.checks.get(versionOf(entry))?.pass ?? 0;
    due.sort((a, b) => lastPass(a) - lastPass(b));
    const batch = due.slice(0, CHECKS_PER_PASS);
    const later = due.slice(CHECKS_PER_PASS);

    const unconfirmed: PayeeRequest[] = [];
    for (const entry of batch) {
      // A check that throws does not count.
      this.checks.delete(versionOf(entry));
      if (await this.settle(entry)) continue;
      this.checks.set(versionOf(entry), { pass: this.passes });
      unconfirmed.push(entry);
    }
    if (unconfirmed.length > 0) await this.refuseCreditedElsewhere(unconfirmed);
    const waiting = unconfirmed.filter((entry) => !this.refusalOf(entry));
    return {
      waits: waiting.length + later.length > 0,
      unchecked: later.some((entry) => !this.checks.has(versionOf(entry))),
      changed: waiting.length < batch.length,
    };
  }

  /** What we asked for and what we received, read once for both lists. */
  async activity(): Promise<{ requests: SentRequest[]; paymentsWithoutRequest: IncomingPayment[] }> {
    const { entries } = await this.wallet.payeeActivity();
    const credits = this.credits.all();
    return {
      requests: this.requests(entries, credits),
      paymentsWithoutRequest: this.paymentsWithoutRequest(entries, credits),
    };
  }

  /** The requests that this install sent, the newest first. */
  private requests(entries: PayeeRequest[], credits: Credit[]): SentRequest[] {
    const paid = new Set(credits.map(({ reference }) => reference));
    return this.orders.all().flatMap((order) => {
      const money = readAmount({ asset: order.asset, value: order.amount });
      if (!money) return [];
      const { reference, payer, note, createdAtMs } = order;
      const entry = findRequest(entries, reference);
      return {
        id: reference,
        payer,
        ...money,
        note,
        state: paid.has(reference) ? 'paid' : this.stateOf(order, entry),
        stopReason: readPeerText(entry?.stopReason),
        createdAtMs,
      };
    });
  }

  /** The payments that came without a request. Those that are not credited yet come first, then the newest. */
  private paymentsWithoutRequest(entries: PayeeRequest[], credits: Credit[]): IncomingPayment[] {
    const waiting = this.uncredited(entries).flatMap((entry): IncomingPayment[] => {
      const money = entry.amount && readAmount(entry.amount);
      if (entry.requestHash || !money) return [];
      const state = this.refusalOf(entry) ? 'not-confirmed' : 'confirming';
      return [{ id: toHex(entry.record), payer: identityToPubky(entry.payer), ...money, state, receivedAtMs: null }];
    });
    const received = credits.flatMap((credit): IncomingPayment[] => {
      const money = readAmount({ asset: credit.asset, value: credit.amount });
      if (credit.reference !== null || !money) return [];
      const { record, payer, creditedAtMs } = credit;
      return [{ id: record, payer, ...money, state: 'received', receivedAtMs: creditedAtMs }];
    });
    return [...waiting, ...received];
  }

  /**
   * A Bitcoin payment does not show who made it, so each request gets an address
   * of its own. A USD₮ payment does, so one address is enough.
   */
  private async endpointFor(payer: string, asset: PaymentAsset): Promise<ListEndpoint> {
    if (asset === 'btc') return { identifier: BTC_CHAIN.endpointId, payload: await this.addresses.issue(payer, 'request') };
    return { identifier: EVM_CHAIN.endpointId, payload: await this.ownUsdtAddress() };
  }

  private async send(reference: string, payer: string, draft: RequestDraft): Promise<void> {
    this.asking.add(reference);
    this.asked.add(reference);
    let sent;
    try {
      sent = await this.wallet.sendRequest(pubkyToIdentity(payer), draft);
    } catch (error) {
      if (!mayBeSent(error)) {
        this.orders.markNotSent(reference);
        throw error;
      }
      // The order stays `saved`, and matchOrders finds out.
      logPaykitError(error);
      return;
    } finally {
      this.asking.delete(reference);
    }

    // Paykit keeps it for later, and can still refuse it. matchOrders finds out.
    if (sent.delivery.tag === MessageDelivery_Tags.Kept) return;
    this.orders.markSent(reference);
  }

  /** What was paid and has no credit. A receipt without one means that the app stopped before it saved the credit. */
  private uncredited(entries: PayeeRequest[]): PayeeRequest[] {
    const credited = new Set(this.credits.all().map(({ record }) => record));
    return entries.filter((entry) => hasProof(entry) && !credited.has(toHex(entry.record)));
  }

  /** True once the payment is credited or refused. Paykit answers the same receipt each time, so a repeat is safe. */
  private async settle(entry: PayeeRequest): Promise<boolean> {
    const { record, amount, payer, paymentReference } = entry;
    let receiptId;
    try {
      receiptId = await this.wallet.confirmPayment(record, undefined);
    } catch (error) {
      if (!WalletError.instanceOf(error)) throw error;
      logPaykitError(error);
      const refusal = REFUSALS[codeOf(error) ?? ''];
      if (refusal) this.refuse(entry, refusal);
      return refusal !== undefined;
    }
    if (receiptId === undefined || !amount) return false;
    this.credits.add({
      record: toHex(record),
      payer: identityToPubky(payer),
      reference: paymentReference ?? null,
      asset: amount.asset,
      amount: amount.value,
    });
    return true;
  }

  /** Refuses those whose money was already credited as another payment. */
  private async refuseCreditedElsewhere(unconfirmed: PayeeRequest[]): Promise<void> {
    const notices = await this.wallet.notices();
    const elsewhere = new Set(
      notices.flatMap(({ settlement }) =>
        settlement?.tag === NoticeSubject_Tags.CreditedElsewhere ? [toHex(settlement.inner.record)] : [],
      ),
    );
    for (const entry of unconfirmed) {
      if (elsewhere.has(toHex(entry.record))) this.refuse(entry, 'not-confirmed');
    }
  }

  private refuse(entry: PayeeRequest, refusal: Refusal): void {
    this.checks.set(versionOf(entry), { pass: this.passes, refusal });
  }

  private refusalOf(entry: PayeeRequest): Refusal | undefined {
    return this.checks.get(versionOf(entry))?.refusal;
  }

  private stateOf(order: Order, entry: PayeeRequest | undefined): SentRequest['state'] {
    if (!entry) {
      if (order.state === 'not-sent') return 'not-sent';
      return order.state === 'saved' ? 'sending' : 'waiting';
    }
    if (hasProof(entry)) return this.refusalOf(entry) ?? 'confirming';
    if (entry.status === PayeeStatus.Rejected) return 'rejected';
    if (entry.status === PayeeStatus.Cancelled) return 'cancelled';
    return 'waiting';
  }
}

/** Paykit's specs name no field for a note, so `note` is this app's own convention. */
function noteMetadata(note: string): ArrayBuffer {
  return copyToBuffer(new TextEncoder().encode(JSON.stringify({ note })));
}

/** After every other error the request does not exist, and never goes out. */
function mayBeSent(error: unknown): boolean {
  if (!WalletError.instanceOf(error) || error.tag === WalletError_Tags.Closed) return true;
  return codeOf(error) === 'maybe_sent' || isSavedForLater(error);
}

function findRequest(entries: PayeeRequest[], reference: string): PayeeRequest | undefined {
  return entries.find(({ paymentReference }) => paymentReference === reference);
}

/** The payer sent a proof. That alone credits nothing. */
function hasProof({ status }: PayeeRequest): boolean {
  return status === PayeeStatus.ProofReceived || status === PayeeStatus.Receipted;
}

/** Names the payment as it is now: another text once something about it has changed. */
function versionOf({ record, status, attemptId, stoppedBy, divergent }: PayeeRequest): string {
  return [toHex(record), status, attemptId, stoppedBy, divergent].join();
}
