// The tables of contacts, orders, credits and payments.
import { StorageError } from '@synonymdev/react-native-paykit';

import { makeTemporaryFolder, openNodeDatabase } from '../../store/__tests__/nodeDatabase';
import { leaveTransactionOpen } from '../../store/__tests__/openTransaction';
import type { SqlDatabase } from '../../store';
import { ContactRecords } from '../contactRecords';
import { CreditRecords } from '../creditRecords';
import { OrderRecords } from '../orderRecords';
import { CREATE_TABLE as CREATE_PAYMENTS, PaymentRecords } from '../paymentRecords';

const NOW = 1_790_000_000_000;

const ORDER = {
  reference: 'order-1',
  payer: 'ana',
  asset: 'btc',
  amount: '0.0001',
  note: 'Lunch',
};
const CREDIT = { record: '01', payer: 'ana', reference: 'order-1', asset: 'btc', amount: '0.0001' };
const PAYMENT = { attemptId: '01', payee: 'ben', requestHash: '02', asset: 'usdt', amount: '2.5', state: 'on-its-way' } as const;

const openRecords = (database: SqlDatabase) => ({
  contacts: new ContactRecords(database),
  orders: new OrderRecords(database),
  credits: new CreditRecords(database),
  payments: new PaymentRecords(database),
});

