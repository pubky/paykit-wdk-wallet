// What the screens show of contacts, requests and payments: plain data, and no
// Paykit types.
//
// A pubky is bare z-base-32. An `id` is hex. An `amount` is in the asset's
// smallest unit.
import type { AssetId } from '../../wallet/assets';

/** The assets that Paykit payments use here. */
export type PaymentAsset = Exclude<AssetId, 'eth'>;

export type Contact = {
  pubky: string;
  name: string;
  /** `linked` once the contact's wallet has accepted a message of ours. Paykit cannot tell more. */
  state: 'linking' | 'linked';
};

export type AddContactResult = 'added' | 'not-a-pubky' | 'own-pubky' | 'already-a-contact';

/** A Payment Request that we sent. */
export type SentRequest = {
  /** Its Payment Reference. */
  id: string;
  payer: string;
  asset: PaymentAsset;
  amount: bigint;
  /** Empty when there is none. */
  note: string;
  state:
    /** Not known yet whether it was sent. */
    | 'sending'
    | 'not-sent'
    | 'waiting'
    /** A proof of payment came in, and we cannot confirm it yet. */
    | 'confirming'
    | 'paid'
    /** The money is here, but Paykit cannot rule out that it was counted before. */
    | 'not-confirmed'
    | 'paid-too-late'
    | 'rejected'
    | 'cancelled';
  /** What the payer wrote when they stopped it. Empty when there is none. */
  stopReason: string;
  createdAtMs: number;
};

/** A Payment Request that we received. */
export type ReceivedRequest = {
  id: string;
  payee: string;
  asset: PaymentAsset;
  amount: bigint;
  /** Empty when there is none. */
  note: string;
  state:
    | 'open'
    | 'on-its-way'
    /** Our own payment of it has no clear end yet. Do not pay again. */
    | 'unsure'
    /** An earlier try, also of another app of the user, may have paid it. The user can still pay, after a warning. */
    | 'may-be-paid'
    | 'paid'
    | 'rejected'
    | 'cancelled'
    | 'expired'
    | 'cannot-pay';
  /** What the payee wrote when they stopped it. Empty when there is none. */
  stopReason: string;
  createdAtMs: number;
};

/** A payment that we made through Paykit. */
export type OutgoingPayment = {
  id: string;
  payee: string;
  /** Null for a payment without a request. */
  requestId: string | null;
  asset: PaymentAsset;
  amount: bigint;
  /** `unsure` means that nobody can say yet whether money moved. */
  state: 'on-its-way' | 'unsure' | 'paid' | 'failed';
  /** When our payment method started it, or when we first saw it if the method does not know it. */
  createdAtMs: number;
};

/** A payment that we received without a request. */
export type IncomingPayment = {
  id: string;
  payer: string;
  asset: PaymentAsset;
  amount: bigint;
  state: 'confirming' | 'received' | 'not-confirmed';
  /** Null until it is received. */
  receivedAtMs: number | null;
};

/** Everything that the screens show of contacts, requests and payments. */
export type PeopleSnapshot = {
  contacts: Contact[];
  sentRequests: SentRequest[];
  receivedRequests: ReceivedRequest[];
  outgoingPayments: OutgoingPayment[];
  /** Only those without a request. The others show in `sentRequests`. */
  incomingPayments: IncomingPayment[];
};

/** What the user sees before they pay. */
export type PaymentReview = {
  payee: string;
  asset: PaymentAsset;
  /** What is sent. The network fee comes on top. */
  amount: bigint;
  address: string;
  /** What the user must agree to. Show each one. */
  confirmations: PaymentConfirmation[];
};

export type PaymentConfirmation =
  | { kind: 'may-be-paid' }
  | { kind: 'may-be-cancelled' }
  /** For a payment without a request: an earlier payment to this person, with or without one, never got a clear end. */
  | { kind: 'earlier-may-be-paid' }
  /** The review's amount is not the one that was asked for. */
  | { kind: 'priced-by-rate' | 'other-amount'; asked: { asset: string; amount: string } };

export type PaymentFailure =
  /** A newer Private Payment List of the contact is on its way. */
  | 'waiting-for-list'
  /** The contact shares no Private Payment List with us. */
  | 'no-list'
  | 'cannot-pay-this'
  | 'blocked'
  /** An earlier payment is still open. */
  | 'in-progress'
  | 'already-paid'
  | 'deadline-passed'
  | 'rejected'
  | 'cancelled'
  /** It can no longer be paid as it was shown. Show a new review. */
  | 'changed'
  | 'offline'
  /** No money moved. */
  | 'failed'
  /** It may have worked. Do not pay again. */
  | 'unsure'
  | 'other';
