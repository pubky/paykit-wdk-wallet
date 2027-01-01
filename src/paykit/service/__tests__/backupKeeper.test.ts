import { HomeserverError, WalletError } from '@synonymdev/react-native-paykit';

import { withIdentitySecret } from '../../../pubky/identity';
import { readBackup } from '../../backup/backupFormat';
import { backupKeyFrom, openBackup } from '../../backup/sealedFile';
import { AttemptJournal } from '../../method/attemptJournal';
import { identityToPubky } from '../../homeserver/z32';
import { CREATE_TABLE as CREATE_ADDRESSES } from '../../method/issuedAddresses';
import { openNodeDatabase } from '../../store/__tests__/nodeDatabase';
import { BackupKeeper, type BackupStatus } from '../backupKeeper';
import { ContactRecords } from '../contactRecords';
import { CreditRecords } from '../creditRecords';
import { OrderRecords } from '../orderRecords';
import { PaymentRecords } from '../paymentRecords';
import { bytes32, failure, FakeWallet } from './fakeWallet';

jest.mock('expo-crypto', () => ({
  getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(bytes),
}));
jest.mock('react-native-nitro-modules', () => ({}));
jest.mock('../../../pubky/identity', () => ({ withIdentitySecret: jest.fn() }));

const ANA = identityToPubky(bytes32(1));
const SECRET = new Uint8Array(32).fill(5);
const APP_ID = '0a'.repeat(16);
const SIGNER_ID = '0b'.repeat(16);

function setUp() {
  const wallet = Object.assign(new FakeWallet(), { appId: async () => new Uint8Array(16).fill(10).buffer });
  const database = openNodeDatabase(':memory:');
  const contacts = new ContactRecords(database);
  const journal = new AttemptJournal(database);
  new OrderRecords(database);
  new CreditRecords(database);
  new PaymentRecords(database);
  database.exec(CREATE_ADDRESSES);
  const files: Uint8Array[] = [];
  const put = jest.fn(async (_identity: ArrayBuffer, _path: string, file: ArrayBuffer) => void files.push(new Uint8Array(file)));
  const statuses: BackupStatus[] = [];
  const phone = { signerId: SIGNER_ID };
  const keeper = new BackupKeeper({
    wallet,
    database,
    homeserver: { put },
    addresses: { highest: async () => 4 },
    publicKey: ANA,
    loadSignerId: async () => phone.signerId,
    readPhrase: async () => 'phrase',
    onStatus: (status) => statuses.push(status),
  });
  const read = (file = files.at(-1)!) => readBackup(openBackup(backupKeyFrom(SECRET), ANA, file), ANA);
  return { wallet, contacts, journal, files, put, statuses, phone, keeper, read };
}

const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);

let warn: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.mocked(withIdentitySecret).mockImplementation((_readPhrase, action) => action({ publicKey: ANA, secret: SECRET }));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('gathers changes, and makes one backup of all that the phone has', async () => {
  const { keeper, contacts, files, read, statuses } = setUp();
  keeper.soon();
  await wait(2_999);
  contacts.add('ben', 'Ben');
  keeper.soon();
  expect(files).toHaveLength(0);
  await wait(1);
  expect(files).toHaveLength(1);
  expect(read()).toMatchObject({
    publicKey: ANA,
    appId: APP_ID,
    signerId: SIGNER_ID,
    highestIssuedAddress: 4,
    rows: { contacts: [{ pubky: 'ben' }] },
  });
  expect(new TextDecoder().decode(read().paykitBackup)).toBe('backup of Paykit');
  expect(statuses).toEqual([{ failing: false, lastBackupAtMs: read().takenAtMs }]);
});

it('takes the rows after the backup of Paykit, so that they have every payment that it knows', async () => {
  const { keeper, wallet, journal, read } = setUp();
  const backup = wallet.backup.getMockImplementation()!;
  wallet.backup.mockImplementationOnce(async () => {
    journal.start({ attemptId: '1', endpoint: 'e', payer: ANA, payee: ANA, address: 'a', amount: 1n });
    return backup();
  });
  await keeper.now();
  expect(read().rows.payment_attempts).toHaveLength(1);
});

