import { StorageError } from '@synonymdev/react-native-paykit';

import { makeTemporaryFolder, openNodeDatabase } from '../../store/__tests__/nodeDatabase';
import { leaveTransactionOpen } from '../../store/__tests__/openTransaction';
import { AttemptJournal } from '../attemptJournal';
import { paymentFor } from './fakeRail';

const SIGNED = { id: 'tx', raw: 'raw' };
const PROOF = { type: 'test', txid: 'tx' };

const newJournal = () => new AttemptJournal(openNodeDatabase(':memory:'));

it('keeps every field, also after the database was closed', () => {
  const folder = makeTemporaryFolder();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_790_000_000_000);
  try {
    const path = `${folder.path}/test.db`;
    const first = openNodeDatabase(path);
    const journal = new AttemptJournal(first);
    journal.start(paymentFor('1'));
    journal.start(paymentFor('2'));
    journal.saveSigned('2', SIGNED);
    journal.start(paymentFor('3'));
    journal.saveSigned('3', SIGNED);
    journal.markPaid('3', PROOF, 1_800_000_000_000);
    first.close();

    const second = openNodeDatabase(path);
    const reopened = new AttemptJournal(second);
    expect(reopened.find('1')).toEqual({ payment: paymentFor('1'), startedAtMs: 1_790_000_000_000, state: 'started' });
    expect(reopened.find('2')).toEqual({ payment: paymentFor('2'), startedAtMs: 1_790_000_000_000, state: 'signed', signed: SIGNED });
    expect(reopened.find('3')).toEqual({ payment: paymentFor('3'), startedAtMs: 1_790_000_000_000, state: 'paid', proof: PROOF, paidAtMs: 1_800_000_000_000 });
    expect(reopened.find('4')).toBeUndefined();
    second.close();
  } finally {
    clock.mockRestore();
    folder.remove();
  }
});

it('never goes back', () => {
  const journal = newJournal();
  journal.start(paymentFor('paid'));
  // Nothing was sent yet, so it cannot be paid.
  journal.markPaid('paid', PROOF, undefined);
  expect(journal.find('paid')?.state).toBe('started');
  journal.saveSigned('paid', SIGNED);
  expect(() => journal.saveSigned('paid', { id: 'other', raw: 'other' })).toThrow();
  expect(journal.find('paid')).toMatchObject({ signed: SIGNED });
  journal.markPaid('paid', PROOF, undefined);
  journal.markFailed('paid');
  expect(journal.find('paid')).toMatchObject({ state: 'paid', proof: PROOF, paidAtMs: undefined });

  journal.start(paymentFor('failed'));
  journal.markFailed('failed');
  expect(() => journal.saveSigned('failed', SIGNED)).toThrow();
  journal.markPaid('failed', PROOF, undefined);
  expect(journal.find('failed')?.state).toBe('failed');
});

it('refuses an attempt that it knows', () => {
  const journal = newJournal();
  journal.start(paymentFor('1'));
  expect(() => journal.start(paymentFor('1'))).toThrow();
});

it('finds the payments that are not settled, by endpoint', () => {
  const journal = newJournal();
  journal.start(paymentFor('1'));
  expect(journal.signed('btc-test')).toEqual([]);
  journal.saveSigned('1', SIGNED);
  expect(journal.signed('btc-test').map((attempt) => attempt.payment.attemptId)).toEqual(['1']);
  expect(journal.signed('usdt-test')).toEqual([]);
  journal.markFailed('1');
});

it('finds the last transactions that were paid or may be sent again, by endpoint', () => {
  const clock = jest.spyOn(Date, 'now');
  const journal = newJournal();
  const sign = (attemptId: string, startedAtMs: number, endpoint?: string) => {
    clock.mockReturnValue(startedAtMs);
    journal.start(paymentFor(attemptId, endpoint));
    journal.saveSigned(attemptId, { id: `tx-${attemptId}`, raw: `raw-${attemptId}` });
  };
  sign('old-paid', 1_000);
  journal.markPaid('old-paid', PROOF, undefined);
  sign('old-open', 1_000);
  sign('open', 1_001);
  sign('failed', 1_001);
  journal.markFailed('failed');
  sign('other-rail', 1_001, 'usdt-test');
  journal.start(paymentFor('not-signed'));
  expect(journal.lastSent('btc-test', 1_000)).toEqual([
    { id: 'tx-open', raw: 'raw-open' },
    { id: 'tx-old-paid', raw: 'raw-old-paid' },
  ]);

  for (let i = 1; i <= 30; i++) sign(`${i}`, 2_000);
  const last = journal.lastSent('btc-test', 1_000);
  expect(last).toHaveLength(20);
  expect(last[0]?.id).toBe('tx-30');
  clock.mockRestore();
});

