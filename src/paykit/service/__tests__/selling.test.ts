import {
  MessageDelivery,
  NoticeSubject,
  PayeeStatus,
  RequestDestination,
  RequestDraft,
  StoppedBy,
  WalletError,
  WalletNoticeKind,
  type PayeeRequest,
  type WalletNotice,
} from '@synonymdev/react-native-paykit';

import { BTC_CHAIN } from '../../../config/btcChain';
import { EVM_CHAIN } from '../../../config/evmChain';
import { identityToPubky } from '../../homeserver/z32';
import { openNodeDatabase, type NodeDatabase } from '../../store/__tests__/nodeDatabase';
import { toHex } from '../bytes';
import { CreditRecords } from '../creditRecords';
import { OrderRecords } from '../orderRecords';
import { PaykitError } from '../paykitErrors';
import { Selling } from '../selling';
import { bytes32, failure, FakeWallet, payeeRequest } from './fakeWallet';

const ANA = identityToPubky(bytes32(2));
const USDT_ADDRESS = '0x52908400098527886E0F7030069857D2E4169EE7';
const USDT = { payer: ANA, asset: 'usdt', amount: 2_500_000n, note: 'Lunch 🍜' } as const;
const BTC = { payer: ANA, asset: 'btc', amount: 1_000n, note: '' } as const;

const maybeSent = () => new WalletError.OutcomeUnknown(failure('maybe_sent'));
const offline = () => new WalletError.RetryLater(failure('transport'));

let wallet: FakeWallet;
let database: NodeDatabase;
let issue: jest.Mock<Promise<string>, [string, string]>;
let lastByte: number;
let selling: Selling;
let warn: jest.SpyInstance;

/** The app starts again. The database and what Paykit keeps stay. */
function restart() {
  selling = new Selling(
    wallet,
    new OrderRecords(database),
    new CreditRecords(database),
    { issue },
    async () => USDT_ADDRESS,
    (length) => new Uint8Array(length).fill((lastByte += 1)),
  );
}

const orders = () => new OrderRecords(database).all();
const credits = () => new CreditRecords(database).all();
const stateOf = async (id: string) => (await selling.activity()).requests.find((request) => request.id === id)?.state;

/** What Paykit keeps of the first request. Change it to play the payer. */
function entry(): PayeeRequest {
  const [first] = wallet.activity;
  if (!first) throw new Error('Paykit has no request');
  return first;
}

/** Paykit has the request, but the app never hears so. */
function sendWithoutAnswer(answer: () => Promise<never>) {
  const send = wallet.sendRequest.getMockImplementation()!;
  wallet.sendRequest.mockImplementationOnce(async (payer, draft) => {
    await send(payer, draft);
    return answer();
  });
}

/** A payment that came without a request. */
function addPayment(number: number) {
  const payment = payeeRequest({
    record: bytes32(number),
    payer: bytes32(2),
    amount: { asset: 'usdt', value: '5' },
    status: PayeeStatus.ProofReceived,
  });
  wallet.activity.push(payment);
  return payment;
}

beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  wallet = new FakeWallet();
  database = openNodeDatabase(':memory:');
  lastByte = 0;
  let lastAddress = 0;
  issue = jest.fn(async (_payer: string, _purpose: string) => `tb1-address-${(lastAddress += 1)}`);
  restart();
});
afterEach(() => warn.mockRestore());