it('does nothing when the feed and the rows are as they were', async () => {
  const { keeper, wallet, contacts, phone, files } = setUp();
  const runs = async (position?: string) => {
    keeper.soon(position);
    await wait(3_000);
    return files.length;
  };
  expect(await runs('1:1')).toBe(1);
  expect(await runs('1:1')).toBe(1);
  expect(await runs()).toBe(1);
  expect(wallet.count('backup')).toBe(1);

  expect(await runs('1:2')).toBe(2);
  contacts.add('ben', 'Ben');
  expect(await runs()).toBe(3);
  phone.signerId = '0c'.repeat(16);
  expect(await runs()).toBe(4);
});

it('sees what changed while a backup was made', async () => {
  const { keeper, wallet, contacts, files } = setUp();
  const backup = wallet.backup.getMockImplementation()!;
  wallet.backup.mockImplementationOnce(async () => {
    const bytes = await backup();
    contacts.add('ben', 'Ben');
    keeper.soon();
    return bytes;
  });
  keeper.soon();
  await wait(6_000);
  expect(files).toHaveLength(2);
});

it('makes one backup at a time', async () => {
  const { keeper, wallet } = setUp();
  let finish = (_: ArrayBuffer) => {};
  wallet.backup.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  keeper.soon('1:1');
  await wait(3_000);
  keeper.soon('1:2');
  await wait(3_000);
  expect(wallet.backup).toHaveBeenCalledTimes(1);
  finish(new ArrayBuffer(0));
  await wait(0);
  expect(wallet.backup).toHaveBeenCalledTimes(2);
});

it('tries a failed one again with growing pauses, and says so without any content', async () => {
  const { keeper, put, files, statuses } = setUp();
  put.mockRejectedValueOnce(new HomeserverError.Unavailable()).mockRejectedValueOnce(new Error('private text'));
  keeper.soon();
  await wait(3_000);
  expect(statuses).toEqual([{ failing: true }]);
  // A change does not make the pause shorter.
  keeper.soon();
  await wait(9_999);
  expect(put).toHaveBeenCalledTimes(1);
  await wait(1);
  expect(put).toHaveBeenCalledTimes(2);
  await wait(19_999);
  expect(files).toHaveLength(0);
  await wait(1);
  expect(files).toHaveLength(1);
  expect(statuses).toEqual([{ failing: true }, { failing: false, lastBackupAtMs: expect.any(Number) }]);
  expect(warn.mock.calls.join()).not.toContain('private text');
});

it('makes the one that is due at once in the background, and no other', async () => {
  const { keeper, files } = setUp();
  keeper.soon();
  keeper.enterBackground();
  await wait(0);
  expect(files).toHaveLength(1);
  keeper.enterBackground();
  await wait(60_000);
  expect(files).toHaveLength(1);
});

it('leaves the backup to the other phone when that took over', async () => {
  const { keeper, wallet, put, statuses } = setUp();
  wallet.backup.mockRejectedValue(new WalletError.Recovery(failure('paused')));
  keeper.soon();
  await wait(60_000);
  await keeper.now();
  expect(wallet.backup).toHaveBeenCalledTimes(2);
  expect(put).not.toHaveBeenCalled();
  expect(statuses).toEqual([]);
});

describe('now', () => {
  it('makes a backup also when nothing seems to have changed', async () => {
    const { keeper, files } = setUp();
    await keeper.now();
    await keeper.now();
    expect(files).toHaveLength(2);
  });

  it('throws when it fails', async () => {
    const { keeper, put } = setUp();
    put.mockRejectedValueOnce(new HomeserverError.Unavailable());
    await expect(keeper.now()).rejects.toBeDefined();
  });
});

it('writes nothing after it was stopped', async () => {
  const { keeper, wallet, put } = setUp();
  let finish = (_: ArrayBuffer) => {};
  wallet.backup.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  keeper.soon();
  await wait(3_000);
  keeper.stop();
  finish(new ArrayBuffer(0));
  keeper.soon();
  await wait(60_000);
  expect(wallet.backup).toHaveBeenCalledTimes(1);
  expect(put).not.toHaveBeenCalled();
});

it('never seals with the key of another phrase', async () => {
  const { keeper, put } = setUp();
  jest.mocked(withIdentitySecret).mockImplementation((_readPhrase, action) => action({ publicKey: 'ben', secret: SECRET }));
  await expect(keeper.now()).rejects.toThrow();
  expect(put).not.toHaveBeenCalled();
});
