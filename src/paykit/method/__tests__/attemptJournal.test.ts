import { StorageError } from '@synonymdev/react-native-paykit';

import { makeTemporaryFolder, openNodeDatabase } from '../../store/__tests__/nodeDatabase';
import { AttemptJournal } from '../attemptJournal';
import { paymentFor } from './fakeRail';

const SIGNED = { id: 'tx', raw: 'raw' };
const PROOF = { type: 'test', txid: 'tx' };

const newJournal = () => new AttemptJournal(openNodeDatabase(':memory:'));

it('keeps every field, also after the database was closed', () => {
  const folder = makeTemporaryFolder();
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
    expect(reopened.find('1')).toEqual({ payment: paymentFor('1'), state: 'started' });
    expect(reopened.find('2')).toEqual({ payment: paymentFor('2'), state: 'signed', signed: SIGNED });
    expect(reopened.find('3')).toEqual({ payment: paymentFor('3'), state: 'paid', proof: PROOF, paidAtMs: 1_800_000_000_000 });
    expect(reopened.find('4')).toBeUndefined();
    second.close();
  } finally {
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
  expect(journal.hasOpen()).toBe(false);
  journal.start(paymentFor('1'));
  expect(journal.hasOpen()).toBe(true);
  expect(journal.signed('btc-test')).toEqual([]);
  journal.saveSigned('1', SIGNED);
  expect(journal.signed('btc-test').map((attempt) => attempt.payment.attemptId)).toEqual(['1']);
  expect(journal.signed('usdt-test')).toEqual([]);
  journal.markFailed('1');
  expect(journal.hasOpen()).toBe(false);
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

it('reports a failed write as a storage error', () => {
  const database = openNodeDatabase(':memory:');
  const journal = new AttemptJournal(database);
  database.beforeStatement = () => {
    throw new Error('database or disk is full');
  };
  expect(() => journal.start(paymentFor('1'))).toThrow(StorageError.Full);
});
