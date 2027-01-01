import { appStorage, getHighestIssuedAddress } from '../../../settings/appSettings';
import { openNodeDatabase, type NodeDatabase } from '../../store/__tests__/nodeDatabase';
import { leaveTransactionOpen } from '../../store/__tests__/openTransaction';
import { IssuedAddresses, type AddressSource } from '../issuedAddresses';

// react-native-mmkv keeps its values in memory under Jest, but still loads this native module.
jest.mock('react-native-nitro-modules', () => ({}));

let database: NodeDatabase;
/** The addresses that the chain knows. */
let used: Set<string>;
let source: AddressSource;
let addresses: IssuedAddresses;
/** Each phrase has other addresses. */
let phrase: string;

/** Starts with an empty database, as after a sign-out. */
function deleteDatabase() {
  database = openNodeDatabase(':memory:');
  addresses = new IssuedAddresses(database, source);
}

beforeEach(() => {
  appStorage.clearAll();
  phrase = 'phrase';
  used = new Set();
  source = {
    addressAt: async (accountIndex) => (phrase === 'phrase' ? `address-${accountIndex}` : `${phrase}-${accountIndex}`),
    hasTransactions: async (address) => used.has(address),
    scriptOf: (address) => `script of ${address}`,
  };
  deleteDatabase();
});

it('gives each payer another address, and never the spending account’s', async () => {
  expect(await Promise.all([addresses.issue('ana', 'request'), addresses.issue('ben', 'request')])).toEqual(['address-1', 'address-2']);
});

it('remembers who got an address', async () => {
  await addresses.issue('ana', 'list');
  expect(addresses.wasGivenInList('ana', 'script of address-1')).toBe(true);
  expect(addresses.wasGivenInList('ben', 'script of address-1')).toBe(false);
  expect(addresses.wasGivenInList('ana', 'script of address-2')).toBe(false);
  expect(database.get('SELECT account_index, address, purpose FROM issued_addresses')).toEqual({
    account_index: 1,
    address: 'address-1',
    purpose: 'list',
  });
});

it('tells the address of a request from one in a list', async () => {
  await addresses.issue('ana', 'request');
  expect(addresses.wasGivenInList('ana', 'script of address-1')).toBe(false);
});

it('never gives an address twice, also after the database was deleted', async () => {
  const given = [await addresses.issue('ana', 'request'), await addresses.issue('ana', 'request')];
  deleteDatabase();
  given.push(await addresses.issue('ben', 'request'));
  expect(given).toEqual(['address-1', 'address-2', 'address-3']);
});

it('starts at 1 for another phrase, and goes on where it was when a phrase is restored', async () => {
  const issueWith = (restored: string) => {
    phrase = restored;
    deleteDatabase();
    return addresses.issue('ana', 'request');
  };
  expect(await issueWith('first')).toBe('first-1');
  expect(await issueWith('first')).toBe('first-2');
  expect(await issueWith('second')).toBe('second-1');
  expect(await issueWith('first')).toBe('first-3');
  expect(await issueWith('second')).toBe('second-2');
});

it('keeps no address in the settings, which are not encrypted', async () => {
  await addresses.issue('ana', 'request');
  const keys = appStorage.getAllKeys();
  expect(keys).toHaveLength(1);
  expect(keys[0]).not.toContain('address-0');
});

it('goes on after the highest record when the setting is lost', async () => {
  await addresses.issue('ana', 'request');
  appStorage.clearAll();
  expect(await addresses.issue('ben', 'request')).toBe('address-2');
});

it('skips an address that was used on the chain', async () => {
  used = new Set(['address-1', 'address-2']);
  expect(await addresses.issue('ana', 'list')).toBe('address-3');
  expect(addresses.wasGivenInList('ana', 'script of address-1')).toBe(false);
});

it('gives nothing out, and uses nothing up, when the chain cannot be asked', async () => {
  const { hasTransactions } = source;
  source.hasTransactions = async () => {
    throw new Error('offline');
  };
  await expect(addresses.issue('ana', 'request')).rejects.toThrow('offline');
  expect(getHighestIssuedAddress('address-0')).toBe(0);
  source.hasTransactions = hasTransactions;
  expect(await addresses.issue('ana', 'request')).toBe('address-1');
});

