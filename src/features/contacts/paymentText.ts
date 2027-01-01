// Words for requests and payments with contacts. Every state and failure has
// its text here and nowhere else. Pure, unit tested.
import type {
  DoubtAnswer,
  IncomingPayment,
  OutgoingPayment,
  PayAnswer,
  PaymentAsset,
  PaymentConfirmation,
  PeopleSnapshot,
  ReceivedRequest,
  SentRequest,
} from '../../paykit/service';
// Not from ../../wallet: that loads WDK, which unit tests do not have.
import { formatAssetAmount, SMALLEST_PAYMENT } from '../../wallet/amounts';

const UNSURE = 'We do not know yet if this was sent. Do not pay again. We keep checking.';

export const SENT_REQUEST_TEXT: Record<SentRequest['state'], string> = {
  sending: 'We do not know yet if this request was sent. We keep checking.',
  'not-sent': 'This request was not sent. You can ask again.',
  waiting: 'Waiting for them to pay.',
  confirming: 'They say that they paid. We are checking it.',
  paid: 'Paid.',
  'not-confirmed': 'Money came in, but we cannot confirm that it is a new payment.',
  'paid-too-late': 'They paid, but too late for this request.',
  rejected: 'They rejected this request.',
  cancelled: 'This request was cancelled.',
};

export const RECEIVED_REQUEST_TEXT: Record<ReceivedRequest['state'], string> = {
  open: 'Waiting for you to pay.',
  'on-its-way': 'Your payment is on its way.',
  unsure: UNSURE,
  'may-be-paid': 'You may have paid this already. Check with them before you pay.',
  paid: 'You paid this request.',
  rejected: 'You rejected this request.',
  cancelled: 'This request was cancelled.',
  expired: 'The time to pay this request is over.',
  'cannot-pay': 'This wallet cannot pay this request right now.',
};

/** Whether the user can open the payment of a received request. If it may be paid already, a warning comes first. */
export function canBePaid({ state }: Pick<ReceivedRequest, 'state'>): boolean {
  return state === 'open' || state === 'may-be-paid';
}

export const OUTGOING_PAYMENT_TEXT: Record<OutgoingPayment['state'], string> = {
  'on-its-way': 'On its way.',
  unsure: UNSURE,
  paid: 'Paid.',
  failed: 'This payment failed. They got no money.',
};

export const INCOMING_PAYMENT_TEXT: Record<IncomingPayment['state'], string> = {
  confirming: 'They say that they paid. We are checking it.',
  received: 'Received.',
  'not-confirmed': 'Money came in, but we cannot confirm that it is a new payment.',
};

/** How a try to pay ended, also when it ended before the review. */
export const PAY_ANSWER_TEXT: Record<PayAnswer, string> = {
  paid: 'Paid.',
  'on-its-way': 'Your payment is on its way.',
  unsure: UNSURE,
  'waiting-for-list': 'Their wallet is still sending its payment details. Try again in a minute.',
  'no-list': 'They do not share payment details with you yet. They must add you too.',
  'cannot-pay-this': 'This wallet cannot make this payment.',
  blocked: 'This person is blocked, so you cannot pay them.',
  'in-progress': 'An earlier payment is still on its way. Wait until it has ended.',
  'already-paid': 'This request is already paid.',
  'deadline-passed': 'The time to pay this request is over. Let them send you a new one.',
  rejected: 'You rejected this request. Let them send you a new one.',
  cancelled: 'This request was cancelled.',
  changed: 'The payment details changed. Close this, then try again.',
  offline: "Couldn't reach the network. Check your connection, then try again.",
  failed: 'The payment failed. They got no money.',
  other: "Couldn't make this payment. Try again later.",
};

/** For a request that still may be paid after the user's answer. */
export const DOUBT_SAVED_TEXT = 'Saved. You are still warned before you pay.';

/** Why the user's answer about a payment that may be made was not saved. Undefined when it was. */
export function doubtProblem(answer: DoubtAnswer): string | undefined {
  switch (answer) {
    case 'done':
      return undefined;
    case 'not-needed':
      return 'This wallet needs no answer about this request right now. Nothing was changed.';
    case 'in-progress':
    case 'offline':
      return PAY_ANSWER_TEXT[answer];
    default:
      return "Couldn't save your answer yet. Try again in a few minutes.";
  }
}

