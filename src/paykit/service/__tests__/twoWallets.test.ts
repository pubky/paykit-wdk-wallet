// Two phones that pay each other. Read the top of fakeWalletPair.ts first: this
// proves our code against a script of Paykit's protocol, and not Paykit itself.
import { FeedWake } from '@synonymdev/react-native-paykit';

import { makeTemporaryFolder } from '../../store/__tests__/nodeDatabase';
import type { PaymentReview } from '../peopleTypes';
import type { PaymentPreview } from '../paying';
import { startTwoPhones, type Chain, type Phone } from './fakeWalletPair';

const AMOUNTS = { btc: { amount: 1_000n, text: '0.00001' }, usdt: { amount: 2_500_000n, text: '2.5' } } as const;
const never = () => new Promise<never>(() => {});

/** Lets both phones finish what they can do now. One phone's work can be news for the other. */
async function settle() {
  for (let round = 0; round < 5; round += 1) await jest.advanceTimersByTimeAsync(0);
}

let folder: ReturnType<typeof makeTemporaryFolder>;
let ana: Phone;
let ben: Phone;
let chain: Chain;

beforeEach(async () => {
  jest.useFakeTimers();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  folder = makeTemporaryFolder();
  ({ ana, ben, chain } = startTwoPhones(folder.path));
  await settle();
});