it('stops waiting for WDK, so that the next one can get an address', async () => {
  const { addressAt } = source;
  source.addressAt = () => new Promise(() => {});
  jest.useFakeTimers();
  try {
    const refused = expect(addresses.issue('ana', 'request')).rejects.toThrow('Took too long');
    await jest.advanceTimersByTimeAsync(5_000);
    await refused;
  } finally {
    jest.useRealTimers();
  }
  source.addressAt = addressAt;
  expect(await addresses.issue('ana', 'request')).toBe('address-1');
});

it('gives nothing out when the record cannot be saved', async () => {
  database.beforeStatement = (sql) => {
    if (sql.startsWith('INSERT')) throw new Error('database or disk is full');
  };
  await expect(addresses.issue('ana', 'request')).rejects.toThrow();
  database.beforeStatement = () => {};
  expect(await addresses.issue('ana', 'request')).toBe('address-2');
});

it('records nothing inside a transaction that Paykit’s store could not end', async () => {
  const { rollbackWorks } = leaveTransactionOpen(database);
  await expect(addresses.issue('ana', 'list')).rejects.toThrow();
  expect(() => addresses.wasGivenInList('ana', 'script of address-1')).toThrow();

  rollbackWorks();
  const address = await addresses.issue('ana', 'list');
  expect(() => database.exec('ROLLBACK')).toThrow('no transaction is active');
  expect(addresses.wasGivenInList('ana', `script of ${address}`)).toBe(true);
});

it('starts after the highest used address when the phone has no record, past gaps of fewer than 40', async () => {
  used = new Set(['address-3', 'address-43']);
  expect(await addresses.issue('ana', 'request')).toBe('address-44');
});

it('looks ahead only when the phone has no record', async () => {
  await addresses.issue('ana', 'request');
  used = new Set(['address-5']);
  expect(await addresses.issue('ana', 'request')).toBe('address-2');
});

describe('after a restore', () => {
  it.each([
    ['the backup', 7, 'address-18'],
    ['this phone', 1, 'address-13'],
  ])('skips 10 addresses after the highest one of %s', async (_name, inBackup, next) => {
    await addresses.issue('ana', 'request');
    await addresses.issue('ana', 'request');
    await addresses.skipAfterRestore(inBackup);
    expect(await addresses.issue('ben', 'request')).toBe(next);
  });

  it('skips them also when none was given out before the backup', async () => {
    await addresses.skipAfterRestore(0);
    expect(await addresses.issue('ben', 'request')).toBe('address-11');
  });

  it('looks for the used ones on the chain when nobody has a record', async () => {
    used = new Set(['address-30']);
    await addresses.skipAfterRestore(0);
    expect(await addresses.issue('ben', 'request')).toBe('address-41');
  });

  it('leaves the search to the next address when nobody has a record, and repeats it after a failure', async () => {
    used = new Set(['address-30']);
    const hasTransactions = jest.spyOn(source, 'hasTransactions');
    await addresses.skipAfterRestore(0);
    expect(hasTransactions).not.toHaveBeenCalled();

    hasTransactions.mockRejectedValueOnce(new Error('offline'));
    await expect(addresses.issue('ben', 'request')).rejects.toThrow('offline');
    expect(await addresses.issue('ben', 'request')).toBe('address-41');
    expect(await addresses.issue('ben', 'request')).toBe('address-42');
  });

  it('still owes that search after another backup and restore', async () => {
    used = new Set(['address-30']);
    await addresses.skipAfterRestore(0);
    const inBackup = await addresses.highest();
    expect(inBackup).toBe(0);
    deleteDatabase();
    await addresses.skipAfterRestore(inBackup);
    expect(await addresses.issue('ben', 'request')).toBe('address-41');
  });
});

it('tells the highest index that was given out', async () => {
  expect(await addresses.highest()).toBe(0);
  await addresses.issue('ana', 'request');
  expect(await addresses.highest()).toBe(1);
});
