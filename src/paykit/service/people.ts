// Contacts, requests and payments in one place: one snapshot for the screens,
// the calls that the user makes, and the work that the host loop asks for.
import type { NativeWalletInterface } from '@synonymdev/react-native-paykit';

import { createSerialQueue } from '../../serialQueue';
import type { JournalView } from '../method';
import type { IssuedAddresses } from '../method/issuedAddresses';
import type { SqlDatabase } from '../store';
import { ContactRecords } from './contactRecords';
import { Contacts } from './contacts';
import { CreditRecords } from './creditRecords';
import type { HostDuties } from './hostLoop';
import { OrderRecords } from './orderRecords';
import { logPaykitError } from './paykitErrors';
import { Paying, type PayAnswer, type PaymentPreview } from './paying';
import { PaymentRecords } from './paymentRecords';
import type { AddContactResult, PaymentConfirmation, PaymentReview, PeopleSnapshot } from './peopleTypes';
import { Selling, type NewRequest } from './selling';

export type PeopleOptions = {
  database: SqlDatabase;
  /** Bare z-base-32. */
  ownPubky: string;
  addresses: Pick<IssuedAddresses, 'issue'>;
  journal: JournalView;
  /** Give it a time limit. */
  ownUsdtAddress: () => Promise<string>;
  randomBytes: (length: number) => Uint8Array;
  resumeSoon: () => void;
};

export class People {
  /** For the host loop only. */
  readonly duties: HostDuties = {
    matchOrders: (wholeRead) => this.selling.matchOrders(wholeRead),
    credit: () => this.selling.credit(),
    syncContacts: () => this.contacts.sync(),
    takeOutcomes: () => this.paying.takeOutcomes(),
    refresh: () => this.refresh(),
  };

  private readonly contacts: Contacts;
  private readonly selling: Selling;
  private readonly paying: Paying;
  private snapshot: PeopleSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly inTurn = createSerialQueue();
  /** The refresh that has not started yet. */
  private nextRefresh: Promise<void> | undefined;

  constructor(wallet: NativeWalletInterface, options: PeopleOptions) {
    const { database, ownPubky, addresses, journal, ownUsdtAddress, randomBytes, resumeSoon } = options;
    this.contacts = new Contacts(wallet, new ContactRecords(database), ownPubky, ownUsdtAddress);
    this.selling = new Selling(
      wallet,
      new OrderRecords(database),
      new CreditRecords(database),
      addresses,
      ownUsdtAddress,
      randomBytes,
    );
    this.paying = new Paying(wallet, new PaymentRecords(database), journal, resumeSoon);
    this.snapshot = {
      contacts: this.contacts.all(),
      sentRequests: [],
      receivedRequests: [],
      outgoingPayments: this.paying.payments(),
      incomingPayments: [],
    };
    // Paykit waits for the call that reports this, so this must not wait for Paykit.
    journal.onChange(() => this.refreshSoon());
  }

  readonly getSnapshot = (): PeopleSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Brings the snapshot up to date, and waits for nothing. */
  refreshSoon(): void {
    void this.refresh().catch(logPaykitError);
  }

  addContact(pubky: string, name: string): AddContactResult {
    const result = this.contacts.add(pubky, name);
    this.refreshSoon();
    // Shares the list now. The host loop tries again if this fails.
    if (result === 'added') void this.thenRefresh(this.contacts.sync()).catch(logPaykitError);
    return result;
  }

  renameContact(pubky: string, name: string): void {
    this.contacts.rename(pubky, name);
    this.refreshSoon();
  }

  /** Throws a PaykitError if it fails. The contact stays then. */
  removeContact(pubky: string): Promise<void> {
    return this.thenRefresh(this.contacts.remove(pubky));
  }

  /** Answers the request's ID. Throws a PaykitError if it was not sent. */
  ask(request: NewRequest): Promise<string> {
    return this.thenRefresh(this.selling.ask(request));
  }

  /** Throws a PaykitError if it fails. */
  cancelRequest(id: string): Promise<void> {
    return this.thenRefresh(this.selling.cancel(id));
  }

  /** Throws a PaykitError if it fails. */
  rejectRequest(id: string): Promise<void> {
    return this.thenRefresh(this.paying.reject(id));
  }

  previewRequest(id: string): Promise<PaymentPreview> {
    return this.paying.previewRequest(id);
  }

  /** For a payment without a request, which is always in USD₮. */
  previewContact(pubky: string, usdtAmount: bigint): Promise<PaymentPreview> {
    return this.paying.previewContact(pubky, usdtAmount);
  }

  /** Goes on with a preview after the user agreed to its warning. */
  confirmWarning(warning: PaymentConfirmation): Promise<PaymentPreview> {
    return this.paying.confirmWarning(warning);
  }

  /** Shows the payment as it is now, after `pay` answered `changed`. */
  previewAgain(review: PaymentReview): Promise<PaymentPreview> {
    return this.paying.previewAgain(review);
  }

  /** Call it only when the user approves the review. */
  pay(review: PaymentReview): Promise<PayAnswer> {
    return this.thenRefresh(this.paying.pay(review));
  }

  private async thenRefresh<Result>(action: Promise<Result>): Promise<Result> {
    try {
      return await action;
    } finally {
      this.refreshSoon();
    }
  }

  /** Calls that come before the next refresh has started share it. */
  private refresh(): Promise<void> {
    this.nextRefresh ??= this.inTurn(async () => {
      this.nextRefresh = undefined;
      await this.paying.refresh();
      const [activity, receivedRequests] = await Promise.all([this.selling.activity(), this.paying.requests()]);
      const next: PeopleSnapshot = {
        contacts: this.contacts.all(),
        sentRequests: activity.requests,
        receivedRequests,
        outgoingPayments: this.paying.payments(),
        incomingPayments: activity.paymentsWithoutRequest,
      };
      if (isSame(next, this.snapshot)) return;
      this.snapshot = next;
      this.listeners.forEach((listener) => listener());
    });
    return this.nextRefresh;
  }
}

function isSame(a: PeopleSnapshot, b: PeopleSnapshot): boolean {
  // JSON cannot hold a bigint.
  const textOf = (snapshot: PeopleSnapshot) =>
    JSON.stringify(snapshot, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value));
  return textOf(a) === textOf(b);
}
