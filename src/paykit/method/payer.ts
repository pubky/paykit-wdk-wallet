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
import { recordOutgoingSend } from '../../wallet/sentTransactions';
import { inSpendingTurn, StillSendingError } from '../../wallet/spendingQueue';
import { copyToBuffer } from '../store/copyToBuffer';
import type { Attempt, AttemptJournal, SignedAttempt } from './attemptJournal';
import { notSubmitted } from './notSubmitted';
import type { Payment, PaymentRail, Progress, SignedTransaction } from './rail';
import { withTimeLimit } from './timeLimit';

/**
 * After this long Paykit no longer expects a payment to complete, so the saved
 * transaction is not sent again.
 */
export const LONGEST_COMPLETION_MS = 24 * 60 * 60 * 1000;

/** Whether an open payment that started then may still be sent again. */
export function mayBeSentAgain(startedAtMs: number): boolean {
  return Date.now() - startedAtMs < LONGEST_COMPLETION_MS;
}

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
    private readonly wasRestored: () => boolean,
  ) {
    this.rails = new Map(rails.map((rail) => [rail.identifier, rail]));
  }

  /**
   * Pays on the rail that the payment's `endpoint` names. An attempt that is
   * already known is only looked up, also when `readPayment` would throw: it may
   * have been sent, so "NotSubmitted" would be wrong.
   */
  async pay(attemptId: string, readPayment: () => Payment): Promise<MethodOutcome> {
    // No await between this lookup and the insert, or two calls could both start the attempt.
    const known = this.find(attemptId);
    if (known) return this.outcomeOf(known);
    const payment = readPayment();
    const rail = this.rails.get(payment.endpoint);
    if (!rail) throw notSubmitted('this app does not pay this endpoint');

    // The wait for this payment's turn counts too.
    const timeLeft = startClock(PAY_LIMIT_MS);
    this.running.add(attemptId);
    try {
      this.journal.start(payment);
      const signed = await this.sendInTurn(payment, rail, timeLeft);
      // The next payment does not have to wait for this one's result.
      return await this.waitForResult(payment, signed, rail, timeLeft);
    } catch (error) {
      return this.giveUp(attemptId, error);
    } finally {
      this.running.delete(attemptId);
    }
  }

  /**
   * Undefined only when `pay` was never called with this ID. A restored phone
   * cannot know that, because its journal lacks what was paid after the backup.
   */
  async lookUp(attemptId: string): Promise<MethodOutcome | undefined> {
    const attempt = this.find(attemptId);
    if (attempt) return this.outcomeOf(attempt);
    return this.mayBeMissing() ? new MethodOutcome.Pending() : undefined;
  }

  /**
   * Answers once the transaction was sent, or when the time is up: it may then
   * still go out. Throws only when nothing was sent. The turn itself lasts until
   * the broadcast has really ended, or the next payment could pick the same coins.
   */
  private sendInTurn(payment: Payment, rail: PaymentRail, timeLeft: () => number): Promise<SignedTransaction> {
    return new Promise((resolve, reject) => {
      const send = async () => {
        if (rail.waitsForEarlier) await this.requireNoOpenPayment(rail, payment.address);
        // An older open transaction is not sent again, so the new one may take its place.
        const earlier = this.journal.lastSent(rail.identifier, Date.now() - LONGEST_COMPLETION_MS);
        const signed = await withTimeLimit(timeLeft(), () => rail.sign(payment, earlier));
        this.journal.saveSigned(payment.attemptId, signed);
        // Activity shows it from now on, before a history server lists it.
        recordOutgoingSend({ asset: rail.asset, hash: signed.id, to: payment.address, amount: payment.amount });

        // Not a failure when this throws: the transaction may have gone out.
        const broadcast = rail.broadcast(signed).catch(() => {});
        void withTimeLimit(timeLeft(), () => broadcast)
          .catch(() => {})
          .then(() => resolve(signed));
        await broadcast;
      };
      inSpendingTurn(ASSETS[rail.asset].chain, send, timeLeft()).catch(reject);
    });
  }

  /** Never throws. */
  private async waitForResult(
    payment: Payment,
    signed: SignedTransaction,
    rail: PaymentRail,
    timeLeft: () => number,
  ): Promise<MethodOutcome> {
    let progress = await this.askNetwork(payment, signed, rail, timeLeft());
    while (progress.state === 'waiting' && timeLeft() > PROGRESS_PAUSE_MS) {
      await new Promise((resolve) => setTimeout(resolve, PROGRESS_PAUSE_MS));
      progress = await this.askNetwork(payment, signed, rail, timeLeft());
    }
    return outcomeFrom(progress);
  }

  private async requireNoOpenPayment(rail: PaymentRail, address: string): Promise<void> {
    for (const earlier of this.journal.signed(rail.identifier)) {
      // Its `pay` may still wait for the result, so this asks the network and not `outcomeOf`.
      const { state } = await this.progressOf(earlier, rail);
      // The user's answer counts once this app no longer sends the transaction again.
      const isSettled =
        this.journal.settledAs(earlier.payment.attemptId) !== undefined && !mayBeSentAgain(earlier.startedAtMs);
      if (state === 'waiting' && !isSettled) throw notSubmitted('an earlier payment is not settled yet');
      // The user can have called it not paid, and the network shows only now that it was.
      if (state === 'paid' && earlier.payment.address === address) throw notSubmitted('this address was already paid');
    }
  }

  /** Answers NotSubmitted only when the journal agrees. Otherwise a later lookup decides. */
  private giveUp(attemptId: string, error: unknown): MethodOutcome {
    try {
      this.journal.markFailed(attemptId);
    } catch {
      return new MethodOutcome.Pending();
    }
    if (error instanceof StillSendingError) throw notSubmitted('another payment is still being sent');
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
    return outcomeFrom(await this.progressOf(attempt, rail));
  }

  /** Asks the network, and sends the transaction again when that makes sense. Nobody waits for the sending. */
  private async progressOf(attempt: SignedAttempt, rail: PaymentRail): Promise<Progress> {
    const progress = await this.askNetwork(attempt.payment, attempt.signed, rail, LOOK_UP_LIMIT_MS);
    if (progress.state === 'waiting' && progress.sendAgain && mayBeSentAgain(attempt.startedAtMs)) {
      void this.sendAgain(attempt, rail).catch(() => {});
    }
    return progress;
  }

  /** In a turn, and asks once more there: a send that had the turn before may have taken the same coins or nonce. */
  private sendAgain({ payment, signed }: SignedAttempt, rail: PaymentRail): Promise<void> {
    return inSpendingTurn(ASSETS[rail.asset].chain, async () => {
      const progress = await this.askNetwork(payment, signed, rail, LOOK_UP_LIMIT_MS);
      if (progress.state === 'waiting' && progress.sendAgain) await rail.broadcast(signed);
    });
  }

  /** Never throws: without an answer, or without a place to save it, the payment stays pending. */
  private async askNetwork(
    payment: Payment,
    signed: SignedTransaction,
    rail: PaymentRail,
    limitMs: number,
  ): Promise<Progress> {
    try {
      const progress = await withTimeLimit(limitMs, () => rail.progress(payment, signed));
      if (progress.state === 'paid') this.journal.markPaid(payment.attemptId, progress.proof, progress.paidAtMs);
      if (progress.state === 'failed') this.journal.markFailed(payment.attemptId);
      return progress;
    } catch {
      return { state: 'waiting', sendAgain: false };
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

  /** Whether the journal can lack an attempt that was made. */
  private mayBeMissing(): boolean {
    try {
      return this.wasRestored();
    } catch {
      throw new MethodError.Unknown({ reason: 'it cannot be read whether this phone was restored' });
    }
  }
}

/** Counts down on a clock that does not jump when the phone's time is corrected. */
function startClock(limitMs: number): () => number {
  const end = performance.now() + limitMs;
  return () => end - performance.now();
}

function paid(proof: Record<string, string>, paidAtMs: number | undefined): MethodOutcome {
  return new MethodOutcome.Paid({
    proofJson: copyToBuffer(new TextEncoder().encode(JSON.stringify(proof))),
    paidAtMs: paidAtMs === undefined ? undefined : BigInt(paidAtMs),
  });
}

function outcomeFrom(progress: Progress): MethodOutcome {
  switch (progress.state) {
    case 'paid':
      return paid(progress.proof, progress.paidAtMs);
    case 'failed':
      return new MethodOutcome.Failed();
    case 'waiting':
      return new MethodOutcome.Pending();
  }
}
