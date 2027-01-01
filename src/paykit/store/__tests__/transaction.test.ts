import { StorageError } from '@synonymdev/react-native-paykit';

import { inTransaction, outsideTransaction } from '../transaction';
import { openNodeDatabase } from './nodeDatabase';

function setUp() {
  const database = openNodeDatabase(':memory:');
  database.exec('CREATE TABLE numbers (number INTEGER)');
  const add = (number: number) => database.run('INSERT INTO numbers VALUES (?)', [number]);
  const count = () => outsideTransaction(database, () => database.all('SELECT * FROM numbers').length);
  return { database, add, count };
}

it('keeps all writes', () => {
  const { database, add, count } = setUp();
  inTransaction(database, () => {
    add(1);
    add(2);
  });
  expect(count()).toBe(2);
  expect(() => database.exec('ROLLBACK')).toThrow('no transaction is active');
});

it('keeps no write when one fails', () => {
  const { database, add, count } = setUp();
  const failing = () =>
    inTransaction(database, () => {
      add(1);
      throw new Error('database or disk is full');
    });
  expect(failing).toThrow(StorageError.Full);
  expect(count()).toBe(0);
});

it('ends a transaction that it could not roll back before the next call', () => {
  const { database, add, count } = setUp();
  database.beforeStatement = (sql) => {
    if (sql === 'COMMIT' || sql === 'ROLLBACK') throw new Error('disk I/O error');
  };
  expect(() => inTransaction(database, () => add(1))).toThrow(StorageError.Unavailable);
  expect(count).toThrow(StorageError.Unavailable);
  database.beforeStatement = () => {};
  expect(count()).toBe(0);
});
