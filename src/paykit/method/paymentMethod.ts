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

import { BTC_NETWORK, EVM_NETWORK } from '../../config/wdk';
import { fromPaykitDecimal, SMALLEST_PAYMENT } from '../../wallet/amounts';
import { ASSETS } from '../../wallet/assets';
import { identityToPubky } from '../homeserver';
import type { SqlDatabase } from '../store';
// Not from ../store: that loads expo-sqlite, which unit tests do not have.
import { copyToBuffer } from '../store/copyToBuffer';
import { AttemptJournal, type SettledAs } from './attemptJournal';
import { hasTransactions } from './bitcoin/bitcoinChain';
import { BitcoinRail } from './bitcoin/bitcoinRail';
import { scriptOf } from './bitcoin/script';
import { IssuedAddresses } from './issuedAddresses';
import { notSubmitted } from './notSubmitted';
import { LONGEST_COMPLETION_MS, Payer } from './payer';
import type { Payment, PaymentRail, ProofToCheck } from './rail';
import { withTimeLimit } from './timeLimit';
import { UsdtRail } from './usdt/usdtRail';
import { addressAt } from './wdkAccounts';

/** Paykit waits 10 seconds for a check of a proof. */
const CHECK_LIMIT_MS = 8_000;

/** WDK has no time limit of its own. */
const ADDRESS_LIMIT_MS = 5_000;

const HOUR_MS = 60n * 60n * 1000n;

/** What the app may see of the journal: how a payment stands, when it started, and when something changes. */
export type JournalView = Pick<AttemptJournal, 'stateOf' | 'startedAtMs' | 'onChange'>;

/**
 * Give `method` to Paykit. `addresses` gives out the addresses for being paid in
 * Bitcoin. In USD₮, every payment goes to `ownUsdtAddress`. `wasRestored` says
 * whether the database ever came from a backup, also while that runs. `settledAs`
 * says how the user called a payment without a clear end, so that it holds up no
 * other.
 */
export function createPaymentMethod(
  database: SqlDatabase,
  wasRestored: () => boolean,
  settledAs?: SettledAs,
): {
  method: WdkPaymentMethod;
  addresses: IssuedAddresses;
  journal: JournalView;
  ownUsdtAddress: () => Promise<string>;
} {
  const addresses = new IssuedAddresses(database, {
    addressAt: (accountIndex) => addressAt(BTC_NETWORK, accountIndex),
    hasTransactions,
    scriptOf,
  });
  const bitcoin = new BitcoinRail((payer, script) => addresses.wasGivenInList(payer, script));
  const journal = new AttemptJournal(database, settledAs);
  return {
    method: new WdkPaymentMethod(journal, [bitcoin, new UsdtRail()], wasRestored),
    addresses,
    journal,
    ownUsdtAddress: () => withTimeLimit(ADDRESS_LIMIT_MS, () => addressAt(EVM_NETWORK, 0)),
  };
}

export class WdkPaymentMethod implements PaymentMethod {
  readonly declaration = MethodDeclaration.create({
    // The journal is never pruned, so there is no retention time.
    idempotent: true,
    idempotencyRetentionMs: undefined,
    history: true,
    historyRetentionMs: undefined,
    // The backup holds the journal, and the chain shows how its payments ended. For one made after the
    // backup, a restored phone answers Pending, so Paykit never takes it as not made. With false, Paykit
    // would not believe the chain either: the payee of a restored payment gets no proof until the user answers.
    historySurvivesRestore: true,
    longestCompletionMs: BigInt(LONGEST_COMPLETION_MS),
    // A block can be dated up to two hours before it was made.
    paymentTimeToleranceMs: 2n * HOUR_MS,
  });
  readonly endpoints: EndpointSupport[];

  private readonly rails: Map<string, PaymentRail>;
  private readonly payer: Payer;

  constructor(
    private readonly journal: AttemptJournal,
    rails: readonly PaymentRail[],
    wasRestored: () => boolean,
  ) {
    this.rails = new Map(rails.map((rail) => [rail.identifier, rail]));
    this.payer = new Payer(journal, rails, wasRestored);
    this.endpoints = rails.map(({ identifier, asset, statesPayer }) =>
      EndpointSupport.create({ identifier, fractionDigits: ASSETS[asset].decimals, statesPayer }),
    );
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

  pay(payment: MethodPayment): Promise<MethodOutcome> {
    return this.payer.pay(payment.attemptId, () => withMethodErrors(() => this.readPayment(payment)));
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
      return id && copyToBuffer(id);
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

/** Undefined unless it is an amount in the rail's asset that WDK can send exactly. */
function baseUnitsOf({ asset, value }: Amount, rail: PaymentRail): bigint | undefined {
  if (asset !== rail.asset) return undefined;
  const parsed = fromPaykitDecimal(value, rail.asset);
  return parsed.ok && parsed.value >= SMALLEST_PAYMENT[rail.asset] ? parsed.value : undefined;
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
