import { MessageDelivery, PaymentStage, type NativeWalletInterface, type PaymentEntry } from '@synonymdev/react-native-paykit';

import { identityToPubky } from '../../homeserver/z32';
import { AttemptJournal } from '../../method/attemptJournal';
import { openNodeDatabase, type NodeDatabase } from '../../store/__tests__/nodeDatabase';
import { People } from '../people';
import { bytes32, FakeWallet } from './fakeWallet';

const ME = identityToPubky(bytes32(1));
const BEN = identityToPubky(bytes32(2));
const REQUEST = { payer: BEN, asset: 'usdt', amount: 1_000_000n, note: '' } as const;

/** Lets every promise that is ready go on. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

let wallet: FakeWallet;
let database: NodeDatabase;
let journal: AttemptJournal;
let people: People;
let backUpSoon: jest.Mock;

/** The app starts again. The database and what Paykit keeps stay. */
function restart() {
  journal = new AttemptJournal(database);
  people = new People(wallet as unknown as NativeWalletInterface, {
    database,
    ownPubky: ME,
    addresses: { issue: async () => 'bitcoin-address' },
    journal,
    ownUsdtAddress: async () => '0xMe',
    randomBytes: (length) => new Uint8Array(length).fill(7),
    restoredAtMs: undefined,
    resumeSoon: () => {},
    backUpSoon,
  });
}

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  wallet = new FakeWallet();
  backUpSoon = jest.fn();
  database = openNodeDatabase(':memory:');
  restart();
});
afterEach(() => jest.restoreAllMocks());

describe('the snapshot', () => {
  it('has the contacts at once, and changes after each call', async () => {
    const listener = jest.fn();
    people.subscribe(listener);
    people.addContact(BEN, 'Ben');
    await settle();
    expect(listener).toHaveBeenCalled();
    expect(people.getSnapshot().contacts).toMatchObject([{ name: 'Ben' }]);

    people.renameContact(BEN, 'Benno');
    await people.ask(REQUEST);
    await settle();
    expect(people.getSnapshot()).toMatchObject({ contacts: [{ name: 'Benno' }], sentRequests: [{ state: 'waiting' }] });

    restart();
    expect(people.getSnapshot().contacts).toMatchObject([{ name: 'Benno' }]);
    await people.removeContact(BEN);
    await settle();
    expect(people.getSnapshot().contacts).toEqual([]);
  });

  it('is the same object, and tells nobody, until something has changed', async () => {
    await people.ask(REQUEST);
    await settle();
    const before = people.getSnapshot();
    const listener = jest.fn();
    people.subscribe(listener);
    await people.duties.refresh();
    expect(people.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it('reads what we asked for once for each refresh', async () => {
    await people.duties.refresh();
    expect(wallet.count('payeeActivity')).toBe(1);
  });

  it('shows a contact as linked when adding another one found that out', async () => {
    people.addContact(BEN, 'Ben');
    await settle();
    wallet.deliveries.set('message-1', new MessageDelivery.Accepted({ acceptedAtMs: 1n }));
    people.addContact(identityToPubky(bytes32(3)), 'Cleo');
    await settle();
    expect(people.getSnapshot().contacts).toMatchObject([{ state: 'linked' }, { state: 'linking' }]);
  });

  it('follows the journal with one refresh for many changes, and never holds it up', async () => {
    const entry = { attemptId: 'a1', payee: bytes32(2), amount: { asset: 'usdt', value: '1' }, stage: PaymentStage.Paying };
    wallet.entries.push(entry as PaymentEntry);
    journal.start({ attemptId: 'a1', endpoint: 'e', payer: ME, payee: BEN, address: '0xBen', amount: 1n });
    journal.saveSigned('a1', { id: 'tx', raw: 'raw' });
    journal.markPaid('a1', {}, undefined);
    expect(wallet.calls).toEqual([]);
    await settle();
    expect(wallet.count('payments')).toBe(1);
    expect(people.getSnapshot().outgoingPayments).toMatchObject([{ payee: BEN, state: 'paid' }]);
  });

  it('stays as it was when a refresh fails, and the next one works', async () => {
    const before = people.getSnapshot();
    wallet.requests.mockRejectedValueOnce(new Error('private text'));
    people.refreshSoon();
    await settle();
    expect(people.getSnapshot()).toBe(before);
    expect(console.warn).toHaveBeenCalledWith('Paykit failed: not a Paykit error');
    await people.ask(REQUEST);
    await settle();
    expect(people.getSnapshot()).not.toBe(before);
  });
});

describe('a request that Paykit held back', () => {
  const state = async () => {
    await people.duties.refresh();
    return people.getSnapshot().sentRequests[0]?.state;
  };

  beforeEach(async () => {
    wallet.sendRequest.mockResolvedValueOnce({
      msgId: 'message-1',
      delivery: new MessageDelivery.Kept({ batchId: bytes32(7) }),
      request: { payee: bytes32(1), requestHash: bytes32(8) },
    });
    await people.ask(REQUEST);
    // The read before this one can be older than the request.
    await people.duties.matchOrders(true);
    expect(await state()).toBe('sending');
  });

  it('is not sent once Paykit holds nothing back and has no record of it, also after a restart', async () => {
    await people.duties.matchOrders(false);
    expect(await state()).toBe('sending');
    await people.duties.matchOrders(true);
    expect(await state()).toBe('not-sent');

    restart();
    await people.duties.matchOrders(true);
    expect(await state()).toBe('not-sent');
  });

  it('waits for its payer once Paykit has a record of it', async () => {
    wallet.activity.push({
      record: bytes32(9),
      requestHash: bytes32(8),
      paymentReference: '07'.repeat(16),
      payer: bytes32(2),
    } as never);
    await people.duties.matchOrders(true);
    expect(await state()).toBe('waiting');
  });
});

it('asks for a backup after each thing that the user does, and when a payment moves', async () => {
  const asks = async (action: () => unknown) => {
    backUpSoon.mockClear();
    await action();
    await settle();
    return backUpSoon.mock.calls.length > 0;
  };
  expect(await asks(() => people.addContact(BEN, 'Ben'))).toBe(true);
  expect(await asks(() => people.renameContact(BEN, 'Benno'))).toBe(true);
  expect(await asks(() => people.ask(REQUEST))).toBe(true);
  expect(await asks(() => people.cancelRequest(people.getSnapshot().sentRequests[0]!.id))).toBe(true);
  expect(await asks(() => people.resolveDoubt('00', 'paid'))).toBe(true);
  expect(await asks(() => people.removeContact(BEN))).toBe(true);
  expect(
    await asks(() =>
      journal.start({ attemptId: '1', endpoint: 'e', payer: ME, payee: BEN, address: '0xBen', amount: 1n }),
    ),
  ).toBe(true);
  expect(await asks(() => people.duties.refresh())).toBe(false);
});

it('asks once more after a slow refresh, which can save how a payment stands', async () => {
  let finish = (_: never[]) => {};
  wallet.payments.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  people.addContact(BEN, 'Ben');
  await settle();
  backUpSoon.mockClear();
  finish([]);
  await settle();
  expect(backUpSoon).toHaveBeenCalled();
});
