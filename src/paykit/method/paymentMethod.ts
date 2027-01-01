// The payment method that this wallet gives to Paykit: it pays, and checks
// payments, in Bitcoin and USD₮ through Tether WDK.
//
// This file only translates. Each rail knows one way to pay, and the payer
// makes sure that nothing is paid twice. What Paykit expects of every call is
// in its bindings: `PaymentMethod` in @synonymdev/react-native-paykit.
import {
  EndpointSource,
  EndpointSupport,
  MethodDeclaration,
  MethodError,
  MethodTransfer,
  PaidFor,
  SelectedEndpoints,
  type Amount,
  type EndpointCandidate,
  type MethodOutcome,
  type MethodPayment,
  type MethodProof,
  type MethodTransferInterface,
  type PaymentMethod,
} from '@synonymdev/react-native-paykit';

import { BTC_NETWORK } from '../../config/wdk';
import { fromPaykitDecimal } from '../../wallet/amounts';
import { identityToPubky } from '../homeserver';
import type { SqlDatabase } from '../store';
import { AttemptJournal } from './attemptJournal';
import { hasTransactions } from './bitcoin/bitcoinChain';
import { createBitcoinRail } from './bitcoin/bitcoinRail';
import { scriptOf } from './bitcoin/script';
import { IssuedAddresses } from './issuedAddresses';
import { Payer } from './payer';
import type { Payment, PaymentRail, ProofToCheck } from './rail';
import { withTimeLimit } from './timeLimit';
import { UsdtRail } from './usdt/usdtRail';
import { addressAt } from './wdkAccounts';

/** Paykit waits 10 seconds for a check of a proof. */
const CHECK_LIMIT_MS = 8_000;

const HOUR_MS = 60n * 60n * 1000n;

/** Give `method` to Paykit. `addresses` gives out the addresses for being paid in Bitcoin. */
export function createPaymentMethod(database: SqlDatabase): { method: WdkPaymentMethod; addresses: IssuedAddresses } {
  const addresses = new IssuedAddresses(database, {
    addressAt: (accountIndex) => addressAt(BTC_NETWORK, accountIndex),
    hasTransactions,
    scriptOf,
  });
  const bitcoin = createBitcoinRail((payer, script) => addresses.wasGivenInList(payer, script));
  return { method: new WdkPaymentMethod(new AttemptJournal(database), [bitcoin, new UsdtRail()]), addresses };
}

export class WdkPaymentMethod implements PaymentMethod {
  readonly declaration = MethodDeclaration.create({
    // The journal is never pruned, so there is no retention time. It is not in any backup.
    idempotent: true,
    idempotencyRetentionMs: undefined,
    history: true,
    historyRetentionMs: undefined,
    historySurvivesRestore: false,
    longestCompletionMs: 24n * HOUR_MS,
    // A block can be dated up to two hours before it was made.
    paymentTimeToleranceMs: 2n * HOUR_MS,
  });
  readonly endpoints: EndpointSupport[];

  private readonly rails: Map<string, PaymentRail>;
  private readonly payer: Payer;

  constructor(
    private readonly journal: AttemptJournal,
    rails: readonly PaymentRail[],
  ) {
    this.rails = new Map(rails.map((rail) => [rail.identifier, rail]));
    this.payer = new Payer(journal, rails);
    this.endpoints = rails.map(({ identifier, fractionDigits, statesPayer }) =>
      EndpointSupport.create({ identifier, fractionDigits, statesPayer }),
    );
  }

  /** Whether a payment is not settled, so that Paykit should look it up again. */
  hasOpenPayments(): boolean {
    return this.payer.hasOpenPayments();
  }

  selectEndpoints(candidates: EndpointCandidate[], requestedAmount: Amount | undefined): SelectedEndpoints {
    return withMethodErrors(() => {
      const isAsked = ({ identifier }: EndpointCandidate) => this.rails.get(identifier)?.asset === requestedAmount?.asset;
      const payable = candidates.filter((candidate) => this.canPay(candidate));
      // The sort keeps Paykit's order among equals. Another asset stays in:
      // Paykit may have a rate for it, and asks `transfer` about the amount.
      payable.sort((a, b) => Number(isAsked(b)) - Number(isAsked(a)));
      return SelectedEndpoints.create({
        payable: payable.map(({ id }) => id),
        // Everything that decides is on this phone, so there is never a "maybe".
        undecided: [],
      });
    });
  }

  transfer(endpoint: string, payload: string, amount: Amount): MethodTransferInterface {
    const rail = this.railFor(endpoint);
    if (rail.readAddress(payload) === undefined || baseUnitsOf(amount, rail) === undefined) {
      throw notSubmitted('this amount cannot be paid to this endpoint');
    }
    // Exactly the amount that `pay` then sends. The network fee comes on top.
    return new MethodTransfer(amount);
  }