describe('asking for a payment', () => {
  it('sends the amount, the address and the note', async () => {
    const id = await selling.ask(USDT);
    const metadataJson = new Uint8Array(new TextEncoder().encode('{"note":"Lunch 🍜"}')).buffer;
    expect(wallet.sendRequest.mock.calls).toEqual([
      [
        bytes32(2),
        RequestDraft.create({
          amount: { asset: 'usdt', value: '2.5' },
          destination: new RequestDestination.Endpoints({
            endpoints: [{ identifier: EVM_CHAIN.endpointId, payload: USDT_ADDRESS }],
          }),
          paymentReference: id,
          metadataJson,
        }),
      ],
    ]);
    const sentMetadata = wallet.sendRequest.mock.calls[0]![1].metadataJson!;
    expect(new TextDecoder().decode(sentMetadata)).toBe('{"note":"Lunch 🍜"}');
    expect(orders()).toMatchObject([{ reference: id, state: 'sent' }]);
    expect(issue).not.toHaveBeenCalled();
  });

  it('gives each Bitcoin request a new address and a new reference, and leaves out an empty note', async () => {
    const first = await selling.ask(BTC);
    const second = await selling.ask(BTC);
    expect(first).not.toBe(second);
    expect(issue.mock.calls).toEqual([
      [ANA, 'request'],
      [ANA, 'request'],
    ]);
    const drafts = wallet.sendRequest.mock.calls.map(([, draft]) => draft);
    expect(drafts.map(({ amount }) => amount.value)).toEqual(['0.00001', '0.00001']);
    expect(drafts.map(({ metadataJson }) => metadataJson)).toEqual([undefined, undefined]);
    expect(drafts.map(({ destination }) => destination)).toEqual(
      ['tb1-address-1', 'tb1-address-2'].map(
        (payload) => new RequestDestination.Endpoints({ endpoints: [{ identifier: BTC_CHAIN.endpointId, payload }] }),
      ),
    );
  });

  it('saves the order before it sends the request', async () => {
    let savedFirst;
    wallet.sendRequest.mockImplementationOnce(async () => {
      savedFirst = orders();
      throw offline();
    });
    await expect(selling.ask(USDT)).rejects.toThrow(PaykitError);
    expect(savedFirst).toMatchObject([{ state: 'saved', amount: '2.5', note: 'Lunch 🍜' }]);
  });

  it('sends nothing when the order cannot be saved', async () => {
    database.beforeStatement = (sql) => {
      if (sql.startsWith('INSERT')) throw new Error('disk full');
    };
    await expect(selling.ask(USDT)).rejects.toThrow(PaykitError);
    expect(wallet.sendRequest).not.toHaveBeenCalled();
  });

  it('saves and sends nothing without an address', async () => {
    issue.mockRejectedValueOnce(new Error('no answer'));
    await expect(selling.ask(BTC)).rejects.toThrow(PaykitError);
    expect(orders()).toEqual([]);
    expect(wallet.sendRequest).not.toHaveBeenCalled();
  });

  it.each([
    ['a lost connection', offline()],
    ['a blocked contact', new WalletError.NeedsUser(failure('counterparty_blocked'))],
    ['no clear answer from the Dispatch', new WalletError.OutcomeUnknown(failure('transport_no_answer'))],
  ])('is not sent after %s', async (_name, error) => {
    wallet.sendRequest.mockRejectedValueOnce(error);
    await expect(selling.ask(USDT)).rejects.toThrow(PaykitError);
    expect((await selling.activity()).requests).toMatchObject([{ state: 'not-sent' }]);
  });

  it.each([
    ['Paykit cannot say', maybeSent()],
    ['Paykit kept it for later', new WalletError.OutcomeUnknown(failure('other', { keptBatch: bytes32(7) }))],
    ['the wallet was closed', new WalletError.Closed()],
    ['the error is unknown', new Error('unknown')],
  ])('may be sent when %s', async (_name, error) => {
    wallet.sendRequest.mockRejectedValueOnce(error);
    const id = await selling.ask(USDT);
    expect(await stateOf(id)).toBe('sending');
    expect(wallet.sendRequest).toHaveBeenCalledTimes(1);
  });

  it('may be sent when Paykit holds it back, and cannot be cancelled then', async () => {
    wallet.sendRequest.mockResolvedValueOnce({
      msgId: 'message-1',
      delivery: new MessageDelivery.Kept({ batchId: bytes32(7) }),
      request: { payee: bytes32(1), requestHash: bytes32(8) },
    });
    const id = await selling.ask(USDT);
    expect(orders()).toMatchObject([{ state: 'saved' }]);
    expect(await stateOf(id)).toBe('sending');
    await expect(selling.cancel(id)).rejects.toEqual(new PaykitError('try-again'));
  });
});