let clock: jest.SpyInstance;
beforeEach(() => {
  clock = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => clock.mockRestore());

it('keeps every field after the database was closed', () => {
  const folder = makeTemporaryFolder();
  try {
    const path = `${folder.path}/test.db`;
    const first = openNodeDatabase(path);
    const { contacts, orders, credits, payments } = openRecords(first);
    contacts.add('ana', 'Ana');
    contacts.saveListMessage('ana', 'message-1');
    contacts.markLinked('ana');
    orders.save(ORDER);
    orders.markSent('order-1');
    credits.add(CREDIT);
    payments.save(PAYMENT);
    first.close();

    const second = openNodeDatabase(path);
    const reopened = openRecords(second);
    expect(reopened.contacts.all()).toEqual([
      { pubky: 'ana', name: 'Ana', listMessageId: 'message-1', linked: true },
    ]);
    expect(reopened.orders.all()).toEqual([
      { ...ORDER, state: 'sent', createdAtMs: NOW },
    ]);
    expect(reopened.credits.all()).toEqual([{ ...CREDIT, creditedAtMs: NOW }]);
    expect(reopened.payments.all()).toEqual([{ ...PAYMENT, createdAtMs: NOW }]);
    second.close();
  } finally {
    folder.remove();
  }
});

describe('contacts', () => {
  const newContacts = () => new ContactRecords(openNodeDatabase(':memory:'));

  it('start without a list, not linked, and are listed by name', () => {
    const contacts = newContacts();
    contacts.add('1', 'ben');
    contacts.add('2', 'Ana');
    contacts.add('3', 'Cleo');
    expect(contacts.all().map(({ name }) => name)).toEqual(['Ana', 'ben', 'Cleo']);
    expect(contacts.all()[0]).toMatchObject({ listMessageId: null, linked: false });
  });

  it('are added once', () => {
    const contacts = newContacts();
    contacts.add('ana', 'Ana');
    expect(() => contacts.add('ana', 'Other')).toThrow();
    expect(contacts.all()).toMatchObject([{ name: 'Ana' }]);
  });

  it('change and leave one at a time, and stay linked with a new list', () => {
    const contacts = newContacts();
    contacts.add('ana', 'Ana');
    contacts.add('ben', 'Ben');
    contacts.markLinked('ana');
    contacts.saveListMessage('ana', 'message-2');
    contacts.rename('ana', 'Anna');
    expect(contacts.all()).toMatchObject([
      { name: 'Anna', listMessageId: 'message-2', linked: true },
      { name: 'Ben', listMessageId: null, linked: false },
    ]);
    contacts.remove('ana');
    expect(contacts.all()).toMatchObject([{ pubky: 'ben' }]);
  });
});

describe('orders', () => {
  const newOrders = () => new OrderRecords(openNodeDatabase(':memory:'));

  it('are saved first, and use a reference once', () => {
    const orders = newOrders();
    orders.save(ORDER);
    expect(() => orders.save({ ...ORDER, amount: '5' })).toThrow();
    expect(orders.all()).toEqual([{ ...ORDER, state: 'saved', createdAtMs: NOW }]);
  });

  it('stay sent once they were sent', () => {
    const orders = newOrders();
    orders.save(ORDER);
    orders.save({ ...ORDER, reference: 'order-2' });
    orders.markSent('order-1');
    orders.markNotSent('order-1');
    orders.markNotSent('order-2');
    expect(orders.all()).toMatchObject([
      { reference: 'order-2', state: 'not-sent' },
      { reference: 'order-1', state: 'sent' },
    ]);
  });
});

describe('credits', () => {
  it('count a record once', () => {
    const credits = new CreditRecords(openNodeDatabase(':memory:'));
    credits.add(CREDIT);
    credits.add({ ...CREDIT, amount: '5' });
    credits.add({ ...CREDIT, record: '02', reference: null });
    expect(credits.all()).toMatchObject([
      { record: '02', reference: null },
      { record: '01', amount: '0.0001' },
    ]);
  });
});

describe('payments', () => {
  const newPayments = () => new PaymentRecords(openNodeDatabase(':memory:'));

  it('follow the state, and keep the time of the first save', () => {
    const payments = newPayments();
    payments.save({ ...PAYMENT, requestHash: null });
    clock.mockReturnValue(NOW + 1);
    for (const state of ['unsure', 'failed', 'paid'] as const) {
      payments.save({ ...PAYMENT, requestHash: null, state });
      expect(payments.all()).toEqual([{ ...PAYMENT, requestHash: null, state, createdAtMs: NOW }]);
    }
  });

  it.each(['on-its-way', 'unsure', 'failed'] as const)('stay paid when "%s" comes later', (state) => {
    const payments = newPayments();
    payments.save({ ...PAYMENT, state: 'paid' });
    payments.save({ ...PAYMENT, state });
    expect(payments.all()).toMatchObject([{ state: 'paid' }]);
  });

  it('stay failed once the user called them not paid, until they are paid', () => {
    const payments = newPayments();
    payments.save({ ...PAYMENT, state: 'unsure' });
    payments.saveAnswer('01', 'not-paid');
    for (const state of ['on-its-way', 'unsure'] as const) {
      payments.save({ ...PAYMENT, state });
      expect(payments.all()).toMatchObject([{ state: 'failed' }]);
      expect(payments.settledAs('01')).toBe('not-paid');
    }
    payments.save({ ...PAYMENT, state: 'paid' });
    payments.saveAnswer('01', 'not-paid');
    expect(payments.all()).toMatchObject([{ state: 'paid' }]);
    expect(payments.settledAs('01')).toBe('paid');
  });

  it.each([
    ['paid', 'paid'],
    ['not-paid', 'failed'],
  ] as const)('can take back the answer "%s", unless the payment has changed since', (answer, state) => {
    const payments = newPayments();
    payments.save({ ...PAYMENT, state: 'unsure' });
    const takeBack = payments.saveAnswer('01', answer);
    expect(payments.all()).toMatchObject([{ state }]);
    takeBack();
    expect(payments.all()).toMatchObject([{ state: 'unsure' }]);
    expect(payments.settledAs('01')).toBeUndefined();

    const takeBackLater = payments.saveAnswer('01', 'not-paid');
    payments.save({ ...PAYMENT, state: 'paid' });
    takeBackLater();
    expect(payments.settledAs('01')).toBe('paid');
  });

  it('can be called not paid in a table that an earlier version made', () => {
    const database = openNodeDatabase(':memory:');
    database.exec(CREATE_PAYMENTS);
    database.run(`INSERT INTO payments VALUES ('01', 'ben', '02', 'usdt', '2.5', 'unsure', 1)`);
    new PaymentRecords(database).saveAnswer('01', 'not-paid');
    // Opening it again changes nothing.
    const payments = new PaymentRecords(database);
    expect(payments.all()).toMatchObject([{ attemptId: '01', state: 'failed', createdAtMs: 1 }]);
    expect(payments.settledAs('01')).toBe('not-paid');
  });
});

it('writes and reads nothing inside a transaction that Paykit’s store could not end', () => {
  const database = openNodeDatabase(':memory:');
  const { contacts, orders, credits, payments } = openRecords(database);
  const { rollbackWorks } = leaveTransactionOpen(database);
  const writes = [
    () => contacts.add('ana', 'Ana'),
    () => orders.save(ORDER),
    () => credits.add(CREDIT),
    () => payments.save(PAYMENT),
  ];
  const tables = [contacts, orders, credits, payments];
  for (const write of writes) expect(write).toThrow(StorageError.Unavailable);
  for (const table of tables) expect(() => table.all()).toThrow(StorageError.Unavailable);

  rollbackWorks();
  for (const write of writes) write();
  expect(() => database.exec('ROLLBACK')).toThrow('no transaction is active');
  for (const table of tables) expect(table.all()).toHaveLength(1);
});
