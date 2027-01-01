import { AttemptJournal } from '../../method/attemptJournal';
import { IssuedAddresses } from '../../method/issuedAddresses';
import { Payer } from '../../method/payer';
import { FakeRail, paymentFor } from '../../method/__tests__/fakeRail';
import { ContactRecords } from '../../service/contactRecords';
import { CreditRecords } from '../../service/creditRecords';
import { OrderRecords, type Order } from '../../service/orderRecords';
import { CREATE_TABLE as CREATE_PAYMENTS, PaymentRecords, type PaymentRecord } from '../../service/paymentRecords';
import { openNodeDatabase } from '../../store/__tests__/nodeDatabase';
import { isAppRows, readAppRows, writeAppRows } from '../appRows';

// react-native-mmkv keeps its values in memory under Jest, but still loads this native module.
jest.mock('react-native-nitro-modules', () => ({}));

const PROOF = { type: 'test' };
const ORDER = { payer: 'ana', asset: 'btc', amount: '1', note: '' };
const PAYMENT = { payee: 'ben', requestHash: null, asset: 'usdt', amount: '2.5' };
const CREDIT = { record: '01', payer: 'ana', reference: null, asset: 'btc', amount: '1' };

/** A phone's database with all of the app's tables. */
function newPhone() {
  const database = openNodeDatabase(':memory:');
  return {
    database,
    contacts: new ContactRecords(database),
    orders: new OrderRecords(database),
    credits: new CreditRecords(database),
    payments: new PaymentRecords(database),
    journal: new AttemptJournal(database),
    addresses: new IssuedAddresses(database, {
      addressAt: async (accountIndex) => `address-${accountIndex}`,
      hasTransactions: async () => false,
      scriptOf: (address) => `script of ${address}`,
    }),
  };
}

type Phone = ReturnType<typeof newPhone>;
type AttemptState = 'started' | 'signed' | 'paid' | 'failed';

/** `phone` names the transaction, so that a test sees whose row won. */
function addAttempt({ journal }: Phone, state: AttemptState, phone: string) {
  journal.start(paymentFor('1'));
  if (state === 'started') return;
  journal.saveSigned('1', { id: phone, raw: `raw of ${phone}` });
  if (state === 'paid') journal.markPaid('1', { ...PROOF, phone }, 1_000);
  if (state === 'failed') journal.markFailed('1');
}

function addOrder({ orders }: Phone, reference: string, state: Order['state']) {
  orders.save({ ...ORDER, reference });
  if (state === 'sent') orders.markSent(reference);
  if (state === 'not-sent') orders.markNotSent(reference);
}

const restore = (from: Phone, to: Phone) => writeAppRows(to.database, readAppRows(from.database));

async function newPhoneWithRows(): Promise<Phone> {
  const phone = newPhone();
  phone.contacts.add('ana', 'Ana');
  phone.contacts.markLinked('ana');
  phone.contacts.add('ben', 'Ben');
  addOrder(phone, 'order-2', 'sent');
  addOrder(phone, 'order-1', 'saved');
  phone.credits.add({ ...CREDIT, record: '02' });
  phone.credits.add({ ...CREDIT, record: '01', reference: 'order-2' });
  phone.payments.save({ ...PAYMENT, attemptId: '1', state: 'paid' });
  addAttempt(phone, 'paid', 'first');
  await phone.addresses.issue('ana', 'list');
  return phone;
}

it('brings every table back into an empty database, in the same order', async () => {
  const first = await newPhoneWithRows();
  // A new database has no tables yet.
  const database = openNodeDatabase(':memory:');
  const rows = readAppRows(first.database);
  expect(isAppRows(rows)).toBe(true);
  writeAppRows(database, rows);

  expect(readAppRows(database)).toEqual(rows);
  expect(new ContactRecords(database).all()).toEqual(first.contacts.all());
  expect(new OrderRecords(database).all()).toEqual(first.orders.all());
  expect(new CreditRecords(database).all()).toEqual(first.credits.all());
  expect(new PaymentRecords(database).all()).toEqual(first.payments.all());
  expect(new AttemptJournal(database).find('1')).toEqual(first.journal.find('1'));
  expect(rows.issued_addresses).toMatchObject([{ account_index: 1, payer: 'ana', purpose: 'list' }]);
});