/** Why nobody could pay a request for this amount. Undefined for zero, which is no amount yet, and when it is fine. */
export function tooSmallText(asset: PaymentAsset, amount: bigint): string | undefined {
  const smallest = SMALLEST_PAYMENT[asset];
  if (amount === 0n || amount >= smallest) return undefined;
  return `Ask for at least ${formatAssetAmount(smallest, asset, { withSymbol: true })}. Less cannot be sent.`;
}

/** Whether the money of a request has arrived in each state. */
const MONEY_IS_HERE: Record<SentRequest['state'], boolean> = {
  sending: false,
  'not-sent': false,
  waiting: false,
  confirming: false,
  paid: true,
  'not-confirmed': true,
  'paid-too-late': true,
  rejected: false,
  cancelled: false,
};

/** Says where received Bitcoin is, because the balance does not show it. Undefined when there is none. */
export function separateBitcoinText({ asset, state }: Pick<SentRequest, 'asset' | 'state'>): string | undefined {
  return asset === 'btc' && MONEY_IS_HERE[state]
    ? 'This Bitcoin is on its own address. This wallet does not show it in the balance yet.'
    : undefined;
}

/** What the user agrees to when they go on. */
export function confirmationText(confirmation: PaymentConfirmation): string {
  switch (confirmation.kind) {
    case 'may-be-paid':
      return 'You may have paid this already. If you pay now, you may pay twice.';
    case 'may-be-cancelled':
      return 'They may have cancelled this request. This wallet may have missed the message.';
    case 'earlier-may-be-paid':
      return 'We never found out how an earlier payment to this person ended. It may have been made. If you pay now, you may pay twice.';
    case 'priced-by-rate':
      return `They asked for ${askedText(confirmation)}. The amount above comes from an exchange rate.`;
    case 'other-amount':
      return `They asked for ${askedText(confirmation)}. You pay the amount above instead.`;
  }
}

function askedText({ asked }: Extract<PaymentConfirmation, { asked: unknown }>): string {
  return `${asked.amount} ${asked.asset.toUpperCase()}`;
}

export type HistoryItem = {
  id: string;
  title: string;
  status: string;
  asset: PaymentAsset;
  amount: bigint;
  /** Null for a payment that is not received yet. */
  atMs: number | null;
  /** Set when the item is a request, which has a page of its own. */
  direction?: 'sent' | 'received';
};

/** The requests and payments with one person, the newest first. A payment of a request shows as that request. */
export function historyWith(people: PeopleSnapshot, pubky: string): HistoryItem[] {
  const items = [
    ...people.sentRequests
      .filter(({ payer }) => payer === pubky)
      .map((request) => historyItem(request, 'Your request', SENT_REQUEST_TEXT[request.state], request.createdAtMs, 'sent')),
    ...people.receivedRequests
      .filter(({ payee }) => payee === pubky)
      .map((request) => historyItem(request, 'Their request', RECEIVED_REQUEST_TEXT[request.state], request.createdAtMs, 'received')),
    ...people.outgoingPayments
      .filter(({ payee, requestId }) => payee === pubky && requestId === null)
      .map((payment) => historyItem(payment, 'Your payment', OUTGOING_PAYMENT_TEXT[payment.state], payment.createdAtMs)),
    ...people.incomingPayments
      .filter(({ payer }) => payer === pubky)
      .map((payment) => historyItem(payment, 'Their payment', INCOMING_PAYMENT_TEXT[payment.state], payment.receivedAtMs)),
  ];
  const time = ({ atMs }: HistoryItem) => atMs ?? Number.MAX_SAFE_INTEGER;
  return items.sort((a, b) => time(b) - time(a));
}

function historyItem(
  { id, asset, amount }: Pick<HistoryItem, 'id' | 'asset' | 'amount'>,
  title: string,
  status: string,
  atMs: number | null,
  direction?: HistoryItem['direction'],
): HistoryItem {
  return { id, asset, amount, title, status, atMs, direction };
}
