import {
  ConfirmedResolution,
  OneTimeRequestStatus,
  PaymentOutcome,
  PaymentStage,
  RefusalKind,
  WalletError,
  type PaymentEntry,
  type PaymentRefusalInterface,
  type PaymentResult,
  type PriorPaymentDoubt,
  type ShownDestination,
} from '@synonymdev/react-native-paykit';

import { BTC_CHAIN } from '../../../config/btcChain';
import { EVM_CHAIN } from '../../../config/evmChain';
import { identityToPubky } from '../../homeserver/z32';
import { AttemptJournal } from '../../method/attemptJournal';
import { LONGEST_COMPLETION_MS } from '../../method/payer';
import { openNodeDatabase, type NodeDatabase } from '../../store/__tests__/nodeDatabase';
import { toHex } from '../bytes';
import { PaykitError } from '../paykitErrors';
import { isOnItsWay, Paying, type PaymentPreview } from '../paying';
import { PaymentRecords } from '../paymentRecords';
import { bytes32, failure, FakeWallet, paymentResult, receivedRequest, refusal } from './fakeWallet';

const ANA = identityToPubky(bytes32(2));
const BEN = identityToPubky(bytes32(3));
const REQUEST = { payee: bytes32(2), requestHash: bytes32(20) };
const REQUEST_ID = toHex(REQUEST.requestHash);
const USDT_ADDRESS = '0x52908400098527886E0F7030069857D2E4169EE7';
const USDT = { asset: 'usdt', value: '2.5' };
const EURO = { asset: 'eur', value: '2' };

const PRIVATE_ONLY = {
  endpoint: undefined,
  listApp: undefined,
  publicEndpointsConfirmed: false,
  unconfirmedIdentityConfirmed: false,
  confirmedRefusals: [],
  expectedPayloadHash: undefined,
  expectedAmount: undefined,
  earlyPaymentConfirmed: false,
};

const toUsdt: ShownDestination = {
  appId: bytes32(30),
  identifier: EVM_CHAIN.endpointId,
  payload: USDT_ADDRESS,
  payloadHash: bytes32(31),
  amount: USDT,
  confirmations: [],
};
const toBitcoin: ShownDestination = {
  ...toUsdt,
  identifier: BTC_CHAIN.endpointId,
  payload: 'tb1-address',
  amount: { asset: 'btc', value: '0.0001' },
};

const quote = { payee: bytes32(2), appId: bytes32(30), endpoint: EVM_CHAIN.endpointId, payloadHash: bytes32(31) };
const transfer = refusal(new RefusalKind.Transfer({ ...quote, requested: USDT, amount: { asset: 'usdt', value: '2.6' } }));
const pricedByRate = refusal(
  new RefusalKind.PricedByRate({
    ...quote,
    request: REQUEST,
    period: undefined,
    sourceHash: bytes32(32),
    requested: EURO,
    detailMessageId: undefined,
    rate: { asset: 'usdt', value: '1.25' },
    amount: USDT,
  }),
);
const blocked = refusal(
  new RefusalKind.Blocked({ payee: bytes32(2), request: undefined, period: undefined, amount: USDT }),
);
const held = refusal(new RefusalKind.HeldAfterRestore({ record: bytes32(33) }));
const priorDoubt = { restored: [], unknown: [], orphaned: [], pendingAtMethod: ['a1'] } as Partial<PriorPaymentDoubt>;
const mayBePaid = refusal(new RefusalKind.MayBePaid({ doubt: priorDoubt as PriorPaymentDoubt }));
const needsUser = (code: string, reason?: PaymentRefusalInterface) =>
  new WalletError.NeedsUser(failure(code, { refusal: reason }));

const entry = (attemptId: string, fields: Partial<PaymentEntry> = {}) =>
  ({
    attemptId,
    payee: bytes32(2),
    amount: USDT,
    stage: PaymentStage.Paying,
    paidByMethod: false,
    ...fields,
  }) as PaymentEntry;

const onlyPrivate = { publicEndpointsConfirmed: false, unconfirmedIdentityConfirmed: false, earlyPaymentConfirmed: false };

let wallet: FakeWallet;
let database: NodeDatabase;
let records: PaymentRecords;
let journal: AttemptJournal;
let resumeSoon: jest.Mock;
let paying: Paying;
let warn: jest.SpyInstance;

beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  wallet = new FakeWallet();
  wallet.destinations = [toUsdt];
  wallet.received.push(receivedRequest({ id: REQUEST, amount: USDT, createdAtMs: 5n }));
  database = openNodeDatabase(':memory:');
  records = new PaymentRecords(database);
  journal = new AttemptJournal(database);
  resumeSoon = jest.fn();
  paying = new Paying(wallet, records, journal, resumeSoon);
});
afterEach(() => {
  // No call ever allows a public endpoint, or anything else that the user was not asked.
  for (const [, options] of [...wallet.requestDestinationPreview.mock.calls, ...wallet.payRequest.mock.calls]) {
    expect(options).toMatchObject(onlyPrivate);
  }
  for (const [, , options] of [...wallet.contactDestinationPreview.mock.calls, ...wallet.payWithoutRequest.mock.calls]) {
    expect(options).toMatchObject(onlyPrivate);
  }
  database.close();
  warn.mockRestore();
});

