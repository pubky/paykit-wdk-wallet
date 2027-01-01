// What Paykit gets to see, with Paykit's real records and errors, two rails
// without a network and a real SQLite database. The rails and the payer have
// tests of their own.
import {
  Amount,
  EndpointCandidate,
  EndpointSource,
  MethodError,
  MethodOutcome_Tags,
  MethodPayment,
  MethodProof,
  PaidFor,
  StorageError,
  type MethodOutcome,
} from '@synonymdev/react-native-paykit';

import { BTC_CHAIN } from '../../../config/btcChain';
import { EVM_CHAIN } from '../../../config/evmChain';
import { openNodeDatabase, type NodeDatabase } from '../../store/__tests__/nodeDatabase';
import { AttemptJournal } from '../attemptJournal';
import { createPaymentMethod, WdkPaymentMethod } from '../paymentMethod';
import { FakeRail, paymentFor } from './fakeRail';

// The real one is an object in native code.
jest.mock('@synonymdev/react-native-paykit', () => ({
  ...jest.requireActual('@synonymdev/react-native-paykit'),
  MethodTransfer: jest.fn((amount: unknown) => ({ amount })),
}));
jest.mock('@tetherto/wdk-react-native-core', () => ({ BaseAsset: class {} }));
jest.mock('../wdkAccounts', () => ({}));
// react-native-mmkv keeps its values in memory under Jest, but still loads this native module.
jest.mock('react-native-nitro-modules', () => ({}));

/** An identity's key bytes, and the same as a pubky. */
const ANA = { bytes: new ArrayBuffer(32), pubky: 'y'.repeat(52) };
const BEN = { bytes: new Uint8Array(32).fill(255).buffer, pubky: `${'9'.repeat(51)}o` };

const BTC = Amount.create({ asset: 'btc', value: '0.0001' });
const USDT = Amount.create({ asset: 'usdt', value: '2.5' });
const jsonBytes = (value: unknown) => new Uint8Array(new TextEncoder().encode(JSON.stringify(value))).buffer;

let database: NodeDatabase;
let btc: FakeRail;
let usdt: FakeRail;
let method: WdkPaymentMethod;

beforeEach(() => {
  database = openNodeDatabase(':memory:');
  btc = new FakeRail('btc-test');
  usdt = new FakeRail('usdt-test');
  method = new WdkPaymentMethod(new AttemptJournal(database), [btc, usdt], () => false);
});
afterEach(() => {
  database.close();
  jest.useRealTimers();
});

const payment = (fields: Partial<MethodPayment> = {}) =>
  MethodPayment.create({
    payer: ANA.bytes,
    payee: BEN.bytes,
    endpoint: 'btc-test',
    payload: 'address-1',
    amount: BTC,
    attemptId: '1',
    paymentReference: undefined,
    userStarted: true,
    ...fields,
  });

const proof = (fields: Partial<MethodProof> = {}) =>
  MethodProof.create({
    payer: ANA.bytes,
    payee: BEN.bytes,
    endpoint: 'usdt-test',
    payload: 'address-1',
    amount: USDT,
    paidFor: PaidFor.Request,
    attemptId: '1',
    proofJson: jsonBytes({ type: 'test' }),
    ...fields,
  });

/** The case of the MethodError that the call throws. */
async function errorOf(call: () => unknown): Promise<string> {
  try {
    await call();
  } catch (error) {
    return MethodError.instanceOf(error) ? error.tag : 'not a MethodError';
  }
  return 'no error';
}

function breakDatabase() {
  database.beforeStatement = () => {
    throw new Error('disk I/O error at address-1');
  };
}

it('declares what the host guide asks for, and the endpoints of this build', () => {
  const { method: real } = createPaymentMethod(database, () => false);
  expect({ ...real.declaration }).toEqual({
    idempotent: true,
    idempotencyRetentionMs: undefined,
    history: true,
    historyRetentionMs: undefined,
    historySurvivesRestore: true,
    longestCompletionMs: 86_400_000n,
    paymentTimeToleranceMs: 7_200_000n,
  });
  expect(real.endpoints.map((endpoint) => ({ ...endpoint }))).toEqual([
    { identifier: BTC_CHAIN.endpointId, fractionDigits: 8, statesPayer: false },
    { identifier: EVM_CHAIN.endpointId, fractionDigits: 6, statesPayer: true },
  ]);
});

