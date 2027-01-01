import { ListCall, MessageDelivery, WalletError } from '@synonymdev/react-native-paykit';

import { EVM_CHAIN } from '../../../config/evmChain';
import { identityToPubky } from '../../homeserver/z32';
import { openNodeDatabase, type NodeDatabase } from '../../store/__tests__/nodeDatabase';
import { toHex } from '../bytes';
import { ContactRecords } from '../contactRecords';
import { Contacts } from '../contacts';
import { PaykitError } from '../paykitErrors';
import { bytes32, failure, FakeWallet } from './fakeWallet';

const ME = identityToPubky(bytes32(1));
const ANA = identityToPubky(bytes32(2));
const BEN = identityToPubky(bytes32(3));
const ANA_HEX = toHex(bytes32(2));
const USDT_ADDRESS = '0x52908400098527886E0F7030069857D2E4169EE7';

const offline = () => new WalletError.RetryLater(failure('transport'));
const accepted = new MessageDelivery.Accepted({ acceptedAtMs: 1n });

let wallet: FakeWallet;
let database: NodeDatabase;
let ownUsdtAddress: jest.Mock<Promise<string>>;
let contacts: Contacts;
let warn: jest.SpyInstance;

/** The app starts again. The database and what Paykit keeps stay. */
function restart() {
  contacts = new Contacts(wallet, new ContactRecords(database), ME, ownUsdtAddress);
}

const listMessageId = () => new ContactRecords(database).all()[0]?.listMessageId;

beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  wallet = new FakeWallet();
  database = openNodeDatabase(':memory:');
  ownUsdtAddress = jest.fn(async () => USDT_ADDRESS);
  restart();
});
afterEach(() => warn.mockRestore());

describe('adding a contact', () => {
  it('keeps the person, and shares the USD₮ address and nothing else', async () => {
    expect(contacts.add(ANA, 'Ana')).toBe('added');
    expect(contacts.all()).toEqual([{ pubky: ANA, name: 'Ana', state: 'linking' }]);
    await contacts.sync();
    expect(wallet.kept).toEqual(new Set([ANA_HEX]));
    expect(wallet.queueLists.mock.calls).toEqual([
      [
        [
          new ListCall.Publish({
            recipient: bytes32(2),
            endpoints: [{ identifier: EVM_CHAIN.endpointId, payload: USDT_ADDRESS, singleUse: false }],
          }),
        ],
      ],
    ]);
    expect(listMessageId()).toBe('message-1');
    expect(wallet.count('flush')).toBe(1);
  });

  it.each([
    ['a text that is no pubky', 'ana', 'not-a-pubky'],
    ['52 characters that are no key', '9'.repeat(52), 'not-a-pubky'],
    ['the own pubky', ME, 'own-pubky'],
    ['a contact', BEN, 'already-a-contact'],
  ])('refuses %s', (_name, pubky, result) => {
    contacts.add(BEN, 'Ben');
    expect(contacts.add(pubky, 'Other')).toBe(result);
    expect(contacts.all()).toMatchObject([{ name: 'Ben' }]);
  });

  it('works offline, and shares the list later', async () => {
    wallet.keepPeer.mockRejectedValueOnce(offline());
    contacts.add(ANA, 'Ana');
    await contacts.sync();
    expect(warn.mock.calls).toEqual([['Paykit failed: RetryLater transport']]);
    expect(contacts.all()).toHaveLength(1);
    await contacts.sync();
    expect(wallet.lists.size).toBe(1);
  });
});

