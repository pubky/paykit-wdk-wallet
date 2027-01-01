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
import { formatUnits, fromPaykitDecimal } from '../../wallet/amounts';
import { ASSETS } from '../../wallet/assets';
import { identityToPubky, z32 } from '../homeserver/z32';
import type { IssuedAddresses } from '../method/issuedAddresses';
import { toHex } from './bytes';
import type { CreditRecords } from './creditRecords';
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
  /** The references of the requests that Paykit held back, and that were then refused. Each whole read finds them again. */
  private readonly neverSent = new Set<string>();
  /** By record. Kept until the app starts again or the record changes. */
  private readonly refused = new Map<string, { refusal: Refusal; version: string }>();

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
      const value = formatUnits(amount, ASSETS[asset].decimals);
      const { identifier, payload } = endpoint;
      this.orders.save({ reference, payer, asset, amount: value, note, endpoint: identifier, address: payload });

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
    // A request that Paykit held back can still be refused. Then no record of it ever shows.
    const unclear = this.orders.all().filter(({ state, batchId }) => state === 'saved' || (state === 'sent' && batchId));
    if (unclear.length === 0) return;

    const { entries, complete, leftOut } = await this.wallet.payeeActivity();
    const showsEveryRequest = wholeRead && complete && leftOut === 0n;
    for (const { reference, state } of unclear) {
      const requestHash = findRequest(entries, reference)?.requestHash;
      if (requestHash) this.orders.markSent(reference, toHex(requestHash), null);
      else if (!showsEveryRequest || asked.has(reference)) continue;
      else if (state === 'saved') this.orders.markNotSent(reference);
      else this.neverSent.add(reference);
    }
  }

  /**
   * Credits each payment that Paykit confirms. True if one still waits: call it
   * again after a pause then, because a new block brings no news on the feed.
   */
  async credit(): Promise<boolean> {
    const references = new Set(this.orders.all().map(({ reference }) => reference));
    const { entries } = await this.wallet.payeeActivity();
    let waits = false;
    for (const entry of this.uncredited(entries)) {
      // A request that this install did not send belongs to another app of the user.
      if (entry.requestHash && !references.has(entry.paymentReference ?? '')) continue;
      if (this.refusalOf(entry)) continue;
      try {
        if (!(await this.settle(entry))) waits = true;
      } catch (error) {
        if (!WalletError.instanceOf(error)) throw error;
        logPaykitError(error);
        const refusal = REFUSALS[codeOf(error) ?? ''];
        if (refusal) this.refuse(entry, refusal);
        else waits = true;
      }
    }
    return waits;
  }

  /** The requests that this install sent, the newest first. */
  async requests(): Promise<SentRequest[]> {
    const { entries } = await this.wallet.payeeActivity();
    const paid = new Set(this.credits.all().map(({ reference }) => reference));
    return this.orders.all().flatMap((order) => {
      const money = readMoney(order.asset, order.amount);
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
  async paymentsWithoutRequest(): Promise<IncomingPayment[]> {
    const { entries } = await this.wallet.payeeActivity();
    const waiting = this.uncredited(entries).flatMap((entry): IncomingPayment[] => {
      const money = entry.amount && readMoney(entry.amount.asset, entry.amount.value);
      if (entry.requestHash || !money) return [];
      const state = this.refusalOf(entry) ? 'not-confirmed' : 'confirming';
      return [{ id: toHex(entry.record), payer: identityToPubky(entry.payer), ...money, state, receivedAtMs: null }];
    });
    const received = this.credits.all().flatMap((credit): IncomingPayment[] => {
      const money = readMoney(credit.asset, credit.amount);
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
    return asset === 'btc'
      ? { identifier: BTC_CHAIN.endpointId, payload: await this.addresses.issue(payer, 'request') }
      : { identifier: EVM_CHAIN.endpointId, payload: await this.ownUsdtAddress() };
  }

  private async send(reference: string, payer: string, draft: RequestDraft): Promise<void> {
    this.asking.add(reference);
    this.asked.add(reference);
    let sent;
    try {
      sent = await this.wallet.sendRequest(z32.decode(payer).buffer as ArrayBuffer, draft);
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

    const { request, delivery } = sent;
    // Paykit always gives it here. If not, matchOrders finds it.
    if (!request) return;
    const batchId = delivery.tag === MessageDelivery_Tags.Kept ? toHex(delivery.inner.batchId) : null;
    this.orders.markSent(reference, toHex(request.requestHash), batchId);
  }

  /** What was paid and has no credit. A receipt without one means that the app stopped before it saved the credit. */
  private uncredited(entries: PayeeRequest[]): PayeeRequest[] {
    const credited = new Set(this.credits.all().map(({ record }) => record));
    return entries.filter((entry) => hasProof(entry) && !credited.has(toHex(entry.record)));
  }

  /** True once the payment is credited or refused. Paykit answers the same receipt each time, so a repeat is safe. */
  private async settle(entry: PayeeRequest): Promise<boolean> {
    const { amount, payer, paymentReference } = entry;
    const receiptId = await this.wallet.confirmPayment(entry.record, undefined);
    const record = toHex(entry.record);
    if (receiptId !== undefined && amount) {
      this.credits.add({
        record,
        receiptId,
        payer: identityToPubky(payer),
        reference: paymentReference ?? null,
        asset: amount.asset,
        amount: amount.value,
      });
      return true;
    }
    if (!(await this.isCreditedElsewhere(record))) return false;
    this.refuse(entry, 'not-confirmed');
    return true;
  }

  /** Whether the same money was already credited as another payment. */
  private async isCreditedElsewhere(record: string): Promise<boolean> {
    const notices = await this.wallet.notices();
    return notices.some(
      ({ settlement }) =>
        settlement?.tag === NoticeSubject_Tags.CreditedElsewhere && toHex(settlement.inner.record) === record,
    );
  }

  private refuse(entry: PayeeRequest, refusal: Refusal): void {
    this.refused.set(toHex(entry.record), { refusal, version: versionOf(entry) });
  }

  private refusalOf(entry: PayeeRequest): Refusal | undefined {
    const refused = this.refused.get(toHex(entry.record));
    return refused?.version === versionOf(entry) ? refused.refusal : undefined;
  }

  private stateOf(order: Order, entry: PayeeRequest | undefined): SentRequest['state'] {
    if (order.state === 'not-sent') return 'not-sent';
    // Paykit has no record of a request while it holds it back.
    if (!entry && this.neverSent.has(order.reference)) return 'not-sent';
    if (!entry) return order.state === 'saved' || order.batchId ? 'sending' : 'waiting';
    if (hasProof(entry)) return this.refusalOf(entry) ?? 'confirming';
    if (entry.status === PayeeStatus.Rejected) return 'rejected';
    if (entry.status === PayeeStatus.Cancelled) return 'cancelled';
    return 'waiting';
  }
}

/** Paykit's specs name no field for a note, so `note` is this app's own convention. */
function noteMetadata(note: string): ArrayBuffer {
  return new Uint8Array(new TextEncoder().encode(JSON.stringify({ note }))).buffer;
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

/** Differs when something about the payment has changed. */
function versionOf({ status, attemptId, stoppedBy, divergent }: PayeeRequest): string {
  return [status, attemptId, stoppedBy, divergent].join();
}

/** Undefined for an asset that this app does not know. */
function readMoney(asset: string, value: string): { asset: PaymentAsset; amount: bigint } | undefined {
  if (asset !== 'btc' && asset !== 'usdt') return undefined;
  const parsed = fromPaykitDecimal(value, asset);
  return parsed.ok ? { asset, amount: parsed.value } : undefined;
}