afterEach(() => {
  ana.close();
  ben.close();
  folder.remove();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function addEachOther() {
  ana.people.addContact(ben.pubky, 'Ben');
  ben.people.addContact(ana.pubky, 'Ana');
  await settle();
}

/** Ana asks Ben, and the request has reached him. Answers its ID on Ben's phone. */
async function askBen(asset: 'btc' | 'usdt' = 'usdt') {
  await ana.people.ask({ payer: ben.pubky, asset, amount: AMOUNTS[asset].amount, note: 'Lunch' });
  await settle();
  return ben.people.getSnapshot().receivedRequests[0]!.id;
}

function reviewOf(preview: PaymentPreview): PaymentReview {
  if (preview.step !== 'review') throw new Error(`There is no review: ${JSON.stringify(preview)}`);
  return preview.review;
}

const sent = () => ana.people.getSnapshot().sentRequests;
const received = () => ben.people.getSnapshot().receivedRequests;

describe('two contacts', () => {
  it('wait for each other, and are linked once both have added the other', async () => {
    ana.people.addContact(ben.pubky, 'Ben');
    await settle();
    expect(ana.people.getSnapshot().contacts).toMatchObject([{ name: 'Ben', state: 'linking' }]);

    ben.people.addContact(ana.pubky, 'Ana');
    await settle();
    // The feed brings no news about a message that the other side took.
    for (const phone of [ana, ben]) {
      await jest.advanceTimersByTimeAsync(60_000);
      phone.wallet.wake(FeedWake.Quiet);
      await settle();
      phone.wallet.wake(FeedWake.Quiet);
      await settle();
    }
    expect(ana.people.getSnapshot().contacts).toMatchObject([{ state: 'linked' }]);
    expect(ben.people.getSnapshot().contacts).toMatchObject([{ state: 'linked' }]);
  });
});

describe.each(['btc', 'usdt'] as const)('a request in %s', (asset) => {
  const { amount, text } = AMOUNTS[asset];

  /** The whole way. `between` runs after each step. */
  async function askAndPay(between: () => Promise<void> = async () => {}) {
    await addEachOther();
    await between();
    const id = await askBen(asset);
    await between();
    expect(received()).toMatchObject([{ payee: ana.pubky, asset, amount, note: 'Lunch', state: 'open' }]);
    const review = reviewOf(await ben.people.previewRequest(id));
    expect(review).toMatchObject({ payee: ana.pubky, asset, amount, confirmations: [] });
    expect(await ben.people.pay(review)).toBe('paid');
    await settle();
    await between();
  }

  function expectPaidOnce() {
    expect(chain.transactions).toMatchObject([{ amount: { asset, value: text } }]);
    expect(ana.credits()).toMatchObject([{ payer: ben.pubky, reference: sent()[0]!.id, asset, amount: text }]);
    expect(sent()).toMatchObject([{ payer: ben.pubky, state: 'paid' }]);
    expect(received()).toMatchObject([{ state: 'paid' }]);
    expect(ben.people.getSnapshot().outgoingPayments).toMatchObject([{ payee: ana.pubky, asset, amount, state: 'paid' }]);
    expect(ana.wallet.events).toEqual([]);
  }

  it('is paid, and credited once with its payer and its reference', async () => {
    await askAndPay();
    expectPaidOnce();

    // Nothing is left to do for either phone after its next read.
    ana.wallet.wake(FeedWake.Ready);
    ben.wallet.wake(FeedWake.Ready);
    await settle();
    expectPaidOnce();
    expect(ben.wallet.outcomes).toEqual([]);
  });

  it.each([
    ['the payee', () => [ana]],
    ['the payer', () => [ben]],
    ['both', () => [ana, ben]],
  ])('is paid and credited once when %s restarts after each step', async (_name, phones) => {
    await askAndPay(async () => {
      phones().forEach((phone) => phone.restart());
      await settle();
    });
    expectPaidOnce();
  });

  it('is credited after the block that confirms it, which brings no news', async () => {
    chain.confirms = false;
    await askAndPay();
    expect(sent()).toMatchObject([{ state: 'confirming' }]);
    expect(ana.credits()).toEqual([]);

    chain.confirms = true;
    await jest.advanceTimersByTimeAsync(30_000);
    ana.wallet.wake(FeedWake.Quiet);
    await settle();
    expectPaidOnce();
  });

  it('is paid once when the payer stops right after the transaction went out', async () => {
    await addEachOther();
    const review = reviewOf(await ben.people.previewRequest(await askBen(asset)));
    ben.afterBroadcast = never;
    void ben.people.pay(review);
    await settle();
    expect(received()).toMatchObject([{ state: 'on-its-way' }]);

    ben.restart();
    await settle();
    expectPaidOnce();
  });

  it('exists once when the payee stops before it hears that it was sent', async () => {
    await addEachOther();
    const send = ana.wallet.sendRequest.getMockImplementation()!;
    ana.wallet.sendRequest.mockImplementationOnce(async (...args) => {
      await send(...args);
      return never();
    });
    void ana.people.ask({ payer: ben.pubky, asset, amount, note: '' });
    await settle();
    ana.restart();
    await settle();
    expect(sent()).toMatchObject([{ state: 'waiting' }]);
    expect(received()).toHaveLength(1);
    await ben.people.pay(reviewOf(await ben.people.previewRequest(received()[0]!.id)));
    await settle();
    expectPaidOnce();
  });

  it('is credited once when the payee stops before it stores the credit', async () => {
    const confirm = ana.wallet.confirmPayment.getMockImplementation()!;
    ana.wallet.confirmPayment.mockImplementationOnce(async (...args) => {
      await confirm(...args);
      return never();
    });
    await askAndPay();
    expect(ana.credits()).toEqual([]);
    expect(ana.wallet.events).not.toEqual([]);

    ana.restart();
    await settle();
    expectPaidOnce();
  });

  it('is paid once after two taps', async () => {
    await addEachOther();
    const review = reviewOf(await ben.people.previewRequest(await askBen(asset)));
    const answers = await Promise.all([ben.people.pay(review), ben.people.pay(review)]);
    await settle();
    expect(answers).toEqual(['paid', 'in-progress']);
    expectPaidOnce();
  });
});

describe('a request that is not paid', () => {
  it('can be rejected by the payer', async () => {
    await addEachOther();
    expect(await ben.people.rejectRequest(await askBen())).toBe('rejected');
    await settle();
    expect(received()).toMatchObject([{ state: 'rejected' }]);
    expect(sent()).toMatchObject([{ state: 'rejected' }]);
  });

  it('can be cancelled by the payee', async () => {
    await addEachOther();
    await askBen();
    await ana.people.cancelRequest(sent()[0]!.id);
    await settle();
    expect(received()).toMatchObject([{ state: 'cancelled' }]);
    expect(sent()).toMatchObject([{ state: 'cancelled' }]);
  });
});

it('a payment that crosses the cancellation still counts', async () => {
  await addEachOther();
  const review = reviewOf(await ben.people.previewRequest(await askBen()));
  let broadcast = () => {};
  ben.afterBroadcast = () => new Promise((resolve) => (broadcast = resolve));
  const answer = ben.people.pay(review);
  await settle();
  await ana.people.cancelRequest(sent()[0]!.id);
  broadcast();
  expect(await answer).toBe('paid');
  await settle();
  expect(sent()).toMatchObject([{ state: 'paid' }]);
  expect(ana.credits()).toHaveLength(1);
});

describe('a payment without a request', () => {
  const reviewPayment = async () => reviewOf(await ben.people.previewContact(ana.pubky, AMOUNTS.usdt.amount));

  it('goes to the address in the list, and is credited to its payer', async () => {
    await addEachOther();
    expect(await ben.people.pay(await reviewPayment())).toBe('paid');
    await settle();
    expect(chain.transactions).toEqual([{ to: ana.usdtAddress, amount: { asset: 'usdt', value: '2.5' } }]);
    expect(ana.credits()).toMatchObject([{ payer: ben.pubky, reference: null }]);
    expect(ana.people.getSnapshot().incomingPayments).toMatchObject([
      { payer: ben.pubky, asset: 'usdt', amount: AMOUNTS.usdt.amount, state: 'received' },
    ]);
  });

  it('needs a list, so the contact must have added us', async () => {
    ben.people.addContact(ana.pubky, 'Ana');
    await settle();
    expect(await ben.people.previewContact(ana.pubky, 1n)).toEqual({ step: 'failed', failure: 'no-list' });
  });

  it('is not repeated while the first one is open, also after a restart', async () => {
    await addEachOther();
    ben.afterBroadcast = never;
    void ben.people.pay(await reviewPayment());
    await settle();
    expect(await ben.people.pay(await reviewPayment())).toBe('in-progress');

    ben.restart();
    await settle();
    expect(chain.transactions).toHaveLength(1);
    expect(ana.credits()).toHaveLength(1);
  });
});
