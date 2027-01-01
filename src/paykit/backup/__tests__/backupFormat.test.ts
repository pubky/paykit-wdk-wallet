import type { AppRows, Row } from '../appRows';
import { readBackup, writeBackup, type Backup } from '../backupFormat';
import { BackupUnusableError } from '../sealedFile';

// react-native-mmkv keeps its values in memory under Jest, but still loads this native module.
jest.mock('react-native-nitro-modules', () => ({}));
jest.mock('expo-crypto', () => ({}));

const ATTEMPT = {
  attempt_id: '01',
  endpoint: 'btc-test',
  payer: 'ana',
  payee: 'ben',
  address: 'address-1',
  amount: '1180591620717411303424',
  state: 'paid',
  tx_id: 'tx',
  raw_tx: 'raw',
  proof: '{"txid":"tx"}',
  paid_at: null,
  created_at: 1_790_000_000_000,
};
const ROWS: AppRows = {
  contacts: [{ pubky: 'ana', name: 'Ana', linked: 1 }],
  orders: [{ reference: 'order-1', payer: 'ana', asset: 'btc', amount: '1', note: '', state: 'sent', created_at: 1 }],
  credits: [{ record: '01', payer: 'ana', reference: null, asset: 'btc', amount: '1', credited_at: 1 }],
  payments: [{ attempt_id: '01', payee: 'ben', request_hash: null, asset: 'btc', amount: '1', state: 'paid', created_at: 1 }],
  payment_attempts: [ATTEMPT],
  issued_addresses: [{ account_index: 1, script: '00', address: 'address-1', payer: 'ana', purpose: 'list', issued_at: 1 }],
};
const BACKUP: Backup = {
  publicKey: 'ana',
  appId: '0a'.repeat(16),
  signerId: '0b'.repeat(16),
  takenAtMs: 1_790_000_000_000,
  paykitBackup: new Uint8Array(new TextEncoder().encode('{"paykit":"Zoë 🍜"}')).buffer,
  highestIssuedAddress: 7,
  rows: ROWS,
};

it('reads back what it wrote, also without a signer ID', () => {
  expect(readBackup(writeBackup(BACKUP), 'ana')).toEqual(BACKUP);
  const withoutSigner = { ...BACKUP, signerId: undefined };
  expect(readBackup(writeBackup(withoutSigner), 'ana')).toEqual(withoutSigner);
});

it('does not write a Paykit backup that is not text, because it would change', () => {
  expect(() => writeBackup({ ...BACKUP, paykitBackup: new Uint8Array([0xff]).buffer })).toThrow();
});

it('refuses the backup of another identity', () => {
  expect(() => readBackup(writeBackup(BACKUP), 'ben')).toThrow(BackupUnusableError);
});

it.each(['', 'no json', 'null', '[]', '"text"'])('refuses the text %j', (text) => {
  expect(() => readBackup(text, 'ana')).toThrow(BackupUnusableError);
});

it.each<[string, unknown]>([
  ['version', 2],
  ['publicKey', undefined],
  ['appId', undefined],
  ['appId', '0A'.repeat(16)],
  ['appId', '0a'.repeat(15)],
  ['signerId', null],
  ['takenAtMs', '1'],
  ['paykitBackup', undefined],
  ['highestIssuedAddress', -1],
  ['highestIssuedAddress', 1.5],
  ['rows', undefined],
  ['rows', { ...ROWS, orders: undefined }],
  ['rows', { ...ROWS, orders: [null] }],
])('refuses a wrong %s: %j', (field, value) => {
  const json = { ...JSON.parse(writeBackup(BACKUP)), [field]: value };
  expect(() => readBackup(JSON.stringify(json), 'ana')).toThrow(BackupUnusableError);
});

it.each<[keyof AppRows, Record<string, unknown>]>([
  ['contacts', { name: undefined }],
  ['contacts', { linked: 2 }],
  ['orders', { state: 'paid' }],
  ['credits', { reference: 1 }],
  ['payments', { created_at: '1' }],
  ['payment_attempts', { amount: '1.5' }],
  ['payment_attempts', { state: 'unknown' }],
  ['payment_attempts', { raw_tx: null }],
  ['payment_attempts', { state: 'signed', tx_id: null }],
  ['payment_attempts', { proof: null }],
  ['payment_attempts', { proof: 'no json' }],
  ['issued_addresses', { purpose: 'other' }],
])('refuses a row of %s with %j', (table, change) => {
  const rows = { ...ROWS, [table]: [{ ...ROWS[table][0], ...change } as Row] };
  expect(() => readBackup(writeBackup({ ...BACKUP, rows }), 'ana')).toThrow(BackupUnusableError);
});