it('shows how a payment of the method stands', async () => {
  const { method: real, journal } = createPaymentMethod(database, () => false);
  new AttemptJournal(database).start(paymentFor('1'));
  const changed = jest.fn();
  journal.onChange(changed);
  // The app ended before this payment was signed, so looking it up settles it.
  await real.payment('1');
  expect(changed).toHaveBeenCalledTimes(1);
  expect(journal.stateOf('1')).toBe('failed');
});

it('pays an address again once the user called the payment to it not paid', () => {
  const calledNotPaid = new Set<string>();
  const { method: real } = createPaymentMethod(database, () => false, (attemptId) => (calledNotPaid.has(attemptId) ? 'not-paid' : undefined));
  const address = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
  const endpoint = BTC_CHAIN.endpointId;
  new AttemptJournal(database).start({ ...paymentFor('1', endpoint), address });
  const candidate = EndpointCandidate.create({
    id: 1,
    identifier: endpoint,
    payload: address,
    source: EndpointSource.Request,
    paidFor: PaidFor.Request,
  });
  expect(real.selectEndpoints([candidate], BTC).payable).toEqual([]);
  calledNotPaid.add('1');
  expect(real.selectEndpoints([candidate], BTC).payable).toEqual([1]);
});

describe('selectEndpoints', () => {
  const candidate = (id: number, identifier: string, fields: Partial<EndpointCandidate> = {}) =>
    EndpointCandidate.create({
      id,
      identifier,
      payload: `address-${id}`,
      source: EndpointSource.Request,
      paidFor: PaidFor.Request,
      ...fields,
    });

  it('puts the asked asset first, and otherwise keeps the order of Paykit', () => {
    const candidates = [candidate(1, 'btc-test'), candidate(2, 'usdt-test'), candidate(3, 'btc-test'), candidate(4, 'usdt-test')];
    const payable = (amount?: Amount) => method.selectEndpoints(candidates, amount).payable;
    expect(payable(USDT)).toEqual([2, 4, 1, 3]);
    expect(payable(BTC)).toEqual([1, 3, 2, 4]);
    expect(payable(Amount.create({ asset: 'usd', value: '5' }))).toEqual([1, 2, 3, 4]);
    expect(payable()).toEqual([1, 2, 3, 4]);
  });

  it('leaves out what it cannot pay, and never answers "undecided"', () => {
    const candidates = [candidate(1, 'btc-lightning-bolt11'), candidate(2, 'btc-test', { payload: 'bitcoin:address-2' })];
    const selected = method.selectEndpoints(candidates, BTC);
    expect({ ...selected }).toEqual({ payable: [], undecided: [] });
  });

  it.each([
    ['leaves out a public Bitcoin address for a request', PaidFor.Request, []],
    ['leaves out a public Bitcoin address for a billing period', PaidFor.BillingPeriod, []],
    ['pays a public Bitcoin address without a request', PaidFor.Unrequested, [1]],
  ])('%s', (_name, paidFor, payable) => {
    const fields = { source: EndpointSource.Public, paidFor };
    expect(method.selectEndpoints([candidate(1, 'btc-test', fields)], BTC).payable).toEqual(payable);
    // The proof of a USD₮ payment shows who paid.
    expect(method.selectEndpoints([candidate(1, 'usdt-test', fields)], USDT).payable).toEqual([1]);
  });

  it('leaves out a Bitcoin address that was paid, but not after a payment that failed', async () => {
    btc.network = usdt.network = async () => ({ state: 'paid', proof: {} });
    await method.pay(payment({ attemptId: '1', payload: 'address-1' }));
    await method.pay(payment({ attemptId: '2', payload: 'address-2', endpoint: 'usdt-test', amount: USDT }));
    btc.network = async () => ({ state: 'failed' });
    await method.pay(payment({ attemptId: '3', payload: 'address-3' }));
    const candidates = [candidate(1, 'btc-test'), candidate(2, 'usdt-test'), candidate(3, 'btc-test')];
    expect(method.selectEndpoints(candidates, undefined).payable).toEqual([2, 3]);
  });

  it('throws Unknown when the journal cannot be read', async () => {
    breakDatabase();
    expect(await errorOf(() => method.selectEndpoints([candidate(1, 'btc-test')], BTC))).toBe('Unknown');
  });
});