  async pay(payment: MethodPayment): Promise<MethodOutcome> {
    // The journal first: a known attempt may have been sent, so "NotSubmitted"
    // would be wrong also when this build could not make the payment. No await
    // before `payer.pay`, or a second call with the same ID could get in between.
    const read = () => this.journal.find(payment.attemptId)?.payment ?? this.readPayment(payment);
    return this.payer.pay(withMethodErrors(read));
  }

  payment(attemptId: string): Promise<MethodOutcome | undefined> {
    return this.payer.lookUp(attemptId);
  }

  /** Undefined: this wallet supplies no account-wide history. Paykit then asks `payment` about each attempt. */
  async allowanceHistory(): Promise<undefined> {
    return undefined;
  }

  async verify(proof: MethodProof): Promise<bigint | undefined> {
    const paidAtMs = await check(() => this.railFor(proof.endpoint).verify(readProof(proof)));
    return paidAtMs === undefined ? undefined : BigInt(paidAtMs);
  }

  paidBy(proof: MethodProof, sender: ArrayBuffer): Promise<boolean> {
    return check(() => this.railFor(proof.endpoint).paidBy({ ...readProof(proof), payer: identityToPubky(sender) }));
  }

  settlementId(endpoint: string, proofJson: ArrayBuffer): ArrayBuffer | undefined {
    return withMethodErrors(() => {
      const id = this.railFor(endpoint).settlementId(parseJson(proofJson));
      // A copy, so that the buffer holds these bytes only.
      return id && new Uint8Array(id).buffer;
    });
  }

  private canPay({ identifier, payload, source, paidFor }: EndpointCandidate): boolean {
    const rail = this.rails.get(identifier);
    const address = rail?.readAddress(payload);
    if (!rail || address === undefined) return false;
    // Without the payer in the proof, a payee knows who paid only by the
    // address. Anyone can pay a public one, so it credits no request.
    if (!rail.statesPayer && source === EndpointSource.Public && paidFor !== PaidFor.Unrequested) return false;
    return !this.isUsedUp(rail, address);
  }

  /** For the same reason, such an address is for one payment: the payee could not credit a second one. */
  private isUsedUp(rail: PaymentRail, address: string): boolean {
    return !rail.statesPayer && this.journal.hasPaidTo(rail.identifier, address);
  }

  private readPayment({ attemptId, endpoint, payer, payee, payload, amount }: MethodPayment): Payment {
    const rail = this.rails.get(endpoint);
    const address = rail?.readAddress(payload);
    const units = rail && baseUnitsOf(amount, rail);
    if (!rail || address === undefined || units === undefined) throw notSubmitted('this wallet cannot make this payment');
    // Again, because another payment may have used it since `selectEndpoints`.
    if (this.isUsedUp(rail, address)) throw notSubmitted('this address was already paid');
    return {
      attemptId,
      endpoint,
      payer: identityToPubky(payer),
      payee: identityToPubky(payee),
      address,
      amount: units,
    };
  }

  /** A build for another network has other endpoints. That says nothing about a payment there, so it is no refusal. */
  private railFor(endpoint: string): PaymentRail {
    const rail = this.rails.get(endpoint);
    if (!rail) throw new MethodError.Unknown({ reason: 'this build does not know the endpoint' });
    return rail;
  }
}

/** Undefined unless it is an amount above zero, in the rail's asset, that the rail can send exactly. */
function baseUnitsOf({ asset, value }: Amount, rail: PaymentRail): bigint | undefined {
  if (asset !== rail.asset) return undefined;
  const parsed = fromPaykitDecimal(value, rail.asset);
  return parsed.ok && parsed.value > 0n ? parsed.value : undefined;
}

function readProof({ payer, payee, payload, amount, paidFor, proofJson }: MethodProof): ProofToCheck {
  return {
    payer: identityToPubky(payer),
    payee: identityToPubky(payee),
    payload,
    asset: amount.asset,
    amount: amount.value,
    requested: paidFor !== PaidFor.Unrequested,
    proof: parseJson(proofJson),
  };
}

/** Undefined for bytes that are no JSON. The rails refuse that, as any proof they cannot read. */
function parseJson(bytes: ArrayBuffer): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

/** Runs a check of a proof. Without an answer in time it throws Unknown, and Paykit asks again later. */
async function check<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await withTimeLimit(CHECK_LIMIT_MS, ask);
  } catch (error) {
    throw methodErrorFrom(error);
  }
}

function withMethodErrors<T>(answer: () => T): T {
  try {
    return answer();
  } catch (error) {
    throw methodErrorFrom(error);
  }
}

/** Any other error may hold an address or an amount, so it goes no further. */
function methodErrorFrom(error: unknown): MethodError {
  return MethodError.instanceOf(error) ? error : new MethodError.Unknown({ reason: 'the payment method cannot say now' });
}

function notSubmitted(reason: string): MethodError {
  return new MethodError.NotSubmitted({ reason });
}