describe('a request whose sending had no clear end', () => {
  const isDecided = async (wholeRead = true) => {
    await selling.matchOrders(wholeRead);
    return orders()[0]?.state;
  };

  it('is not sent when the app stopped before it', async () => {
    wallet.sendRequest.mockReturnValueOnce(new Promise(() => {}));
    void selling.ask(USDT);
    await new Promise(setImmediate);
    restart();
    expect(await isDecided()).toBe('not-sent');
    expect(wallet.sendRequest).toHaveBeenCalledTimes(1);
  });

  it('is sent when the app stopped before the answer', async () => {
    sendWithoutAnswer(() => new Promise(() => {}));
    void selling.ask(USDT);
    await new Promise(setImmediate);
    restart();
    expect(await isDecided()).toBe('sent');
  });

  it('is sent when the app could not save the answer', async () => {
    database.beforeStatement = (sql) => {
      if (sql.startsWith('UPDATE')) throw new Error('disk full');
    };
    await expect(selling.ask(USDT)).rejects.toThrow(PaykitError);
    database.beforeStatement = () => {};
    restart();
    expect(await isDecided()).toBe('sent');
    expect(wallet.sendRequest).toHaveBeenCalledTimes(1);
  });

  it('is sent once Paykit shows it, also when the read was not whole', async () => {
    sendWithoutAnswer(() => Promise.reject(maybeSent()));
    const id = await selling.ask(USDT);
    expect(await isDecided(false)).toBe('sent');
    expect(await stateOf(id)).toBe('waiting');
  });

  describe('and that Paykit does not show', () => {
    const list = { entries: [], leftOut: 0n, notLoaded: 0n, complete: true };

    beforeEach(async () => {
      wallet.sendRequest.mockRejectedValueOnce(maybeSent());
      await selling.ask(USDT);
      restart();
    });

    it('is not sent after a whole read', async () => {
      // Payments on the homeserver are old ones.
      wallet.payeeActivity.mockResolvedValueOnce({ ...list, notLoaded: 1n });
      expect(await isDecided()).toBe('not-sent');
    });

    it('stays open when the read was not whole', async () => {
      expect(await isDecided(false)).toBe('saved');
    });

    it.each([
      ['is not complete', { ...list, complete: false }],
      ['leaves out a record', { ...list, leftOut: 1n }],
    ])('stays open when the list %s', async (_name, activity) => {
      wallet.payeeActivity.mockResolvedValueOnce(activity);
      expect(await isDecided()).toBe('saved');
      expect(await isDecided()).toBe('not-sent');
    });
  });

  it('stays open while it is being sent, and until a read that began after that', async () => {
    let fail: (error: Error) => void = () => {};
    wallet.sendRequest.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const asking = selling.ask(USDT);
    await new Promise(setImmediate);
    expect(await isDecided()).toBe('saved');

    fail(maybeSent());
    await asking;
    // This read may have begun before the end of the call.
    expect(await isDecided()).toBe('saved');
    expect(await isDecided()).toBe('not-sent');
  });
});

describe('a request that the payer answers', () => {
  it('is rejected, with a reason that is safe to show', async () => {
    const id = await selling.ask(USDT);
    const stopReason = `No\n\u202e${'x'.repeat(5_000)}`;
    Object.assign(entry(), { status: PayeeStatus.Rejected, stoppedBy: StoppedBy.Payer, stopReason });
    const [request] = (await selling.activity()).requests;
    expect(request).toMatchObject({ id, state: 'rejected' });
    expect(request?.stopReason).toMatch(/^No x{197}$/);
  });

  it.each([
    ['is no JSON', 'not json'],
    ['has a note that is no text', '{"note":{}}'],
    ['has another note', '{"note":"Send more"}'],
    ['is very deep', '['.repeat(16_000)],
  ])(
    'shows the note of the order when the metadata %s',
    async (_name, metadata) => {
      await selling.ask(USDT);
      entry().metadataJson = new Uint8Array(new TextEncoder().encode(metadata)).buffer;
      expect((await selling.activity()).requests).toMatchObject([{ note: 'Lunch 🍜', state: 'waiting' }]);
    },
  );

  it('logs none of their text', async () => {
    await selling.ask(USDT);
    Object.assign(entry(), { status: PayeeStatus.ProofReceived, stopReason: 'private text' });
    wallet.confirmPayment.mockRejectedValueOnce(offline());
    await selling.credit();
    await selling.activity();
    expect(warn.mock.calls).toEqual([['Paykit failed: RetryLater transport']]);
  });
});

describe('cancelling', () => {
  it('cancels the request', async () => {
    const id = await selling.ask(USDT);
    await selling.cancel(id);
    expect(wallet.cancelSentRequest.mock.calls).toEqual([[entry().record, undefined]]);
    expect(await stateOf(id)).toBe('cancelled');
  });

  it.each([
    ['it is cancelled already', new WalletError.Permanent(failure('cancelled'))],
    [
      'Paykit sends the cancellation later',
      new WalletError.OutcomeUnknown(failure('kept_batches_ahead', { keptBatch: bytes32(7) })),
    ],
  ])('is no failure when %s', async (_name, error) => {
    const id = await selling.ask(USDT);
    wallet.cancelSentRequest.mockRejectedValueOnce(error);
    await selling.cancel(id);
    expect(wallet.cancelSentRequest).toHaveBeenCalledTimes(1);
  });

  it('says when it failed', async () => {
    const id = await selling.ask(USDT);
    wallet.cancelSentRequest.mockRejectedValueOnce(offline());
    await expect(selling.cancel(id)).rejects.toEqual(new PaykitError('try-again'));
    expect(await stateOf(id)).toBe('waiting');
  });

  it('still credits a payment that crosses it', async () => {
    const id = await selling.ask(USDT);
    await selling.cancel(id);
    entry().status = PayeeStatus.ProofReceived;
    expect(await selling.credit()).toMatchObject({ waits: false });
    expect(credits()).toMatchObject([{ reference: id }]);
    expect(await stateOf(id)).toBe('paid');
  });
});