describe('sharing the list', () => {
  it('happens once for each contact in one run of the app', async () => {
    contacts.add(ANA, 'Ana');
    contacts.add(BEN, 'Ben');
    await contacts.sync();
    await contacts.sync();
    expect(wallet.queueLists).toHaveBeenCalledTimes(2);
    expect(wallet.keepPeer).toHaveBeenCalledTimes(2);
    expect(ownUsdtAddress).toHaveBeenCalledTimes(1);
  });

  it('happens again after a restart, which sends nothing', async () => {
    contacts.add(ANA, 'Ana');
    await contacts.sync();
    restart();
    await contacts.sync();
    expect(wallet.queueLists).toHaveBeenCalledTimes(2);
    expect(wallet.keepPeer).toHaveBeenCalledTimes(1);
    expect(listMessageId()).toBe('message-1');
    expect(wallet.count('flush')).toBe(1);
  });

  it('is tried again when Paykit refused it, and does not stop the next contact', async () => {
    const refused = { recipient: bytes32(2), msgId: undefined, error: new WalletError.RetryLater(failure('read_again')) };
    wallet.queueLists.mockResolvedValueOnce([refused]);
    contacts.add(ANA, 'Ana');
    contacts.add(BEN, 'Ben');
    await contacts.sync();
    expect([...wallet.lists.keys()]).toEqual([toHex(bytes32(3))]);
    await contacts.sync();
    expect([...wallet.lists.keys()].sort()).toEqual([ANA_HEX, toHex(bytes32(3))]);
    expect(wallet.queueLists).toHaveBeenCalledTimes(3);
  });

  it('waits while the person is blocked', async () => {
    wallet.blocked.add(ANA_HEX);
    contacts.add(ANA, 'Ana');
    await contacts.sync();
    expect(wallet.keepPeer).not.toHaveBeenCalled();
    expect(wallet.queueLists).not.toHaveBeenCalled();
    wallet.blocked.clear();
    await contacts.sync();
    expect(wallet.lists.size).toBe(1);
  });

  it('fails as a whole when the app itself has a problem', async () => {
    new ContactRecords(database).add(ANA, 'Ana');
    ownUsdtAddress.mockRejectedValueOnce(new Error('WDK'));
    await expect(contacts.sync()).rejects.toThrow('WDK');
    await contacts.sync();
    expect(wallet.lists.size).toBe(1);
  });
});

describe('a contact', () => {
  it('is linked once their wallet accepted our message, and stays linked', async () => {
    contacts.add(ANA, 'Ana');
    await contacts.sync();
    expect(contacts.all()).toMatchObject([{ state: 'linking' }]);

    wallet.deliveries.set('message-1', accepted);
    expect(await contacts.sync()).toBe(true);
    expect(contacts.all()).toMatchObject([{ state: 'linked' }]);
    expect(await contacts.sync()).toBe(false);

    // Paykit forgets old deliveries.
    wallet.deliveries.clear();
    restart();
    await contacts.sync();
    expect(contacts.all()).toMatchObject([{ state: 'linked' }]);
  });

  it('can get another name', () => {
    contacts.add(ANA, 'Ana');
    contacts.rename(ANA, 'Anna');
    expect(contacts.all()).toMatchObject([{ pubky: ANA, name: 'Anna' }]);
  });
});

describe('removing a contact', () => {
  beforeEach(async () => {
    contacts.add(ANA, 'Ana');
    await contacts.sync();
    wallet.calls.length = 0;
  });

  it('takes back the list first, then the person, and sends that', async () => {
    await contacts.remove(ANA);
    expect(wallet.calls).toEqual(['withdrawListFrom', 'removePeers', 'flush']);
    expect(contacts.all()).toEqual([]);
    expect(wallet.kept.size + wallet.lists.size).toBe(0);
  });

  it.each([
    ['the withdrawal', () => wallet.withdrawListFrom.mockRejectedValueOnce(offline())],
    ['the removal', () => wallet.removePeers.mockRejectedValueOnce(offline())],
    ['the removal of this person', () => wallet.removePeers.mockResolvedValueOnce([{ peer: bytes32(2), error: offline() }])],
  ])('keeps them when %s fails, and shares the list again', async (_name, fail) => {
    fail();
    await expect(contacts.remove(ANA)).rejects.toEqual(new PaykitError('try-again'));
    expect(contacts.all()).toHaveLength(1);
    await contacts.sync();
    expect(wallet.lists.size).toBe(1);

    await contacts.remove(ANA);
    expect(contacts.all()).toEqual([]);
  });

  it('goes on when an earlier withdrawal stands', async () => {
    wallet.withdrawListFrom.mockRejectedValueOnce(new WalletError.NeedsUser(failure('list_delivery_unknown')));
    await contacts.remove(ANA);
    expect(contacts.all()).toEqual([]);
  });

  it('waits for a sync, which then does not share the list again', async () => {
    restart();
    const sync = contacts.sync();
    const removal = contacts.remove(ANA);
    await Promise.all([sync, removal, contacts.sync()]);
    expect(wallet.lists.size).toBe(0);
  });

  it('lets them be added again, with a new list', async () => {
    wallet.deliveries.set('message-1', accepted);
    await contacts.remove(ANA);
    expect(contacts.add(ANA, 'Ana')).toBe('added');
    await contacts.sync();
    expect(contacts.all()).toMatchObject([{ state: 'linking' }]);
    expect(wallet.lists.size).toBe(1);
    expect(listMessageId()).toBe('message-2');
  });
});