it('knows an address until the payment to it has failed', () => {
  const journal = newJournal();
  const { endpoint, address } = paymentFor('1');
  expect(journal.hasPaidTo(endpoint, address)).toBe(false);
  journal.start(paymentFor('1'));
  expect(journal.hasPaidTo(endpoint, address)).toBe(true);
  expect(journal.hasPaidTo('usdt-test', address)).toBe(false);
  journal.markFailed('1');
  expect(journal.hasPaidTo(endpoint, address)).toBe(false);
});

it('gives an address free when the user called the payment to it not paid, until it is paid', () => {
  const journal = new AttemptJournal(openNodeDatabase(':memory:'), () => 'not-paid');
  const { endpoint, address } = paymentFor('1');
  journal.start(paymentFor('1'));
  journal.saveSigned('1', { id: 'tx', raw: 'raw' });
  expect(journal.hasPaidTo(endpoint, address)).toBe(false);
  expect(journal.stateOf('1')).toBe('signed');
  journal.markPaid('1', {}, undefined);
  expect(journal.hasPaidTo(endpoint, address)).toBe(true);
});

it('keeps an address taken when the user called the payment to it paid', () => {
  const journal = new AttemptJournal(openNodeDatabase(':memory:'), () => 'paid');
  const { endpoint, address } = paymentFor('1');
  journal.start(paymentFor('1'));
  journal.saveSigned('1', SIGNED);
  expect(journal.hasPaidTo(endpoint, address)).toBe(true);
});

it('tells the state of an attempt, and nothing more', () => {
  const journal = newJournal();
  expect(journal.stateOf('1')).toBeUndefined();
  journal.start(paymentFor('1'));
  expect(journal.stateOf('1')).toBe('started');
  journal.saveSigned('1', SIGNED);
  expect(journal.stateOf('1')).toBe('signed');
  journal.markPaid('1', PROOF, undefined);
  expect(journal.stateOf('1')).toBe('paid');
});

it('signals each change once it is saved, also when a listener throws', () => {
  const journal = newJournal();
  const seen: (string | undefined)[] = [];
  journal.onChange(() => {
    throw new Error('broken listener');
  });
  const stop = journal.onChange(() => seen.push(journal.stateOf('1')));
  journal.start(paymentFor('1'));
  journal.saveSigned('1', SIGNED);
  journal.markPaid('1', PROOF, undefined);
  expect(seen).toEqual(['started', 'signed', 'paid']);

  stop();
  journal.start(paymentFor('2'));
  journal.markFailed('2');
  expect(seen).toHaveLength(3);
});

it('signals nothing when the write failed', () => {
  const database = openNodeDatabase(':memory:');
  const journal = new AttemptJournal(database);
  const listener = jest.fn();
  journal.onChange(listener);
  database.beforeStatement = () => {
    throw new Error('database or disk is full');
  };
  expect(() => journal.start(paymentFor('1'))).toThrow();
  expect(listener).not.toHaveBeenCalled();
});

it('reports a failed write as a storage error', () => {
  const database = openNodeDatabase(':memory:');
  const journal = new AttemptJournal(database);
  database.beforeStatement = () => {
    throw new Error('database or disk is full');
  };
  expect(() => journal.start(paymentFor('1'))).toThrow(StorageError.Full);
});

it('writes and reads nothing inside a transaction that Paykit’s store could not end', () => {
  const database = openNodeDatabase(':memory:');
  const journal = new AttemptJournal(database);
  journal.start(paymentFor('1'));
  const { rollbackWorks } = leaveTransactionOpen(database);
  expect(() => journal.saveSigned('1', SIGNED)).toThrow(StorageError.Unavailable);
  expect(() => journal.find('1')).toThrow(StorageError.Unavailable);

  rollbackWorks();
  journal.saveSigned('1', SIGNED);
  // Nothing is left that could undo the write.
  expect(() => database.exec('ROLLBACK')).toThrow('no transaction is active');
  expect(journal.find('1')?.state).toBe('signed');
});