describe('crediting', () => {
  const refuseWith = (error: WalletError) => void wallet.confirmPayment.mockRejectedValueOnce(error);

  it('asks nothing before there is a proof', async () => {
    await selling.ask(USDT);
    expect(await selling.credit()).toMatchObject({ waits: false });
    expect(wallet.confirmPayment).not.toHaveBeenCalled();
  });

  it('credits a request once, also after a restart and a second proof', async () => {
    const id = await selling.ask(USDT);
    entry().status = PayeeStatus.ProofReceived;
    await selling.credit();
    await selling.credit();
    restart();
    Object.assign(entry(), { status: PayeeStatus.ProofReceived, attemptId: 'second' });
    expect(await selling.credit()).toMatchObject({ waits: false });
    expect(wallet.confirmPayment.mock.calls).toEqual([[entry().record, undefined]]);
    const record = toHex(entry().record);
    expect(credits()).toMatchObject([
      { record, payer: ANA, reference: id, asset: 'usdt', amount: '2.5' },
    ]);
    expect((await selling.activity()).requests).toMatchObject([{ id, state: 'paid', amount: 2_500_000n }]);
  });

  it('finishes a credit that could not be saved', async () => {
    const id = await selling.ask(USDT);
    entry().status = PayeeStatus.ProofReceived;
    database.beforeStatement = (sql) => {
      if (sql.startsWith('INSERT')) throw new Error('disk full');
    };
    await expect(selling.credit()).rejects.toThrow('StorageError');
    database.beforeStatement = () => {};
    restart();
    expect(entry().status).toBe(PayeeStatus.Receipted);
    expect(await stateOf(id)).toBe('confirming');
    await selling.credit();
    expect(credits()).toHaveLength(1);
  });

  it.each([
    ['gives no receipt yet', () => wallet.confirmPayment.mockResolvedValueOnce(undefined)],
    ['cannot be reached', () => wallet.confirmPayment.mockRejectedValueOnce(offline())],
  ])('waits while Paykit %s', async (_name, answer) => {
    const id = await selling.ask(BTC);
    entry().status = PayeeStatus.ProofReceived;
    answer();
    expect(await selling.credit()).toMatchObject({ waits: true });
    expect(credits()).toEqual([]);
    expect(await stateOf(id)).toBe('confirming');

    expect(await selling.credit()).toMatchObject({ waits: false });
    expect(await stateOf(id)).toBe('paid');
  });

  it('says whether something changed, and looks for notices once, only while a payment waits', async () => {
    addPayment(50);
    addPayment(51);
    wallet.confirmPayment.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
    expect(await selling.credit()).toEqual({ waits: true, unchecked: false, changed: false });
    expect(wallet.notices).toHaveBeenCalledTimes(1);
    expect(await selling.credit()).toEqual({ waits: false, unchecked: false, changed: true });
    expect(await selling.credit()).toEqual({ waits: false, unchecked: false, changed: false });
    expect(wallet.notices).toHaveBeenCalledTimes(1);
  });

  it('goes on with the next payment after an error', async () => {
    addPayment(50);
    addPayment(51);
    wallet.confirmPayment.mockRejectedValueOnce(offline());
    expect(await selling.credit()).toMatchObject({ waits: true });
    expect(credits()).toMatchObject([{ record: toHex(bytes32(51)) }]);
  });

  describe('many payments', () => {
    /** Runs one pass, and answers which payments it checked. */
    async function pass() {
      wallet.confirmPayment.mockClear();
      const answer = await selling.credit();
      return { ...answer, checked: wallet.confirmPayment.mock.calls.map(([record]) => new Uint8Array(record).at(-1)) };
    }

    beforeEach(() => {
      wallet.confirmPayment.mockResolvedValue(undefined);
      for (let number = 50; number < 62; number += 1) addPayment(number);
    });

    it('are checked a few at a time, each in its turn', async () => {
      expect(await pass()).toEqual({ waits: true, unchecked: true, changed: false, checked: [50, 51, 52, 53, 54] });
      expect(await pass()).toMatchObject({ unchecked: true, checked: [55, 56, 57, 58, 59] });
      expect(await pass()).toMatchObject({ unchecked: false, checked: [60, 61, 50, 51, 52] });
      expect(await pass()).toMatchObject({ waits: true, unchecked: false, checked: [53, 54, 55, 56, 57] });
    });

    it('do not hold up a new one, or one that changed', async () => {
      for (let round = 0; round < 3; round += 1) await pass();
      addPayment(70);
      wallet.activity[11]!.attemptId = 'second';
      expect((await pass()).checked).toEqual([61, 70, 53, 54, 55]);
    });

    it('count as not checked after an unexpected error', async () => {
      for (let round = 0; round < 3; round += 1) await pass();
      wallet.confirmPayment.mockRejectedValueOnce(new Error('unexpected'));
      await expect(selling.credit()).rejects.toThrow('unexpected');
      expect((await pass()).checked[0]).toBe(53);
    });
  });

  describe.each([
    ['maybe_credited', () => refuseWith(new WalletError.NeedsUser(failure('maybe_credited'))), 'not-confirmed'],
    ['settlement_bucket_full', () => refuseWith(new WalletError.NeedsUser(failure('settlement_bucket_full'))), 'not-confirmed'],
    ['payment_time_outside', () => refuseWith(new WalletError.Permanent(failure('payment_time_outside'))), 'paid-too-late'],
    [
      'the notice that it was credited elsewhere',
      () => {
        const settlement = new NoticeSubject.CreditedElsewhere({ record: entry().record, proof: bytes32(9) });
        wallet.noticeList.push({ kind: WalletNoticeKind.SettlementCreditedElsewhere, settlement } as WalletNotice);
        wallet.confirmPayment.mockResolvedValueOnce(undefined);
      },
      'not-confirmed',
    ],
  ])('after %s', (_name, refuse, state) => {
    let id: string;

    beforeEach(async () => {
      id = await selling.ask(USDT);
      entry().status = PayeeStatus.ProofReceived;
      refuse();
      expect(await selling.credit()).toMatchObject({ waits: false });
    });

    it('stops and credits nothing', async () => {
      expect(await selling.credit()).toMatchObject({ waits: false });
      expect(wallet.confirmPayment).toHaveBeenCalledTimes(1);
      expect(credits()).toEqual([]);
      expect(await stateOf(id)).toBe(state);
    });

    it.each([
      ['the app starts again', () => restart()],
      ['the record changes', () => void (entry().attemptId = 'other')],
    ])('asks again when %s', async (_when, change) => {
      change();
      await selling.credit();
      expect(wallet.confirmPayment).toHaveBeenCalledTimes(2);
      expect(await stateOf(id)).toBe('paid');
    });
  });

  it('leaves alone a request of another app or an earlier install', async () => {
    await selling.ask(USDT);
    entry().status = PayeeStatus.ProofReceived;
    database = openNodeDatabase(':memory:');
    restart();
    expect(await selling.credit()).toMatchObject({ waits: false });
    expect(wallet.confirmPayment).not.toHaveBeenCalled();
    expect((await selling.activity()).requests).toEqual([]);
    expect((await selling.activity()).paymentsWithoutRequest).toEqual([]);
  });
});

describe('payments without a request', () => {
  const states = async () => (await selling.activity()).paymentsWithoutRequest.map(({ state }) => state);

  it('are credited to the person who paid', async () => {
    const { record } = addPayment(50);
    const payment = { id: toHex(record), payer: ANA, asset: 'usdt', amount: 5_000_000n };
    expect((await selling.activity()).paymentsWithoutRequest).toEqual([{ ...payment, state: 'confirming', receivedAtMs: null }]);
    await selling.credit();
    expect(credits()).toMatchObject([{ reference: null, payer: ANA }]);
    expect((await selling.activity()).paymentsWithoutRequest).toEqual([
      { ...payment, state: 'received', receivedAtMs: expect.any(Number) },
    ]);
    expect((await selling.activity()).requests).toEqual([]);
  });

  it('can stay without a confirmation', async () => {
    addPayment(50);
    wallet.confirmPayment.mockRejectedValueOnce(new WalletError.NeedsUser(failure('maybe_credited')));
    await selling.credit();
    addPayment(51);
    expect(await states()).toEqual(['not-confirmed', 'confirming']);
  });
});
