import {
  EndpointSource,
  GrantError,
  GrantError_Tags,
  MethodError,
  MethodError_Tags,
  PaidFor,
  type EndpointCandidate,
  type MethodPayment,
  type MethodProof,
} from '@synonymdev/react-native-paykit';

import { grantApprover } from '../grantApprover';
import { placeholderDeclaration, placeholderEndpoints, placeholderMethod } from '../placeholderMethod';

const AMOUNT = { asset: 'BTC', value: '1' };
const CANDIDATE: EndpointCandidate = {
  id: 1,
  identifier: 'test-endpoint',
  payload: 'address',
  source: EndpointSource.Request,
  paidFor: PaidFor.Request,
};
const PAYMENT = {} as MethodPayment;
const PROOF = {} as MethodProof;

async function failureOf(call: () => unknown): Promise<string | undefined> {
  try {
    await call();
  } catch (error) {
    if (MethodError.instanceOf(error)) return error.tag;
  }
  return undefined;
}

it('declares no endpoint and no history, so Paykit refuses to pay', () => {
  expect(placeholderEndpoints).toEqual([]);
  expect(placeholderDeclaration).toMatchObject({ idempotent: false, history: false, historySurvivesRestore: false });
});

it('pays nothing, and says for certain that it sent nothing', async () => {
  expect(placeholderMethod.selectEndpoints([CANDIDATE], AMOUNT)).toEqual({ payable: [], undecided: [] });
  expect(await failureOf(() => placeholderMethod.transfer('test-endpoint', 'address', AMOUNT))).toBe(
    MethodError_Tags.NotSubmitted,
  );
  expect(await failureOf(() => placeholderMethod.pay(PAYMENT))).toBe(MethodError_Tags.NotSubmitted);
});

it('never answers for a payment or a proof', async () => {
  const lookups = [
    () => placeholderMethod.payment('attempt'),
    () => placeholderMethod.verify(PROOF),
    () => placeholderMethod.paidBy(PROOF, new ArrayBuffer(32)),
    () => placeholderMethod.settlementId('test-endpoint', new ArrayBuffer(0)),
  ];
  for (const lookup of lookups) expect(await failureOf(lookup)).toBe(MethodError_Tags.Unknown);
  expect(await placeholderMethod.allowanceHistory(new ArrayBuffer(32))).toBeUndefined();
});

it('sends no grant for another app', async () => {
  const error = await grantApprover.approveGrant('link', 'client', '/app/:rw').catch((thrown: unknown) => thrown);
  expect(GrantError.instanceOf(error) && error.tag).toBe(GrantError_Tags.NotSent);
});
