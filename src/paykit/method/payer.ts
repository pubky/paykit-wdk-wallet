// Makes the payments that Paykit asks for, and answers how they stand.
//
// The order is the whole point: sign, save, then broadcast. Until the signed
// transaction is on disk nothing is sent, so an attempt that stopped before
// that has moved no money. After that the network may have the transaction,
// whatever an error says, so the only repeat is to send the same bytes again.
//
// When the wallet closes, its database closes too. A `pay` that still runs then
// fails at the save, and sends nothing.
import { MethodError, MethodOutcome } from '@synonymdev/react-native-paykit';

import { ASSETS } from '../../wallet/assets';
import { recordSentTransaction } from '../../wallet/sentTransactions';
import { inSpendingTurn } from '../../wallet/spendingQueue';
import type { Attempt, AttemptJournal } from './attemptJournal';
import type { Payment, PaymentRail, SignedTransaction } from './rail';
import { withTimeLimit } from './timeLimit';

/** Paykit waits 30 seconds for `pay`, and 10 for a lookup. */
const PAY_LIMIT_MS = 20_000;
const LOOK_UP_LIMIT_MS = 8_000;
const PROGRESS_PAUSE_MS = 3_000;

export class Payer {
  private readonly rails: Map<string, PaymentRail>;
  /** The attempts that a `pay` of this object is working on. */
  private readonly running = new Set<string>();

  constructor(
    private readonly journal: AttemptJournal,
    rails: readonly PaymentRail[],
  ) {
    this.rails = new Map(rails.map((rail) => [rail.identifier, rail]));
  }

  /** Pays on the rail that `payment.endpoint` names. An attempt that is already known is only looked up. */
  async pay(payment: Payment): Promise<MethodOutcome> {
    const { attemptId, endpoint } = payment;
    // No await between this lookup and the insert, or two calls could both start the attempt.
    const known = this.find(attemptId);
    if (known) return this.outcomeOf(known);
    const rail = this.rails.get(endpoint);
    if (!rail) throw notSubmitted('this app does not pay this endpoint');

    // The wait for this payment's turn counts too.
    const timeLeft = startClock(PAY_LIMIT_MS);
    this.running.add(attemptId);
    try {
      this.journal.start(payment);
      return await takeTurn(rail, timeLeft, () => this.signSendAndWait(payment, rail, timeLeft));
    } catch (error) {
      return this.giveUp(attemptId, error);
    } finally {
      this.running.delete(attemptId);
    }
  }

  /** Undefined only when `pay` was never called with this ID. */
  async lookUp(attemptId: string): Promise<MethodOutcome | undefined> {
    const attempt = this.find(attemptId);
    return attempt && this.outcomeOf(attempt);
  }

  /** Whether a payment still needs to be looked up. */
  hasOpenPayments(): boolean {
    return this.journal.hasOpen();
  }

  /** Throws only when nothing was sent. */
  private async signSendAndWait(payment: Payment, rail: PaymentRail, timeLeft: () => number): Promise<MethodOutcome> {
    await this.requireNoOpenPayment(rail);
    const signed = await withTimeLimit(timeLeft(), () => rail.sign(payment));
    this.journal.saveSigned(payment.attemptId, signed);

    // Not a failure when this throws: the transaction may have gone out.
    await withTimeLimit(timeLeft(), () => rail.broadcast(signed))
      .finally(() => showInActivity(payment, signed, rail))
      .catch(() => {});

    let outcome = await this.askNetwork(payment, signed, rail, timeLeft());
    while (isPending(outcome) && timeLeft() > PROGRESS_PAUSE_MS) {
      await new Promise((resolve) => setTimeout(resolve, PROGRESS_PAUSE_MS));
      outcome = await this.askNetwork(payment, signed, rail, timeLeft());
    }
    return outcome;
  }

  /** Two open payments of one account could spend the same coins or use the same nonce. */
  private async requireNoOpenPayment(rail: PaymentRail): Promise<void> {
    for (const earlier of this.journal.signed(rail.identifier)) {
      if (isPending(await this.outcomeOf(earlier))) throw notSubmitted('an earlier payment is not settled yet');
    }
  }