it('changes nothing when it is repeated', async () => {
  const first = await newPhoneWithRows();
  const second = newPhone();
  restore(first, second);
  const rows = readAppRows(second.database);
  restore(first, second);
  expect(readAppRows(second.database)).toEqual(rows);
});

it('writes all tables or none', async () => {
  const first = await newPhoneWithRows();
  const second = newPhone();
  second.contacts.add('cleo', 'Cleo');
  second.database.beforeStatement = (sql) => {
    if (sql.startsWith('INSERT INTO issued_addresses')) throw new Error('database or disk is full');
  };
  expect(() => restore(first, second)).toThrow();
  expect(second.contacts.all()).toMatchObject([{ pubky: 'cleo' }]);
  expect(second.orders.all()).toEqual([]);

  second.database.beforeStatement = () => {};
  restore(first, second);
  expect(second.orders.all()).toHaveLength(2);
});

it('leaves out an attempt that had only started, because the other phone may have paid it later', () => {
  const first = newPhone();
  addAttempt(first, 'started', 'first');
  const second = newPhone();
  restore(first, second);
  // "failed" would let Paykit pay again. Without a row, a restored phone answers "pending".
  expect(second.journal.find('1')).toBeUndefined();
});

it.each<[AttemptState, AttemptState, 'local' | 'backup']>([
  ['started', 'started', 'local'],
  ['started', 'signed', 'backup'],
  ['started', 'failed', 'backup'],
  ['started', 'paid', 'backup'],
  ['signed', 'started', 'local'],
  ['signed', 'signed', 'local'],
  ['signed', 'failed', 'backup'],
  ['signed', 'paid', 'backup'],
  ['failed', 'started', 'local'],
  ['failed', 'signed', 'local'],
  ['failed', 'failed', 'local'],
  ['failed', 'paid', 'backup'],
  ['paid', 'started', 'local'],
  ['paid', 'signed', 'local'],
  ['paid', 'failed', 'local'],
  ['paid', 'paid', 'local'],
])('keeps the more final attempt: %s here, %s in the backup', (local, inBackup, winner) => {
  const phones = { local: newPhone(), backup: newPhone() };
  addAttempt(phones.local, local, 'local');
  addAttempt(phones.backup, inBackup, 'backup');
  const expected = readAppRows(phones[winner].database).payment_attempts[0]!;
  restore(phones.backup, phones.local);
  const [attempt] = readAppRows(phones.local.database).payment_attempts;
  expect({ ...attempt, created_at: 0 }).toEqual({ ...expected, created_at: 0 });
});

it.each<[PaymentRecord['state'], PaymentRecord['state'], PaymentRecord['state']]>([
  ['paid', 'failed', 'paid'],
  ['on-its-way', 'paid', 'paid'],
  ['failed', 'unsure', 'unsure'],
])('a payment that is %s here and %s in the backup becomes %s', (local, inBackup, expected) => {
  const [first, second] = [newPhone(), newPhone()];
  first.payments.save({ ...PAYMENT, attemptId: '1', state: inBackup });
  second.payments.save({ ...PAYMENT, attemptId: '1', state: local });
  restore(first, second);
  expect(second.payments.all()).toMatchObject([{ state: expected }]);
});

/** What the phone knows of the payment '1'. */
function addPayment({ payments }: Phone, state: PaymentRecord['state'] | 'called-not-paid') {
  payments.save({ ...PAYMENT, attemptId: '1', state: state === 'called-not-paid' ? 'unsure' : state });
  if (state === 'called-not-paid') payments.saveAnswer('1', 'not-paid');
}

