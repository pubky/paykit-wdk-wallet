// The types that the payment method shares with its rails. No code.

/** One payment that Paykit asked for. */
export type Payment = {
  /** Paykit's name for the payment. A repeat under the same ID must never pay again. */
  attemptId: string;
  /** The Paykit endpoint ID, which names the rail. */
  endpoint: string;
  /** Pubkys as bare z-base-32. */
  payer: string;
  payee: string;
  /** The address to pay, as the rail's `readAddress` gave it. */
  address: string;
  /** In base units of the rail's asset. */
  amount: bigint;
};

/** `id` names the transaction on its network. `raw` is what `broadcast` sends, and is never logged. */
export type SignedTransaction = { id: string; raw: string };

export type Progress =
  /**
   * `sendAgain` is true only when the same bytes can take the place of no other
   * transaction of this wallet, such as a send that took the same coins or nonce.
   */
  | { state: 'waiting'; sendAgain: boolean }
  /** `proof` is the JSON object that Paykit sends to the payee. */
  | { state: 'paid'; proof: Record<string, string>; paidAtMs?: number }
  /** Final: this transaction moved no money and never will. */
  | { state: 'failed' };

/** A proof that Paykit received. Everything but `proof` comes from Paykit, never from the sender's proof. */
export type ProofToCheck = {
  /** Pubkys as bare z-base-32. */
  payer: string;
  payee: string;
  /** The endpoint payload that the payer was given. Undefined when Paykit does not know it. */
  payload: string | undefined;
  /** The expected amount, as Paykit writes it. The asset need not be the rail's. */
  asset: string;
  amount: string;
  /** False for a payment that nobody requested. */
  requested: boolean;
  /** The parsed JSON. Its shape is not checked yet. */
  proof: unknown;
};

/** One way to pay: one asset on one network, paid to one kind of address. */
export interface PaymentRail {
  /** The Paykit endpoint ID. */
  readonly identifier: string;
  readonly asset: 'btc' | 'usdt';
  /** True when a proof shows which pubky paid. */
  readonly statesPayer: boolean;
  /** True when a new payment is refused while an earlier one of this rail is open. */
  readonly waitsForEarlier: boolean;

  /** The address in its normal form, or undefined if this rail cannot pay the payload. */
  readAddress(payload: string): string | undefined;

  /**
   * Makes the transaction and sends nothing. To tell Paykit why it cannot, throw
   * MethodError.NotSubmitted with a reason that names no address or amount.
   * `earlier` are this rail's last transactions that were paid or may still be
   * sent again: the network may not show them yet.
   */
  sign(payment: Payment, earlier: SignedTransaction[]): Promise<SignedTransaction>;
  /** Sends the transaction. Repeats with the same bytes must be harmless. */
  broadcast(signed: SignedTransaction): Promise<void>;
  /** Asks the network how the payment stands. Sends nothing. Throws when the network cannot say. */
  progress(payment: Payment, signed: SignedTransaction): Promise<Progress>;

  /** The payment's time in ms. Undefined refuses the proof. Throws when it cannot say yet. */
  verify(proof: ProofToCheck): Promise<number | undefined>;
  /** Whether `proof.payer` is who paid. Throws when it cannot say yet. */
  paidBy(proof: ProofToCheck): Promise<boolean>;
  /** The same bytes for every proof of one settlement. Undefined if the proof names none. Uses no network. */
  settlementId(proof: unknown): Uint8Array | undefined;
}