function reviewIn(preview: PaymentPreview) {
  if (preview.step !== 'review') throw new Error(`No review: ${JSON.stringify(preview)}`);
  return preview.review;
}
function warningIn(preview: PaymentPreview) {
  if (preview.step !== 'warning') throw new Error(`No warning: ${JSON.stringify(preview)}`);
  return preview.warning;
}
const reviewContact = async (pubky = ANA) => reviewIn(await paying.previewContact(pubky, 2_500_000n));
const reviewRequest = async () => reviewIn(await paying.previewRequest(REQUEST_ID));

/** The next payment without a request stays open until the test answers it. */
function holdNextPayment() {
  let answer!: (result: PaymentResult) => void;
  wallet.payWithoutRequest.mockImplementationOnce(() => new Promise<PaymentResult>((resolve) => (answer = resolve)));
  return (result: PaymentResult) => answer(result);
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** What the payment method writes while it pays. */
function journalPays(attemptId: string) {
  journal.start({ attemptId, endpoint: EVM_CHAIN.endpointId, payer: 'me', payee: ANA, address: USDT_ADDRESS, amount: 1n });
  journal.saveSigned(attemptId, { id: 'tx', raw: 'raw' });
  journal.markPaid(attemptId, {}, undefined);
}

describe('the received requests', () => {
  it('shows a request, with a safe note and reason', async () => {
    const metadataJson = new Uint8Array(new TextEncoder().encode('{"note":"Lunch\\n\\u202e!"}')).buffer;
    Object.assign(wallet.received[0], { metadataJson, stopReason: 'Sorry\n' });
    expect(await paying.requests()).toEqual([
      {
        id: REQUEST_ID,
        payee: ANA,
        asset: 'usdt',
        amount: 2_500_000n,
        note: 'Lunch !',
        state: 'open',
        stopReason: 'Sorry',
        createdAtMs: 5,
      },
    ]);
  });

  it.each([
    ['Open', 'open'],
    ['Held', 'open'],
    ['BeingPaidHere', 'on-its-way'],
    ['BeingHandledByOtherWallet', 'on-its-way'],
    ['MayBePaid', 'may-be-paid'],
    ['Paid', 'paid'],
    ['Rejected', 'rejected'],
    ['Cancelled', 'cancelled'],
    ['Expired', 'expired'],
    ['Unrecorded', 'cannot-pay'],
    ['Blocked', 'cannot-pay'],
    ['Divergent', 'cannot-pay'],
    ['Other', 'cannot-pay'],
  ] as const)('shows %s as %s', async (status, state) => {
    wallet.received[0].status = OneTimeRequestStatus[status];
    expect(await paying.requests()).toMatchObject([{ state }]);
  });

  it('cannot pay an open request whose record is divergent', async () => {
    wallet.received[0].divergent = true;
    expect(await paying.requests()).toMatchObject([{ state: 'cannot-pay' }]);
  });

  it('leaves out an asset that this wallet does not have', async () => {
    wallet.received[0].amount = EURO;
    expect(await paying.requests()).toEqual([]);
  });

  it('shows a request as paid as soon as our own record does', async () => {
    wallet.received[0].status = OneTimeRequestStatus.BeingPaidHere;
    wallet.entries.push(entry('a1', { requestHash: REQUEST.requestHash, paidByMethod: true }));
    await paying.refresh();
    expect(await paying.requests()).toMatchObject([{ state: 'paid' }]);
  });
});

describe('a request that Paykit says may be paid', () => {
  let now: number;
  let clock: jest.SpyInstance;

  beforeEach(() => {
    now = Date.now();
    clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    wallet.received[0].status = OneTimeRequestStatus.MayBePaid;
    wallet.requestDestinationPreview.mockRejectedValueOnce(needsUser('may_be_paid', mayBePaid));
  });
  afterEach(() => clock.mockRestore());

  const acceptWarning = async () =>
    reviewIn(await paying.confirmWarning(warningIn(await paying.previewRequest(REQUEST_ID))));

  it('can be paid after a warning when this install knows no open payment of it', async () => {
    wallet.entries.push(entry('a1', { requestHash: REQUEST.requestHash, stage: PaymentStage.Finished }), entry('other'));
    await paying.refresh();
    expect(await paying.requests()).toMatchObject([{ state: 'may-be-paid' }]);
    expect(await paying.pay(await acceptWarning())).toBe('paid');
    expect(wallet.payRequest.mock.calls[0][1].confirmedRefusals).toEqual([mayBePaid]);
  });

  it('is not paid again soon after a restore when this phone has no record of the earlier payment', async () => {
    paying = new Paying(wallet, records, journal, resumeSoon, now);
    now += LONGEST_COMPLETION_MS - 1;
    expect(await paying.pay(await acceptWarning())).toBe('in-progress');
    expect(wallet.payRequest).not.toHaveBeenCalled();

    now += 1;
    wallet.requestDestinationPreview.mockRejectedValueOnce(needsUser('may_be_paid', mayBePaid));
    expect(await paying.pay(await acceptWarning())).toBe('paid');
  });

  it('is not paid again while our own payment of it may still be sent', async () => {
    wallet.entries.push(entry('a1', { requestHash: REQUEST.requestHash }));
    await paying.refresh();
    now += LONGEST_COMPLETION_MS - 1;
    expect(await paying.requests()).toMatchObject([{ state: 'unsure' }]);
    expect(await paying.pay(await acceptWarning())).toBe('in-progress');
    expect(wallet.payRequest).not.toHaveBeenCalled();

    now += 1;
    expect(await paying.requests()).toMatchObject([{ state: 'may-be-paid' }]);
  });
});

describe('a preview', () => {
  it('shows where a request would be paid', async () => {
    wallet.destinations = [{ ...toUsdt, identifier: 'unknown-endpoint' }, toBitcoin, toUsdt];
    expect(await paying.previewRequest(REQUEST_ID)).toEqual({
      step: 'review',
      review: { payee: ANA, asset: 'btc', amount: 10_000n, address: 'tb1-address', confirmations: [] },
    });
    expect(wallet.requestDestinationPreview.mock.calls).toEqual([[REQUEST, PRIVATE_ONLY]]);
  });

  it('pays a contact in USD₮ only', async () => {
    wallet.destinations = [toBitcoin, toUsdt];
    expect(await reviewContact()).toEqual({
      payee: ANA,
      asset: 'usdt',
      amount: 2_500_000n,
      address: USDT_ADDRESS,
      confirmations: [],
    });
    expect(wallet.contactDestinationPreview.mock.calls).toEqual([[bytes32(2), USDT, PRIVATE_ONLY]]);
  });

  it('shows another amount and a rate, each with what was asked', async () => {
    wallet.destinations = [{ ...toUsdt, confirmations: [transfer, pricedByRate] }];
    expect((await reviewRequest()).confirmations).toEqual([
      { kind: 'other-amount', asked: { asset: 'usdt', amount: '2.5' } },
      { kind: 'priced-by-rate', asked: { asset: 'eur', amount: '2' } },
    ]);
  });

  it.each([
    ['a blocked payee', [{ ...toUsdt, confirmations: [blocked] }], 'blocked'],
    [
      'something to confirm that we do not know',
      [{ ...toUsdt, confirmations: [transfer, refusal(new RefusalKind.Unknown())] }],
      'cannot-pay-this',
    ],
    ['only endpoints that we do not know', [{ ...toUsdt, identifier: 'unknown-endpoint' }], 'cannot-pay-this'],
    ['an amount that we cannot show', [{ ...toUsdt, amount: EURO }], 'cannot-pay-this'],
  ])('offers no payment for %s', async (_name, destinations, reason) => {
    wallet.destinations = destinations;
    expect(await paying.previewRequest(REQUEST_ID)).toEqual({ step: 'failed', failure: reason });
  });

  it.each([
    ['a list on its way', new WalletError.RetryLater(failure('waiting_for_list')), 'waiting-for-list'],
    ['an amount that our payment method refuses', needsUser('transfer', refusal(new RefusalKind.Transfer({ ...quote, requested: USDT, amount: undefined }))), 'cannot-pay-this'],
    ['a closed wallet, where nothing was paid', new WalletError.Closed(), 'other'],
    ['a doubt that nobody can confirm', needsUser('may_be_paid_reconcile', refusal(new RefusalKind.MayBePaid({ doubt: undefined }))), 'unsure'],
  ])('says why it failed: %s', async (_name, error, reason) => {
    wallet.contactDestinationPreview.mockRejectedValueOnce(error);
    expect(await paying.previewContact(ANA, 1n)).toEqual({ step: 'failed', failure: reason });
  });

  it('fails for a request that is gone', async () => {
    expect(await paying.previewRequest(toHex(bytes32(99)))).toEqual({ step: 'failed', failure: 'other' });
  });

  it('warns first, and goes on only when the user agrees', async () => {
    wallet.requestDestinationPreview
      .mockRejectedValueOnce(needsUser('held_after_restore', held))
      .mockRejectedValueOnce(needsUser('may_be_paid', mayBePaid));
    wallet.destinations = [{ ...toUsdt, confirmations: [transfer] }];

    const first = warningIn(await paying.previewRequest(REQUEST_ID));
    expect(first).toEqual({ kind: 'may-be-cancelled' });
    expect(wallet.requestDestinationPreview).toHaveBeenCalledTimes(1);
    const second = warningIn(await paying.confirmWarning(first));
    expect(second).toEqual({ kind: 'may-be-paid' });
    const review = reviewIn(await paying.confirmWarning(second));
    expect(review.confirmations.map(({ kind }) => kind)).toEqual(['may-be-cancelled', 'may-be-paid', 'other-amount']);

    const previewed = wallet.requestDestinationPreview.mock.calls.map(([, options]) => options.confirmedRefusals);
    expect(previewed).toEqual([[], [held], [held, mayBePaid]]);
    expect(await paying.pay(review)).toBe('paid');
    expect(wallet.payRequest.mock.calls[0][1].confirmedRefusals).toEqual([held, mayBePaid, transfer]);
  });

  it('takes no warning that it did not give', async () => {
    expect(await paying.confirmWarning({ kind: 'may-be-paid' })).toEqual({ step: 'failed', failure: 'changed' });
  });
});

describe('paying', () => {
  const approvedOptions = {
    ...PRIVATE_ONLY,
    endpoint: EVM_CHAIN.endpointId,
    listApp: toUsdt.appId,
    expectedPayloadHash: toUsdt.payloadHash,
    expectedAmount: USDT,
  };

  it('pays a request exactly as it was shown', async () => {
    expect(await paying.pay(await reviewRequest())).toBe('paid');
    expect(wallet.payRequest.mock.calls).toEqual([[REQUEST, approvedOptions]]);
    expect(resumeSoon).not.toHaveBeenCalled();
  });

  it('pays a contact exactly as it was shown', async () => {
    wallet.destinations = [{ ...toUsdt, confirmations: [transfer] }];
    expect(await paying.pay(await reviewContact())).toBe('paid');
    expect(wallet.payWithoutRequest.mock.calls).toEqual([
      [bytes32(2), USDT, { ...approvedOptions, confirmedRefusals: [transfer] }],
    ]);
  });

  it('pays once for a double tap, and never again for the same review', async () => {
    const review = await reviewContact();
    expect(await Promise.all([paying.pay(review), paying.pay(review)])).toEqual(['paid', 'in-progress']);
    expect(await paying.pay(review)).toBe('changed');
    expect(wallet.payWithoutRequest).toHaveBeenCalledTimes(1);
  });

  it('pays only a review that it made', async () => {
    expect(await paying.pay({ ...(await reviewContact()) })).toBe('changed');
    expect(wallet.payWithoutRequest).not.toHaveBeenCalled();
  });

  it('refuses a second payment to a contact while the first one has no answer, and pays others', async () => {
    const answerFirst = holdNextPayment();
    const [first, before] = [await reviewContact(), await reviewContact()];
    const firstAnswer = paying.pay(first);
    await settle();
    const meanwhile = await reviewContact();
    expect(await paying.pay(before)).toBe('in-progress');
    expect(await paying.pay(meanwhile)).toBe('in-progress');
    expect(await paying.pay(await reviewContact(BEN))).toBe('paid');

    answerFirst(paymentResult(new PaymentOutcome.Paid({ attemptId: 'a1', proofMessageId: undefined })));
    expect(await firstAnswer).toBe('paid');
    // Both reviews are older than the answer, so the user has to look again.
    expect(await paying.pay(before)).toBe('changed');
    expect(await paying.pay(meanwhile)).toBe('changed');
    expect(await paying.pay(await reviewContact())).toBe('paid');
  });

  it('voids a review whose preview was under way when the payment began', async () => {
    const review = await reviewContact();
    let show!: (destinations: ShownDestination[]) => void;
    wallet.contactDestinationPreview.mockImplementationOnce(() => new Promise((resolve) => (show = resolve)));
    const late = reviewContact();
    expect(await paying.pay(review)).toBe('paid');
    show([toUsdt]);
    expect(await paying.pay(await late)).toBe('changed');
  });

  it.each([
    ['Paykit lists', () => void wallet.entries.push(entry('a1'))],
    [
      'only our own table still has',
      () => records.save({ attemptId: 'a1', payee: ANA, requestHash: null, asset: 'usdt', amount: '1', state: 'unsure' }),
    ],
  ])('makes no new payment to a contact next to an open one that %s', async (_name, open) => {
    open();
    expect(await paying.pay(await reviewContact())).toBe('in-progress');
    expect(await paying.pay(await reviewContact(BEN))).toBe('paid');
    // Paykit itself guards a request.
    expect(await paying.pay(await reviewRequest())).toBe('paid');
    expect(wallet.payWithoutRequest).toHaveBeenCalledTimes(1);
  });

  it('pays nothing when it cannot look for an open payment', async () => {
    const review = await reviewContact();
    wallet.payments.mockRejectedValueOnce(new WalletError.Closed());
    expect(await paying.pay(review)).toBe('other');
    expect(wallet.payWithoutRequest).not.toHaveBeenCalled();
    expect(await paying.pay(await reviewContact())).toBe('paid');
  });

  it('answers as soon as the journal says paid, and keeps the contact busy until the call ends', async () => {
    wallet.entries.push(entry('old', { paidByMethod: true }));
    const answerCall = holdNextPayment();
    const answer = paying.pay(await reviewContact());
    await settle();
    wallet.entries.push(entry('a1'));
    journalPays('a1');
    expect(await answer).toBe('paid');
    expect(paying.payments()[0]).toMatchObject({ id: 'a1', state: 'paid' });
    expect(await paying.pay(await reviewContact())).toBe('in-progress');

    answerCall(paymentResult(new PaymentOutcome.Pending({ attemptId: 'a1' })));
    await settle();
    expect(resumeSoon).toHaveBeenCalledTimes(1);
    expect(await paying.pay(await reviewContact())).toBe('paid');
  });

  it('does not take another payment for this one', async () => {
    wallet.entries.push(entry('old', { stage: PaymentStage.Finished }));
    const answerCall = holdNextPayment();
    const answered = jest.fn();
    void paying.pay(await reviewContact()).then(answered);
    await settle();
    wallet.entries.push(entry('ben', { payee: bytes32(3) }), entry('request', { requestHash: bytes32(21) }));
    for (const id of ['old', 'ben', 'request']) journalPays(id);
    await settle();
    expect(answered).not.toHaveBeenCalled();
    answerCall(paymentResult(new PaymentOutcome.Failed({ attemptId: 'a1', reason: '' })));
    await settle();
    expect(answered).toHaveBeenCalledWith('failed');
  });

  const attemptId = 'a1';
  it.each([
    ['PaidUnreported', new PaymentOutcome.PaidUnreported({ attemptId }), 'paid', 1],
    ['PaidOutcomeUnwritten', new PaymentOutcome.PaidOutcomeUnwritten({ attemptId }), 'paid', 1],
    ['RecordHeld', new PaymentOutcome.RecordHeld({ attemptId }), 'paid', 1],
    ['RecordDivergent', new PaymentOutcome.RecordDivergent({ attemptId, record: bytes32(1) }), 'paid', 1],
    ['Failed', new PaymentOutcome.Failed({ attemptId, reason: '' }), 'failed', 0],
    ['Pending', new PaymentOutcome.Pending({ attemptId }), 'on-its-way', 1],
    ['Uncertain', new PaymentOutcome.Uncertain({ attemptId }), 'unsure', 1],
    ['Resolved', new PaymentOutcome.Resolved({ attemptId }), 'unsure', 1],
    ['Other', new PaymentOutcome.Other({ attemptId }), 'unsure', 1],
  ] as const)('after %s', async (_tag, outcome, answer, resumes) => {
    wallet.payWithoutRequest.mockResolvedValueOnce(paymentResult(outcome));
    expect(await paying.pay(await reviewContact())).toBe(answer);
    expect(resumeSoon).toHaveBeenCalledTimes(resumes);
    expect(wallet.payWithoutRequest).toHaveBeenCalledTimes(1);
  });

  it('believes the journal over a pending answer', async () => {
    journalPays(attemptId);
    wallet.payWithoutRequest.mockResolvedValueOnce(paymentResult(new PaymentOutcome.Pending({ attemptId })));
    expect(await paying.pay(await reviewContact())).toBe('paid');
  });

  it.each([
    ['a closed wallet', new WalletError.Closed()],
    ['an error that is not Paykit’s', new Error('lost')],
  ])('is unsure after %s, and does not pay again', async (_name, error) => {
    wallet.payWithoutRequest.mockRejectedValueOnce(error);
    expect(await paying.pay(await reviewContact())).toBe('unsure');
    expect(resumeSoon).toHaveBeenCalledTimes(1);
    expect(wallet.payWithoutRequest).toHaveBeenCalledTimes(1);
  });

  it.each(['destination_changed', 'public_endpoint_changed', 'no_destination'])(
    'needs a new review after %s',
    async (code) => {
      wallet.payRequest.mockResolvedValueOnce(paymentResult(needsUser(code)));
      const review = await reviewRequest();
      expect(await paying.pay(review)).toBe('changed');
      expect(await paying.pay(review)).toBe('changed');
      expect(wallet.payRequest).toHaveBeenCalledTimes(1);
      expect(resumeSoon).not.toHaveBeenCalled();
    },
  );
});

describe('a payment to a contact after one that never ended', () => {
  let now: number;
  let clock: jest.SpyInstance;

  beforeEach(async () => {
    now = Date.now();
    clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    wallet.entries.push(entry('a1'));
    await paying.refresh();
  });
  afterEach(() => clock.mockRestore());

  it('is refused while the earlier one may still be sent', async () => {
    now += LONGEST_COMPLETION_MS - 1;
    expect(paying.payments().map(isOnItsWay)).toEqual([true]);
    expect(await paying.pay(await reviewContact())).toBe('in-progress');
    expect(wallet.payWithoutRequest).not.toHaveBeenCalled();
  });

  it('needs a confirmation after that, and only to the same contact without a request', async () => {
    now += LONGEST_COMPLETION_MS;
    expect(paying.payments().map(isOnItsWay)).toEqual([false]);
    await reviewContact(BEN);
    await reviewRequest();
    wallet.contactDestinationPreview.mockClear();

    const warning = warningIn(await paying.previewContact(ANA, 2_500_000n));
    expect(warning).toEqual({ kind: 'earlier-may-be-paid' });
    expect(wallet.contactDestinationPreview).not.toHaveBeenCalled();
    const review = reviewIn(await paying.confirmWarning(warning));
    expect(review.confirmations).toEqual([warning]);
    expect(await paying.pay(review)).toBe('paid');
    // It is our own warning, so Paykit hears nothing of it.
    expect(wallet.payWithoutRequest.mock.calls.map(([, , options]) => options.confirmedRefusals)).toEqual([[]]);
  });

  it('is not made with a review that had no warning, and asks for one then', async () => {
    const review = await reviewContact();
    now += LONGEST_COMPLETION_MS;
    expect(await paying.pay(review)).toBe('changed');
    expect(wallet.payWithoutRequest).not.toHaveBeenCalled();
    expect(warningIn(await paying.previewAgain(review))).toEqual({ kind: 'earlier-may-be-paid' });
  });

  it('asks again when one more payment never ended', async () => {
    now += LONGEST_COMPLETION_MS - 1;
    wallet.entries.push(entry('a2'));
    await paying.refresh();
    now += 1;
    const review = reviewIn(await paying.confirmWarning(warningIn(await paying.previewContact(ANA, 1n))));
    now += LONGEST_COMPLETION_MS;
    expect(await paying.pay(review)).toBe('changed');
    expect(wallet.payWithoutRequest).not.toHaveBeenCalled();
  });

  it('goes by the time in the journal, which decides whether the earlier one is sent again', async () => {
    now += LONGEST_COMPLETION_MS;
    journal.start({ attemptId: 'a1', endpoint: 'e', payer: 'me', payee: ANA, address: 'x', amount: 1n });
    journal.saveSigned('a1', { id: 'tx', raw: 'raw' });
    expect(paying.payments().map(isOnItsWay)).toEqual([true]);
    expect(await paying.pay(await reviewContact())).toBe('in-progress');
  });

  it('is not made when the journal cannot be read, and the contact is free after that', async () => {
    const review = await reviewContact();
    jest.spyOn(journal, 'startedAtMs').mockImplementationOnce(() => {
      throw new Error('closed');
    });
    expect(await paying.pay(review)).toBe('other');
    expect(wallet.payWithoutRequest).not.toHaveBeenCalled();
    expect(await paying.pay(review)).toBe('changed');
  });

  it('shows nothing when it cannot look for the earlier one', async () => {
    wallet.payments.mockRejectedValueOnce(new WalletError.Closed());
    expect(await paying.previewContact(ANA, 1n)).toEqual({ step: 'failed', failure: 'other' });
  });
});

describe('a preview after a change', () => {
  it('asks again about the same payment, and its review works once', async () => {
    const review = await reviewRequest();
    wallet.payRequest.mockResolvedValueOnce(paymentResult(needsUser('destination_changed')));
    expect(await paying.pay(review)).toBe('changed');

    wallet.destinations = [toBitcoin];
    const next = reviewIn(await paying.previewAgain(review));
    expect(next).toMatchObject({ payee: ANA, asset: 'btc', amount: 10_000n });
    expect(wallet.requestDestinationPreview.mock.lastCall).toEqual([REQUEST, PRIVATE_ONLY]);
    expect(await paying.pay(review)).toBe('changed');
    expect(await paying.pay(next)).toBe('paid');
  });

  it('keeps the amount of a payment without a request', async () => {
    const review = await reviewContact();
    await paying.previewAgain(review);
    expect(wallet.contactDestinationPreview.mock.lastCall).toEqual([bytes32(2), USDT, PRIVATE_ONLY]);
  });

  it('takes no review that it did not make', async () => {
    const copy = { ...(await reviewContact()) };
    expect(await paying.previewAgain(copy)).toEqual({ step: 'failed', failure: 'changed' });
  });
});

describe('rejecting a request', () => {
  it('gives no reason', async () => {
    await paying.reject(REQUEST_ID);
    expect(wallet.rejectRequest.mock.calls).toEqual([[REQUEST, undefined]]);
  });

  it('does not repeat a rejection that Paykit has saved', async () => {
    wallet.rejectRequest.mockRejectedValueOnce(
      new WalletError.OutcomeUnknown(failure('transport_no_answer', { keptBatch: bytes32(1) })),
    );
    await paying.reject(REQUEST_ID);
    expect(wallet.rejectRequest).toHaveBeenCalledTimes(1);
  });

  it('says why it failed', async () => {
    wallet.rejectRequest.mockRejectedValueOnce(new WalletError.RetryLater(failure('transport')));
    await expect(paying.reject(REQUEST_ID)).rejects.toEqual(new PaykitError('try-again'));
  });
});

describe('our own table', () => {
  it('is written only when a payment has changed', async () => {
    const save = jest.spyOn(records, 'save');
    wallet.entries.push(entry('a1'), entry('a2'));
    await paying.refresh();
    await paying.refresh();
    expect(save).toHaveBeenCalledTimes(2);
    wallet.entries[0]!.paidByMethod = true;
    await paying.refresh();
    expect(save).toHaveBeenCalledTimes(3);
  });

  it('keeps what moved, also after Paykit forgets the payment', async () => {
    wallet.entries.push(
      entry('a1', { requestHash: REQUEST.requestHash, amount: EURO, paid: USDT, paidByMethod: true }),
    );
    await paying.refresh();
    wallet.entries.length = 0;
    await paying.refresh();
    expect(paying.payments()).toMatchObject([
      { id: 'a1', payee: ANA, requestId: REQUEST_ID, asset: 'usdt', amount: 2_500_000n, state: 'paid' },
    ]);
  });

  it.each([
    ['Recorded', 'on-its-way'],
    ['Attempted', 'on-its-way'],
    ['Paying', 'on-its-way'],
    ['AcceptanceOwed', 'on-its-way'],
    ['RailPaid', 'paid'],
    ['RailFailed', 'failed'],
    ['Finished', 'failed'],
    ['Abandoned', 'failed'],
    ['Other', 'unsure'],
  ] as const)('reads the stage %s as %s', async (stage, state) => {
    wallet.entries.push(entry('a1', { stage: PaymentStage[stage] }));
    await paying.refresh();
    expect(paying.payments()).toMatchObject([{ state }]);
  });

  it('is unsure about a payment that was ended while its transaction may still run', async () => {
    journal.start({ attemptId: 'a1', endpoint: 'e', payer: 'me', payee: ANA, address: 'x', amount: 1n });
    journal.saveSigned('a1', { id: 'tx', raw: 'raw' });
    wallet.entries.push(entry('a1', { stage: PaymentStage.Finished }));
    await paying.refresh();
    expect(paying.payments()).toMatchObject([{ state: 'unsure' }]);
  });
});

describe('the outcomes', () => {
  const paid = new PaymentOutcome.Paid({ attemptId: 'a1', proofMessageId: undefined });

  it('saves each one before it acknowledges any', async () => {
    const uncertain = new PaymentOutcome.Uncertain({ attemptId: 'a2' });
    wallet.entries.push(entry('a1'), entry('a2'));
    wallet.outcomes.push(paid, uncertain);
    const savedAtFirst: string[][] = [];
    wallet.acknowledgePaymentOutcome.mockImplementation(async () => {
      savedAtFirst.push(paying.payments().map(({ state }) => state));
    });
    await paying.takeOutcomes();
    expect(savedAtFirst[0]).toEqual(['unsure', 'paid']);
    expect(wallet.acknowledgePaymentOutcome.mock.calls.map(([outcome]) => outcome)).toEqual([paid, uncertain]);

    // Paykit's list shows both as open. That is no news.
    await paying.refresh();
    expect(paying.payments().map(({ state }) => state)).toEqual(['unsure', 'paid']);
  });

  it('acknowledges nothing when it cannot save, and takes them the next time', async () => {
    wallet.entries.push(entry('a1'), entry('a2'));
    wallet.outcomes.push(new PaymentOutcome.Pending({ attemptId: 'a2' }), paid);
    await paying.refresh();
    const save = jest.spyOn(records, 'save').mockImplementation(({ state }) => {
      if (state === 'paid') throw new Error('disk full');
    });
    await expect(paying.takeOutcomes()).rejects.toThrow('disk full');
    expect(wallet.acknowledgePaymentOutcome).not.toHaveBeenCalled();

    save.mockRestore();
    await paying.takeOutcomes();
    expect(wallet.outcomes).toEqual([]);
    expect(paying.payments()).toMatchObject([{ state: 'on-its-way' }, { state: 'paid' }]);
  });

  it('takes an outcome again after a failed acknowledgement', async () => {
    wallet.entries.push(entry('a1'));
    wallet.outcomes.push(paid);
    wallet.acknowledgePaymentOutcome.mockRejectedValueOnce(new WalletError.RetryLater(failure('transport')));
    await expect(paying.takeOutcomes()).rejects.toThrow();
    await paying.takeOutcomes();
    expect(wallet.outcomes).toEqual([]);
    expect(paying.payments()).toMatchObject([{ id: 'a1', state: 'paid' }]);
  });

  it('leaves an outcome of an unknown payment with Paykit', async () => {
    wallet.outcomes.push(paid);
    await paying.takeOutcomes();
    expect(wallet.outcomes).toEqual([paid]);
  });
});

describe('resolveDoubt', () => {
  const attempt = (attemptId: string) => ({ attemptId: () => attemptId });
  const doubt = (requestHash: ArrayBuffer | undefined, ...attemptIds: string[]) => ({
    obligation: bytes32(40),
    attempts: attemptIds.map(attempt),
    payee: undefined,
    requestHash,
    beforeLoss: undefined,
  });

  beforeEach(() => {
    wallet.doubtful = [doubt(REQUEST.requestHash, 'a', 'b'), doubt(bytes32(21), 'other'), doubt(undefined, 'unknown')];
  });

  it.each([
    ['paid', ConfirmedResolution.Paid],
    ['not-paid', ConfirmedResolution.Failed],
  ] as const)('tells Paykit %s for each attempt of this request only', async (answer, resolution) => {
    expect(await paying.resolveDoubt(REQUEST_ID, answer)).toBe('done');
    expect([...wallet.resolutions]).toEqual([['a', resolution], ['b', resolution]]);
    expect(resumeSoon).toHaveBeenCalled();
  });

  it('keeps a payment that the user called paid, although Paykit only lists it as finished', async () => {
    wallet.entries.push(entry('a', { requestHash: REQUEST.requestHash }));
    await paying.resolveDoubt(REQUEST_ID, 'paid');
    wallet.entries[0]!.stage = PaymentStage.Finished;
    await paying.refresh();
    expect(paying.payments()).toMatchObject([{ id: 'a', state: 'paid' }]);
  });

  describe('with "not paid" for a payment that is too old to be sent again', () => {
    beforeEach(async () => {
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now - LONGEST_COMPLETION_MS);
      journal.start({ attemptId: 'a', endpoint: 'e', payer: 'me', payee: ANA, address: 'x', amount: 1n });
      journal.saveSigned('a', { id: 'tx', raw: 'raw' });
      clock.mockRestore();
      wallet.entries.push(entry('a', { requestHash: REQUEST.requestHash }));
      expect(warningIn(await paying.previewContact(ANA, 1n))).toEqual({ kind: 'earlier-may-be-paid' });
      expect(await paying.resolveDoubt(REQUEST_ID, 'not-paid')).toBe('done');
      wallet.entries[0]!.stage = PaymentStage.Finished;
    });

    it('calls it failed from then on, and warns no more', async () => {
      const save = jest.spyOn(records, 'save');
      await paying.refresh();
      expect(save).not.toHaveBeenCalled();
      expect(paying.payments()).toMatchObject([{ id: 'a', state: 'failed' }]);
      await reviewContact();
      expect(await paying.pay(await reviewRequest())).toBe('paid');
      // Its transaction could still run.
      expect(journal.stateOf('a')).toBe('signed');
    });

    it('is not unsure again because of an older outcome', async () => {
      wallet.outcomes.push(new PaymentOutcome.Uncertain({ attemptId: 'a' }));
      await paying.takeOutcomes();
      expect(paying.payments()).toMatchObject([{ state: 'failed' }]);
    });

    it('shows it as paid when its transaction ran after all', async () => {
      journal.markPaid('a', {}, undefined);
      await paying.refresh();
      expect(paying.payments()).toMatchObject([{ state: 'paid' }]);
      expect(await paying.requests()).toMatchObject([{ state: 'paid' }]);
    });
  });

  it('keeps the payment as it was when Paykit does not take "not paid"', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1);
    records.save({ attemptId: 'a', payee: ANA, requestHash: REQUEST_ID, asset: 'usdt', amount: '1', state: 'unsure' });
    clock.mockRestore();
    wallet.resolveConfirmedAttempt.mockRejectedValueOnce(new WalletError.RetryLater(failure('transport')));
    expect(await paying.resolveDoubt(REQUEST_ID, 'not-paid')).toBe('offline');
    expect(records.all()).toMatchObject([{ state: 'unsure' }]);
  });

  describe('when the answer does not get through', () => {
    beforeEach(() => {
      const clock = jest.spyOn(Date, 'now').mockReturnValue(1);
      for (const attemptId of ['a', 'b']) {
        records.save({ attemptId, payee: ANA, requestHash: REQUEST_ID, asset: 'usdt', amount: '1', state: 'unsure' });
      }
      clock.mockRestore();
    });
    const settled = () => ['a', 'b'].map((attemptId) => records.settledAs(attemptId));

    it.each(['paid', 'not-paid'] as const)('has saved "%s" before Paykit hears of it', async (answer) => {
      wallet.resolveConfirmedAttempt.mockImplementation(async () => {
        expect(settled()).toEqual([answer, answer]);
      });
      expect(await paying.resolveDoubt(REQUEST_ID, answer)).toBe('done');
    });

    it.each(['paid', 'not-paid'] as const)('keeps "%s" when Paykit may have taken it', async (answer) => {
      wallet.resolveConfirmedAttempt.mockRejectedValueOnce(new WalletError.Closed());
      expect(await paying.resolveDoubt(REQUEST_ID, answer)).toBe('done');
      expect(settled()).toEqual([answer, answer]);
      expect(resumeSoon).toHaveBeenCalled();
    });

    it.each(['paid', 'not-paid'] as const)('takes "%s" back where Paykit refused it', async (answer) => {
      wallet.resolveConfirmedAttempt
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new WalletError.RetryLater(failure('read_again')));
      await paying.resolveDoubt(REQUEST_ID, answer);
      expect(settled()).toEqual([answer, undefined]);
    });
  });

  it('does not take "not paid" soon after a restore for a payment that this phone has no record of', async () => {
    const restoredAtMs = Date.now();
    paying = new Paying(wallet, records, journal, resumeSoon, restoredAtMs);
    expect(await paying.resolveDoubt(REQUEST_ID, 'not-paid')).toBe('in-progress');
    expect(wallet.resolveConfirmedAttempt).not.toHaveBeenCalled();

    const clock = jest.spyOn(Date, 'now').mockReturnValue(restoredAtMs + LONGEST_COMPLETION_MS);
    expect(await paying.resolveDoubt(REQUEST_ID, 'not-paid')).toBe('done');
    clock.mockRestore();
  });

  it('takes "paid" soon after a restore', async () => {
    paying = new Paying(wallet, records, journal, resumeSoon, Date.now());
    expect(await paying.resolveDoubt(REQUEST_ID, 'paid')).toBe('done');
  });

  it('does not take "not paid" while the transaction can still be sent again', async () => {
    wallet.entries.push(entry('a', { requestHash: REQUEST.requestHash }));
    expect(await paying.resolveDoubt(REQUEST_ID, 'not-paid')).toBe('in-progress');
    expect(wallet.resolveConfirmedAttempt).not.toHaveBeenCalled();
  });

  it.each([
    [new WalletError.RetryLater(failure('read_again')), 'other'],
    [new WalletError.RetryLater(failure('transport')), 'offline'],
    [new WalletError.Permanent(failure('already_paid')), 'already-paid'],
    [new WalletError.InvalidInput({ field: 'attempt' }), 'other'],
  ])('answers what Paykit says: %s is %s', async (error, answer) => {
    wallet.resolveConfirmedAttempt.mockRejectedValueOnce(error);
    expect(await paying.resolveDoubt(REQUEST_ID, 'paid')).toBe(answer);
  });

  it('does not call an answer saved that Paykit may not have, about a payment without a record here', async () => {
    wallet.resolveConfirmedAttempt.mockRejectedValueOnce(new WalletError.Closed());
    expect(await paying.resolveDoubt(REQUEST_ID, 'paid')).toBe('other');
  });

  describe('when Paykit lists no attempt of the request', () => {
    const saveOld = (attemptId: string) => {
      const clock = jest.spyOn(Date, 'now').mockReturnValue(1);
      records.save({ attemptId, payee: ANA, requestHash: REQUEST_ID, asset: 'usdt', amount: '1', state: 'unsure' });
      clock.mockRestore();
    };
    beforeEach(() => {
      wallet.doubtful = [];
    });

    it.each(['paid', 'not-paid'] as const)('says that it needs no answer, and leaves an open payment open: %s', async (answer) => {
      saveOld('a');
      expect(await paying.resolveDoubt(REQUEST_ID, answer)).toBe('not-needed');
      expect(records.all()).toMatchObject([{ state: 'unsure' }]);
    });

    it('saves "paid" for a payment that the user called not paid before', async () => {
      saveOld('a');
      records.saveAnswer('a', 'not-paid');
      expect(await paying.resolveDoubt(REQUEST_ID, 'paid')).toBe('done');
      expect(records.settledAs('a')).toBe('paid');
      expect(await paying.requests()).toMatchObject([{ state: 'paid' }]);
    });
  });
});
