import type { PaymentAsset, PeopleSnapshot, ReceivedRequest, SentRequest } from '../../../paykit/service';
import {
  DOUBT_SAVED_TEXT,
  INCOMING_PAYMENT_TEXT,
  OUTGOING_PAYMENT_TEXT,
  PAY_ANSWER_TEXT,
  RECEIVED_REQUEST_TEXT,
  SENT_REQUEST_TEXT,
  canBePaid,
  confirmationText,
  doubtProblem,
  historyWith,
  separateBitcoinText,
  tooSmallText,
} from '../paymentText';

const BEN = '5fpe1iozempar1row5gyyn51y4i1sir7r7eu9krab1x3i5oen1gy';
const money = { asset: 'usdt' as PaymentAsset, amount: 5_000_000n };

describe('the texts of states and answers', () => {
  // The compiler checks that no value is missing.
  it.each(
    Object.entries({ SENT_REQUEST_TEXT, RECEIVED_REQUEST_TEXT, OUTGOING_PAYMENT_TEXT, INCOMING_PAYMENT_TEXT, PAY_ANSWER_TEXT }),
  )('gives every value of %s a sentence', (_, texts) => {
    for (const text of Object.values(texts)) expect(text).toMatch(/^[A-Z].*\.$/);
  });

  it('never invites to pay again while a payment may still be made', () => {
    for (const text of [RECEIVED_REQUEST_TEXT.unsure, OUTGOING_PAYMENT_TEXT.unsure, PAY_ANSWER_TEXT.unsure]) {
      expect(text).toBe('We do not know yet if this was sent. Do not pay again. We keep checking.');
    }
    expect(PAY_ANSWER_TEXT['on-its-way']).not.toMatch(/again/);
    expect(PAY_ANSWER_TEXT['in-progress']).not.toMatch(/again/);
  });
});

it('does not say who cancelled a request, because both sides can', () => {
  expect(SENT_REQUEST_TEXT.cancelled).toBe('This request was cancelled.');
});

it('offers to pay a request that is open or may be paid, and does not promise to check the second', () => {
  const states = Object.keys(RECEIVED_REQUEST_TEXT) as ReceivedRequest['state'][];
  expect(states.filter((state) => canBePaid({ state }))).toEqual(['open', 'may-be-paid']);
  expect(RECEIVED_REQUEST_TEXT['may-be-paid']).toMatch(/may have paid/);
  expect(RECEIVED_REQUEST_TEXT['may-be-paid']).not.toMatch(/keep checking/);
});

it('says why an answer about a payment was not taken, and never that a payment failed', () => {
  expect(doubtProblem('done')).toBeUndefined();
  expect(doubtProblem('in-progress')).toBe('An earlier payment is still on its way. Wait until it has ended.');
  expect(doubtProblem('offline')).toMatch(/^Couldn't reach the network/);
  expect(doubtProblem('not-needed')).toMatch(/needs no answer/);
  for (const answer of ['other', 'unsure'] as const) expect(doubtProblem(answer)).toMatch(/^Couldn't save your answer/);
});

it('says that an answer is saved, and that the warning before a payment stays', () => {
  expect(DOUBT_SAVED_TEXT).toBe('Saved. You are still warned before you pay.');
});

it('refuses to ask for an amount that nobody could send', () => {
  expect(tooSmallText('btc', 294n)).toBe('Ask for at least 0.00000295 BTC. Less cannot be sent.');
  expect(tooSmallText('btc', 295n)).toBeUndefined();
  expect(tooSmallText('btc', 0n)).toBeUndefined();
  expect(tooSmallText('usdt', 1n)).toBeUndefined();
});

describe('confirmationText', () => {
  it('says what the user agrees to', () => {
    expect(confirmationText({ kind: 'may-be-paid' })).toMatch(/pay twice/);
    expect(confirmationText({ kind: 'earlier-may-be-paid' })).toMatch(/earlier payment .* may have been made.*pay twice/);
    expect(confirmationText({ kind: 'may-be-cancelled' })).toMatch(/may have cancelled/);
  });

  it('names the amount that was asked for', () => {
    const asked = { asset: 'usd', amount: '10' };
    expect(confirmationText({ kind: 'priced-by-rate', asked })).toMatch(/asked for 10 USD\..*exchange rate/);
    expect(confirmationText({ kind: 'other-amount', asked })).toMatch(/asked for 10 USD\..*instead/);
  });
});

describe('separateBitcoinText', () => {
  const states = Object.keys(SENT_REQUEST_TEXT) as SentRequest['state'][];

  it('says where the Bitcoin is in every state in which it has arrived', () => {
    const withText = states.filter((state) => separateBitcoinText({ asset: 'btc', state }));
    expect(withText).toEqual(['paid', 'not-confirmed', 'paid-too-late']);
  });

  it('says nothing about USD₮, which the balance shows', () => {
    for (const state of states) expect(separateBitcoinText({ asset: 'usdt', state })).toBeUndefined();
  });
});

describe('historyWith', () => {
  const request = { ...money, note: '', stopReason: '' };
  const people: PeopleSnapshot = {
    contacts: [],
    sentRequests: [
      { ...request, id: 'asked', payer: BEN, state: 'waiting', createdAtMs: 1 },
      { ...request, id: 'asked-other', payer: 'other', state: 'waiting', createdAtMs: 9 },
    ],
    receivedRequests: [{ ...request, id: 'received', payee: BEN, state: 'paid', createdAtMs: 3 }],
    outgoingPayments: [
      { ...money, id: 'for-request', payee: BEN, requestId: 'received', state: 'paid', createdAtMs: 4 },
      { ...money, id: 'direct', payee: BEN, requestId: null, state: 'unsure', createdAtMs: 2 },
    ],
    incomingPayments: [
      { ...money, id: 'credited', payer: BEN, state: 'received', receivedAtMs: 5 },
      { ...money, id: 'confirming', payer: BEN, state: 'confirming', receivedAtMs: null },
    ],
  };

  it('lists what one person and I asked and paid, the newest first', () => {
    expect(historyWith(people, BEN).map(({ id }) => id)).toEqual(['confirming', 'credited', 'received', 'direct', 'asked']);
  });

  it('marks only requests as having a page', () => {
    const directions = Object.fromEntries(historyWith(people, BEN).map(({ id, direction }) => [id, direction]));
    expect(directions).toMatchObject({ asked: 'sent', received: 'received' });
    expect(directions.direct).toBeUndefined();
    expect(directions.credited).toBeUndefined();
  });
});