it.each([
  ['called-not-paid', 'unsure', 'failed', 'not-paid'],
  ['unsure', 'called-not-paid', 'failed', 'not-paid'],
  ['called-not-paid', 'paid', 'paid', 'paid'],
  ['paid', 'called-not-paid', 'paid', 'paid'],
] as const)('keeps the answer "not paid" unless it was paid: %s here, %s in the backup', (local, inBackup, state, settledAs) => {
  const [first, second] = [newPhone(), newPhone()];
  addPayment(first, inBackup);
  addPayment(second, local);
  expect(isAppRows(readAppRows(first.database))).toBe(true);
  restore(first, second);
  expect(second.payments.all()).toMatchObject([{ state }]);
  expect(second.payments.settledAs('1')).toBe(settledAs);
});

it('writes into a table of payments that an earlier version made', () => {
  const first = newPhone();
  addPayment(first, 'called-not-paid');
  const database = openNodeDatabase(':memory:');
  database.exec(CREATE_PAYMENTS);
  writeAppRows(database, readAppRows(first.database));
  expect(new PaymentRecords(database).settledAs('1')).toBe('not-paid');
});

it.each<[Order['state'], Order['state'], Order['state']]>([
  ['saved', 'saved', 'saved'],
  ['saved', 'not-sent', 'not-sent'],
  ['saved', 'sent', 'sent'],
  ['not-sent', 'saved', 'not-sent'],
  ['not-sent', 'sent', 'sent'],
  ['sent', 'saved', 'sent'],
  ['sent', 'not-sent', 'sent'],
])('an order that is %s here and %s in the backup becomes %s', (local, inBackup, expected) => {
  const [first, second] = [newPhone(), newPhone()];
  addOrder(first, 'order-1', inBackup);
  addOrder(second, 'order-1', local);
  restore(first, second);
  expect(second.orders.all()).toMatchObject([{ state: expected }]);
});

it('keeps the credits and addresses of both, and the local row of each', async () => {
  const [first, second] = [newPhone(), newPhone()];
  first.credits.add({ ...CREDIT, record: '01', amount: '5' });
  first.credits.add({ ...CREDIT, record: '02' });
  second.credits.add(CREDIT);
  second.credits.add({ ...CREDIT, record: '03' });
  const giveOut = ({ database }: Phone, accountIndex: number, payer: string) =>
    database.run(`INSERT INTO issued_addresses VALUES (?, ?, 'address', ?, 'list', 1)`, [accountIndex, `script-${accountIndex}`, payer]);
  giveOut(first, 1, 'ana');
  giveOut(first, 2, 'ben');
  giveOut(second, 1, 'cleo');
  giveOut(second, 3, 'dan');

  restore(first, second);
  const { credits, issued_addresses: issued } = readAppRows(second.database);
  expect(credits.map(({ record, amount }) => [record, amount])).toEqual([['01', '1'], ['03', '1'], ['02', '1']]);
  expect(issued.map(({ account_index, payer }) => [account_index, payer])).toEqual([[1, 'cleo'], [2, 'ben'], [3, 'dan']]);
});

it('takes the contacts of the backup, and keeps the others, all without a list message', () => {
  const [first, second] = [newPhone(), newPhone()];
  first.contacts.add('ana', 'Anna');
  first.contacts.markLinked('ana');
  first.contacts.saveListMessage('ana', 'message-1');
  second.contacts.add('ana', 'Ana');
  second.contacts.saveListMessage('ana', 'message-2');
  second.contacts.add('ben', 'Ben');
  second.contacts.markLinked('ben');
  second.contacts.saveListMessage('ben', 'message-3');
  restore(first, second);
  expect(second.contacts.all()).toEqual([
    { pubky: 'ana', name: 'Anna', linked: true, listMessageId: null },
    // The restored app has to reach this one again.
    { pubky: 'ben', name: 'Ben', linked: false, listMessageId: null },
  ]);
});

it('lets the chain say how a payment of the backup ended', async () => {
  const first = newPhone();
  addAttempt(first, 'signed', 'first');
  const second = newPhone();
  restore(first, second);
  const rail = new FakeRail();
  rail.network = async () => ({ state: 'paid', proof: PROOF, paidAtMs: 1_000 });
  const payer = new Payer(second.journal, [rail], () => true);
  expect(await payer.lookUp('1')).toMatchObject({ tag: 'Paid', inner: { paidAtMs: 1_000n } });
});
