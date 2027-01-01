import { StorageError, StorageError_Tags, WalletScopes } from '@synonymdev/react-native-paykit';

import { makeTemporaryFolder, openNodeDatabase } from '../../store/__tests__/nodeDatabase';
import { leaveTransactionOpen } from '../../store/__tests__/openTransaction';
import { EnrolmentRecords, type EnrolmentRecord } from '../enrolmentRecord';

const PREPARED: EnrolmentRecord = {
  step: 'prepared',
  publicKey: 'ana',
  reference: '01',
  auth: {
    clientId: 'app',
    clientKey: '02',
    capabilities: '/app/:rw',
    authSecret: '03',
    scopes: WalletScopes.create({ pay: true, request: true, manageContacts: true }),
  },
};

it('keeps one record, also after the database was closed', () => {
  const folder = makeTemporaryFolder();
  try {
    const path = `${folder.path}/test.db`;
    const first = openNodeDatabase(path);
    const records = new EnrolmentRecords(first);
    expect(records.load('ana')).toBeUndefined();
    records.save({ step: 'started', publicKey: 'ana', reference: '01' });
    records.save(PREPARED);
    first.close();

    const second = openNodeDatabase(path);
    expect(new EnrolmentRecords(second).load('ana')).toEqual(PREPARED);
    expect(second.all('SELECT id FROM enrolment')).toHaveLength(1);
    second.close();
  } finally {
    folder.remove();
  }
});

it("never answers another identity's record", () => {
  const records = new EnrolmentRecords(openNodeDatabase(':memory:'));
  records.save(PREPARED);
  expect(records.load('ben')).toBeUndefined();
});

it('forgets the record when it is cleared', () => {
  const records = new EnrolmentRecords(openNodeDatabase(':memory:'));
  records.save(PREPARED);
  records.clear();
  expect(records.load('ana')).toBeUndefined();
});

it('reports a failed write as a storage error', () => {
  const database = openNodeDatabase(':memory:');
  const records = new EnrolmentRecords(database);
  database.beforeStatement = () => {
    throw new Error('database or disk is full');
  };
  let failure: unknown;
  try {
    records.save(PREPARED);
  } catch (error) {
    failure = error;
  }
  expect(StorageError.instanceOf(failure) && failure.tag).toBe(StorageError_Tags.Full);
});

it('saves nothing inside a transaction that Paykit’s store could not end', () => {
  const database = openNodeDatabase(':memory:');
  const records = new EnrolmentRecords(database);
  const { rollbackWorks } = leaveTransactionOpen(database);
  expect(() => records.save(PREPARED)).toThrow(StorageError.Unavailable);
  rollbackWorks();
  records.save(PREPARED);
  expect(() => database.exec('ROLLBACK')).toThrow('no transaction is active');
});
