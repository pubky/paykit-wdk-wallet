// A stand-in until this app has a real payment method.
//
// Paykit needs a payment method to open a wallet. This one pays nothing and
// offers no way to be paid. Because it declares no history, Paykit itself also
// refuses to pay (PaymentMethodWithoutLookup).
import {
  MethodDeclaration,
  MethodError,
  SelectedEndpoints,
  type EndpointSupport,
  type PaymentMethod,
} from '@synonymdev/react-native-paykit';

const REASON = 'this version makes no payments';

export const placeholderEndpoints: EndpointSupport[] = [];

export const placeholderDeclaration = MethodDeclaration.create({
  idempotent: false,
  idempotencyRetentionMs: undefined,
  history: false,
  historyRetentionMs: undefined,
  historySurvivesRestore: false,
  longestCompletionMs: 0n,
  paymentTimeToleranceMs: 0n,
});

/**
 * Where the method has no answer it throws Unknown, which Paykit reads as "ask
 * again later". The empty answers would be final: `undefined` from `payment`
 * says that a payment was never made, and `false` from `paidBy` drops a proof.
 */
export const placeholderMethod: PaymentMethod = {
  selectEndpoints: () => SelectedEndpoints.create({ payable: [], undecided: [] }),
  transfer() {
    throw new MethodError.NotSubmitted({ reason: REASON });
  },
  async pay() {
    throw new MethodError.NotSubmitted({ reason: REASON });
  },
  async payment() {
    throw new MethodError.Unknown({ reason: REASON });
  },
  /** Undefined means that this app supplies no such history. */
  allowanceHistory: async () => undefined,
  async verify() {
    throw new MethodError.Unknown({ reason: REASON });
  },
  async paidBy() {
    throw new MethodError.Unknown({ reason: REASON });
  },
  settlementId() {
    throw new MethodError.Unknown({ reason: REASON });
  },
};