describe('transfer', () => {
  it('moves exactly the given amount', () => {
    const smallest = { asset: 'btc', value: '0.00000295' };
    expect(method.transfer('usdt-test', 'address-1', USDT)).toMatchObject({ amount: USDT });
    expect(method.transfer('btc-test', 'address-1', smallest)).toMatchObject({ amount: smallest });
  });

  it.each([
    ['another asset', 'btc-test', 'address-1', { asset: 'usdt', value: '1' }],
    ['another spelling of the asset', 'btc-test', 'address-1', { asset: 'BTC', value: '1' }],
    ['zero', 'btc-test', 'address-1', { asset: 'btc', value: '0' }],
    ['Bitcoin that WDK cannot send', 'btc-test', 'address-1', { asset: 'btc', value: '0.00000294' }],
    ['too many digits', 'usdt-test', 'address-1', { asset: 'usdt', value: '0.0000001' }],
    ['an address it cannot read', 'btc-test', 'junk', { asset: 'btc', value: '1' }],
  ])('refuses %s', async (_name, endpoint, payload, amount) => {
    expect(await errorOf(() => method.transfer(endpoint, payload, amount))).toBe('NotSubmitted');
    expect(await errorOf(() => method.pay(payment({ endpoint, payload, amount })))).toBe('NotSubmitted');
    expect(btc.calls).toEqual([]);
    expect(await method.payment('1')).toBeUndefined();
  });

  it('cannot say for an endpoint of another build', async () => {
    expect(await errorOf(() => method.transfer('other', 'address-1', BTC))).toBe('Unknown');
  });
});

describe('pay and payment', () => {
  const tagOf = (outcome: MethodOutcome | undefined) => outcome?.tag;

  it('pays the amount in base units, for the two pubkys, and gives the proof', async () => {
    const signing = jest.spyOn(btc, 'sign');
    btc.network = async () => ({ state: 'paid', proof: { txid: 'tx-1' }, paidAtMs: 1_800_000_000_000 });
    const outcome = await method.pay(payment());
    expect(signing).toHaveBeenCalledWith(
      {
        attemptId: '1',
        endpoint: 'btc-test',
        payer: ANA.pubky,
        payee: BEN.pubky,
        address: 'address-1',
        amount: 10_000n,
      },
      [],
    );
    if (outcome.tag !== MethodOutcome_Tags.Paid) throw new Error('not paid');
    expect(outcome.inner.proofJson).toEqual(jsonBytes({ txid: 'tx-1' }));
    expect(outcome.inner.paidAtMs).toBe(1_800_000_000_000n);
    expect(tagOf(await method.payment('1'))).toBe('Paid');
  });

  it('answers Failed for a payment that the network ruled out, and undefined for an unknown one', async () => {
    btc.network = async () => ({ state: 'failed' });
    expect(tagOf(await method.pay(payment()))).toBe('Failed');
    expect(tagOf(await method.payment('1'))).toBe('Failed');
    expect(await method.payment('2')).toBeUndefined();
  });

  it('looks up a known attempt even when it can no longer read it', async () => {
    jest.useFakeTimers();
    const paying = method.pay(payment());
    await jest.advanceTimersByTimeAsync(20_000);
    await paying;
    // The same database in a build for another network.
    const other = new WdkPaymentMethod(new AttemptJournal(database), [usdt], () => false);
    expect(tagOf(await other.pay(payment()))).toBe('Pending');
  });

  it('pays a Bitcoin address once, also when two payments chose it at the same time', async () => {
    btc.network = async () => ({ state: 'paid', proof: {} });
    const first = method.pay(payment({ attemptId: '1' }));
    const second = errorOf(() => method.pay(payment({ attemptId: '2' })));
    expect(tagOf(await first)).toBe('Paid');
    expect(await second).toBe('NotSubmitted');
    expect(btc.calls).not.toContain('sign 2');
  });

  it('never calls an attempt unsent while another call is making it', async () => {
    btc.network = async () => ({ state: 'paid', proof: {} });
    const outcomes = await Promise.all([method.pay(payment()), method.pay(payment())]);
    expect(outcomes.map(tagOf)).toEqual(['Paid', 'Pending']);
    expect(btc.countOf('sign 1')).toBe(1);
  });

  it('refuses for certain an endpoint without a rail', async () => {
    expect(await errorOf(() => method.pay(payment({ endpoint: 'other' })))).toBe('NotSubmitted');
  });

  it('throws Unknown when the journal cannot be read', async () => {
    breakDatabase();
    expect(await errorOf(() => method.pay(payment()))).toBe('Unknown');
    expect(await errorOf(() => method.payment('1'))).toBe('Unknown');
  });

  it('supplies no history of its own', async () => {
    expect(await method.allowanceHistory()).toBeUndefined();
  });
});

