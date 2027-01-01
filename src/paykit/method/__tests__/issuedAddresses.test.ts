import { clearHighestIssuedAddress, getHighestIssuedAddress } from '../../../settings/appSettings';
import { openNodeDatabase, type NodeDatabase } from '../../store/__tests__/nodeDatabase';
import { IssuedAddresses, type AddressSource } from '../issuedAddresses';

let database: NodeDatabase;
/** The addresses that the chain knows. */
let used: Set<string>;
let source: AddressSource;
let addresses: IssuedAddresses;

/** Starts with an empty database, as after a sign-out. */
function deleteDatabase() {
  database = openNodeDatabase(':memory:');
  addresses = new IssuedAddresses(database, source);
}

beforeEach(() => {
  clearHighestIssuedAddress();
  used = new Set();
  source = {
    addressAt: async (accountIndex) => `address-${accountIndex}`,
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

it('goes on after the highest record when the setting is lost', async () => {
  await addresses.issue('ana', 'request');
  clearHighestIssuedAddress();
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
  expect(getHighestIssuedAddress()).toBe(0);
  source.hasTransactions = hasTransactions;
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
