// A rail without a network. Each test says what the network answers. The
// identifier starts with the asset: "btc-test", "usdt-test".
import type { Payment, PaymentRail, Progress, ProofToCheck, SignedTransaction } from '../rail';

export class FakeRail implements PaymentRail {
  readonly asset: 'btc' | 'usdt';
  readonly statesPayer: boolean;
  readonly waitsForEarlier: boolean;

  /** Every call, in order: "sign 1", "broadcast raw-1", "progress tx-1". */
  readonly calls: string[] = [];
  /** What the last `sign` was told about earlier transactions. */
  earlier: SignedTransaction[] = [];
  signing: (payment: Payment) => Promise<void> = async () => {};
  broadcasting: (signed: SignedTransaction) => Promise<void> = async () => {};
  network: (signed: SignedTransaction) => Promise<Progress> = async () => ({ state: 'waiting', sendAgain: true });

  constructor(readonly identifier = 'btc-test') {
    this.asset = identifier.startsWith('usdt') ? 'usdt' : 'btc';
    this.statesPayer = this.asset === 'usdt';
    this.waitsForEarlier = this.asset === 'btc';
  }

  async sign(payment: Payment, earlier: SignedTransaction[]): Promise<SignedTransaction> {
    this.earlier = earlier;
    this.calls.push(`sign ${payment.attemptId}`);
    await this.signing(payment);
    return { id: `tx-${payment.attemptId}`, raw: `raw-${payment.attemptId}` };
  }

  broadcast(signed: SignedTransaction): Promise<void> {
    this.calls.push(`broadcast ${signed.raw}`);
    return this.broadcasting(signed);
  }

  progress(_payment: Payment, signed: SignedTransaction): Promise<Progress> {
    this.calls.push(`progress ${signed.id}`);
    return this.network(signed);
  }

  countOf(call: string): number {
    return this.calls.filter((made) => made === call).length;
  }

  readAddress = (payload: string) => (payload.startsWith('address') ? payload : undefined);
  verify = jest.fn(async (_proof: ProofToCheck): Promise<number | undefined> => undefined);
  paidBy = jest.fn(async (_proof: ProofToCheck) => false);
  settlementId = jest.fn((_proof: unknown): Uint8Array | undefined => undefined);
}

export function paymentFor(attemptId: string, endpoint = 'btc-test'): Payment {
  // More than SQLite's integers hold.
  return { attemptId, endpoint, payer: 'ana', payee: 'ben', address: `address-${attemptId}`, amount: 2n ** 70n };
}