describe('proofs', () => {
  it('hands the rail what Paykit says, and the parsed proof', async () => {
    usdt.verify.mockResolvedValue(1_800_000_000_000);
    expect(await method.verify(proof())).toBe(1_800_000_000_000n);
    expect(usdt.verify).toHaveBeenCalledWith({
      payer: ANA.pubky,
      payee: BEN.pubky,
      payload: 'address-1',
      asset: 'usdt',
      amount: '2.5',
      requested: true,
      proof: { type: 'test' },
    });
    await method.verify(proof({ paidFor: PaidFor.Unrequested, payload: undefined }));
    expect(usdt.verify).toHaveBeenLastCalledWith(expect.objectContaining({ requested: false, payload: undefined }));
  });

  it('passes a refusal on, also for a proof that is no JSON', async () => {
    expect(await method.verify(proof({ proofJson: new Uint8Array([123, 255]).buffer }))).toBeUndefined();
    expect(usdt.verify).toHaveBeenCalledWith(expect.objectContaining({ proof: undefined }));
  });

  it('asks whether the sender paid', async () => {
    usdt.paidBy.mockResolvedValue(true);
    expect(await method.paidBy(proof(), BEN.bytes)).toBe(true);
    expect(usdt.paidBy).toHaveBeenCalledWith(expect.objectContaining({ payer: BEN.pubky }));
  });

  it('gives the bytes of the settlement ID, and nothing around them', () => {
    usdt.settlementId.mockReturnValue(new Uint8Array([9, 1, 2, 9]).subarray(1, 3));
    const id = method.settlementId('usdt-test', jsonBytes({ type: 'test' }));
    expect(new Uint8Array(id!)).toEqual(new Uint8Array([1, 2]));
    expect(usdt.settlementId).toHaveBeenCalledWith({ type: 'test' });
    usdt.settlementId.mockReturnValue(undefined);
    expect(method.settlementId('usdt-test', jsonBytes({}))).toBeUndefined();
  });

  // Undefined and false are final answers, so a failure must never look like one.
  it.each([
    ['a network error', new Error('could not reach address-1')],
    ['a storage error', new StorageError.Unavailable()],
  ])('throws Unknown, without the details, after %s', async (_name, error) => {
    usdt.verify.mockRejectedValue(error);
    usdt.paidBy.mockRejectedValue(error);
    usdt.settlementId.mockImplementation(() => {
      throw error;
    });
    const unknown = { tag: 'Unknown', inner: { reason: 'the payment method cannot say now' } };
    await expect(method.verify(proof())).rejects.toMatchObject(unknown);
    await expect(method.paidBy(proof(), ANA.bytes)).rejects.toMatchObject(unknown);
    expect(await errorOf(() => method.settlementId('usdt-test', jsonBytes({})))).toBe('Unknown');
  });

  it('throws Unknown for an endpoint of another build', async () => {
    const other = proof({ endpoint: 'other' });
    expect(await errorOf(() => method.verify(other))).toBe('Unknown');
    expect(await errorOf(() => method.paidBy(other, ANA.bytes))).toBe('Unknown');
    expect(await errorOf(() => method.settlementId('other', other.proofJson))).toBe('Unknown');
  });

  it('answers before Paykit stops waiting', async () => {
    jest.useFakeTimers();
    usdt.verify.mockReturnValue(new Promise(() => {}));
    const error = errorOf(() => method.verify(proof()));
    await jest.advanceTimersByTimeAsync(8_000);
    expect(await error).toBe('Unknown');
  });
});