  /** Answers NotSubmitted only when the journal agrees. Otherwise a later lookup decides. */
  private giveUp(attemptId: string, error: unknown): MethodOutcome {
    try {
      this.journal.markFailed(attemptId);
    } catch {
      return new MethodOutcome.Pending();
    }
    const explained = MethodError.instanceOf(error) && MethodError.NotSubmitted.instanceOf(error);
    throw explained ? error : notSubmitted('the payment could not be prepared');
  }

  private async outcomeOf(attempt: Attempt): Promise<MethodOutcome> {
    const { attemptId, endpoint } = attempt.payment;
    if (attempt.state === 'paid') return paid(attempt.proof, attempt.paidAtMs);
    if (attempt.state === 'failed') return new MethodOutcome.Failed();
    if (this.running.has(attemptId)) return new MethodOutcome.Pending();

    if (attempt.state === 'started') {
      // The app ended before the save, so nothing was sent.
      try {
        this.journal.markFailed(attemptId);
        return new MethodOutcome.Failed();
      } catch {
        return new MethodOutcome.Pending();
      }
    }

    // A build for another network cannot say anything about this payment.
    const rail = this.rails.get(endpoint);
    if (!rail) return new MethodOutcome.Pending();
    const timeLeft = startClock(LOOK_UP_LIMIT_MS);
    const outcome = await this.askNetwork(attempt.payment, attempt.signed, rail, timeLeft());
    // The network may never have had it, or may have dropped it.
    if (isPending(outcome)) await withTimeLimit(timeLeft(), () => rail.broadcast(attempt.signed)).catch(() => {});
    return outcome;
  }

  /** Never throws: without an answer, or without a place to save it, the payment stays pending. */
  private async askNetwork(
    payment: Payment,
    signed: SignedTransaction,
    rail: PaymentRail,
    limitMs: number,
  ): Promise<MethodOutcome> {
    try {
      const progress = await withTimeLimit(limitMs, () => rail.progress(payment, signed));
      switch (progress.state) {
        case 'paid':
          this.journal.markPaid(payment.attemptId, progress.proof, progress.paidAtMs);
          return paid(progress.proof, progress.paidAtMs);
        case 'failed':
          this.journal.markFailed(payment.attemptId);
          return new MethodOutcome.Failed();
        case 'waiting':
          return new MethodOutcome.Pending();
      }
    } catch {
      return new MethodOutcome.Pending();
    }
  }

  private find(attemptId: string): Attempt | undefined {
    try {
      return this.journal.find(attemptId);
    } catch {
      // "Not known" would let Paykit pay again.
      throw new MethodError.Unknown({ reason: 'the payment journal cannot be read' });
    }
  }
}

/** Counts down on a clock that does not jump when the phone's time is corrected. */
function startClock(limitMs: number): () => number {
  const end = performance.now() + limitMs;
  return () => end - performance.now();
}

/**
 * Waits until nothing else spends from the rail's account, but no longer than
 * the time left: a send from the Send screen has no time limit.
 */
function takeTurn<T>(rail: PaymentRail, timeLeft: () => number, work: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tooLate = () => notSubmitted('another payment is still being made');
    const timer = setTimeout(() => reject(tooLate()), timeLeft());
    inSpendingTurn(ASSETS[rail.asset].chain, async () => {
      clearTimeout(timer);
      // The attempt was given up, so it must not start now.
      if (timeLeft() <= 0) throw tooLate();
      return work();
    }).then(resolve, reject);
  });
}

/** Activity shows the payment from now on, before a history server lists it. */
function showInActivity({ address, amount }: Payment, { id }: SignedTransaction, { asset }: PaymentRail): void {
  const { chain } = ASSETS[asset];
  recordSentTransaction({
    id: `${chain}:${id}:local:${asset}`,
    chain,
    asset,
    direction: 'out',
    amount,
    hash: id,
    counterpartyAddress: address,
    timestamp: Date.now(),
    status: 'pending',
  });
}

function paid(proof: Record<string, string>, paidAtMs: number | undefined): MethodOutcome {
  return new MethodOutcome.Paid({
    // A copy, so that the buffer holds these bytes only.
    proofJson: new Uint8Array(new TextEncoder().encode(JSON.stringify(proof))).buffer,
    paidAtMs: paidAtMs === undefined ? undefined : BigInt(paidAtMs),
  });
}

function isPending(outcome: MethodOutcome): boolean {
  return MethodOutcome.Pending.instanceOf(outcome);
}

function notSubmitted(reason: string): MethodError {
  return new MethodError.NotSubmitted({ reason });
}
