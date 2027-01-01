// The payer's side. proofVectors.test.ts covers the payee's.
import { hex } from '@scure/base';
import { p2wpkh, TEST_NETWORK, Transaction } from '@scure/btc-signer';
import { MethodError } from '@synonymdev/react-native-paykit';

import { ELECTRUM_RETRY_DELAY_MS } from '../../../../wallet/electrumRetry';
import type { Payment } from '../../rail';
import { sendBitcoinTransaction, signBitcoinTransaction } from '../../wdkAccounts';
import { BitcoinRail } from '../bitcoinRail';
import { addressOfScript } from '../script';
import { FakeEsplora } from './fakeEsplora';

jest.mock('../../wdkAccounts', () => ({ signBitcoinTransaction: jest.fn(), sendBitcoinTransaction: jest.fn() }));
const wdkSign = jest.mocked(signBitcoinTransaction);
const wdkSend = jest.mocked(sendBitcoinTransaction);

const PAYEE = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const PAYEE_SCRIPT = '0014751e76e8199196d454941c45d1b3a323f1433bd6';
const OTHER_TXID = 'f'.repeat(64);

// The key of an account with made-up coins.
const privateKey = new Uint8Array(32).fill(7);
const wallet = p2wpkh(hex.decode('02989c0b76cb563971fdc9bef31ec06c3560f3249d6ee9e5d83c57625596e05f6f'), TEST_NETWORK);
const coins = [
  { txid: '01'.padEnd(64, 'a'), index: 1 },
  { txid: '02'.padEnd(64, 'b'), index: 0 },
];

/** A signed transaction that spends both coins, as WDK gives it. */
function signedTransaction(...outputs: { address: string; amount: bigint }[]): string {
  const transaction = new Transaction();
  for (const coin of coins) transaction.addInput({ ...coin, witnessUtxo: { script: wallet.script, amount: 50_000n } });
  for (const { address, amount } of outputs) transaction.addOutputAddress(address, amount, TEST_NETWORK);
  transaction.sign(privateKey);
  transaction.finalize();
  return transaction.hex;
}

const statusOf = (coin: (typeof coins)[number]) => `/tx/${coin.txid}/status`;
const change = { address: wallet.address!, amount: 89_000n };
const payment: Payment = {
  attemptId: '1',
  endpoint: 'btc-mutinynet-p2wpkh',
  payer: 'ana',
  payee: 'ben',
  address: PAYEE,
  amount: 10_000n,
};

const rail = new BitcoinRail(() => false);
let esplora: FakeEsplora;

beforeEach(() => {
  esplora = new FakeEsplora();
  esplora.answers.set('/v1/fees/recommended', { fastestFee: 3 });
  for (const coin of coins) esplora.answers.set(statusOf(coin), { confirmed: true });
  esplora.install();
  wdkSign.mockReset().mockResolvedValue(signedTransaction(change, { address: PAYEE, amount: 10_000n }));
  wdkSend.mockReset().mockResolvedValue();
});
afterEach(() => jest.restoreAllMocks());

it('describes itself', () => {
  expect(rail).toMatchObject({ identifier: 'btc-mutinynet-p2wpkh', asset: 'btc', statesPayer: false });
  expect(rail.readAddress(PAYEE.toUpperCase())).toBe(PAYEE);
  expect(rail.readAddress(`bitcoin:${PAYEE}`)).toBeUndefined();
});

it('does not say who paid', async () => {
  await expect(rail.paidBy()).rejects.toThrow('who paid');
});

describe('sign', () => {
  const refusal = async () => {
    const error: unknown = await rail.sign(payment).catch((reason: unknown) => reason);
    if (!MethodError.NotSubmitted.instanceOf(error)) throw error;
    return error.inner.reason;
  };

  it('signs at the network’s rate, and sends nothing', async () => {
    const raw = signedTransaction(change, { address: PAYEE, amount: 10_000n });
    expect(await rail.sign(payment)).toEqual({ id: Transaction.fromRaw(hex.decode(raw)).id, raw });
    expect(wdkSign).toHaveBeenCalledWith({ to: PAYEE, value: 10_000n, feeRate: 3n });
    expect(wdkSend).not.toHaveBeenCalled();
  });

  it('signs again when the connection to Electrum was dead', async () => {
    jest.useFakeTimers();
    wdkSign.mockRejectedValueOnce(new Error('Connection to server lost, please retry'));
    const signed = rail.sign(payment);
    signed.catch(() => {});
    await jest.advanceTimersByTimeAsync(ELECTRUM_RETRY_DELAY_MS);
    jest.useRealTimers();
    await expect(signed).resolves.toBeDefined();
    expect(wdkSign).toHaveBeenCalledTimes(2);
  });

  it('never lets WDK choose the rate', async () => {
    esplora.answers.delete('/v1/fees/recommended');
    expect(await refusal()).toBe('the network fee is not known now');
    esplora.reachable = false;
    expect(await refusal()).toBe('the network fee is not known now');
    expect(wdkSign).not.toHaveBeenCalled();
  });

  it('refuses to spend a coin that is not confirmed', async () => {
    esplora.answers.set(statusOf(coins[1]!), { confirmed: false });
    expect(await refusal()).toBe('wait until your last transaction is confirmed');
  });

  it.each([
    ['is unknown', 404],
    ['cannot be read', {}],
  ])('refuses to spend a coin whose status %s', async (_, answer) => {
    esplora.answers.set(statusOf(coins[1]!), answer);
    expect(await refusal()).toBe('the coins of this wallet cannot be checked now');
  });

  it('refuses when the connection is lost before the coins are checked', async () => {
    const raw = signedTransaction(change, { address: PAYEE, amount: 10_000n });
    wdkSign.mockImplementation(async () => {
      esplora.reachable = false;
      return raw;
    });
    expect(await refusal()).toBe('the coins of this wallet cannot be checked now');
  });

  it('refuses an absurd rate', async () => {
    esplora.answers.set('/v1/fees/recommended', { fastestFee: 501 });
    expect(await refusal()).toBe('the network fee is too high');
    expect(wdkSign).not.toHaveBeenCalled();
  });

  it.each([
    ['too little', [change, { address: PAYEE, amount: 9_999n }]],
    ['too much', [change, { address: PAYEE, amount: 10_001n }]],
    ['another address', [change, { address: addressOfScript(`0014${'1'.repeat(40)}`), amount: 10_000n }]],
    ['the address twice', [{ address: PAYEE, amount: 10_000n }, { address: PAYEE, amount: 10_000n }]],
  ])('refuses a transaction that pays %s', async (_, outputs) => {
    wdkSign.mockResolvedValue(signedTransaction(...outputs));
    expect(await refusal()).toBe('the transaction would not pay the exact amount');
  });
});

it('broadcasts the bytes that were signed', async () => {
  const signed = await rail.sign(payment);
  await rail.broadcast(signed);
  expect(wdkSend).toHaveBeenCalledWith(signed.raw);

  wdkSend.mockReset().mockRejectedValue(new Error('Connection to server lost, please retry'));
  await expect(rail.broadcast(signed)).rejects.toThrow('lost');
  expect(wdkSend).toHaveBeenCalledTimes(1);
});

describe('progress', () => {
  const outspend = (coin: (typeof coins)[number]) => `/tx/${coin.txid}/outspend/${coin.index}`;
  const spentBy = (txid: string, confirmed: boolean) => ({
    spent: true,
    txid,
    vin: 0,
    status: confirmed ? { confirmed, block_height: 100 } : { confirmed },
  });
  const progress = async () => rail.progress(payment, await rail.sign(payment));

  beforeEach(() => {
    for (const coin of coins) esplora.answers.set(outspend(coin), { spent: false });
  });

  it('is paid once the network knows the transaction', async () => {
    const { id } = await rail.sign(payment);
    esplora.answers.set(`/tx/${id}`, { txid: id, status: { confirmed: false } });
    expect(await progress()).toEqual({
      state: 'paid',
      proof: { type: 'bitcoin-onchain-script', script: PAYEE_SCRIPT, txid: id },
    });
  });

  it('waits while nobody has the transaction and its coins are not spent', async () => {
    expect(await progress()).toEqual({ state: 'waiting', sendAgain: true });
    expect(esplora.asked).toEqual(expect.arrayContaining(coins.map(outspend)));
    // A raw transaction holds the bytes of a txid in reverse, and esplora's path does not.
    expect((await rail.sign(payment)).raw).toContain(`${'a'.repeat(62)}01`);
  });

  it('failed when a transaction with 6 confirmations spent one of its coins', async () => {
    esplora.answers.set(outspend(coins[1]!), spentBy(OTHER_TXID, true));
    esplora.tipHeight = 104;
    expect(await progress()).toEqual({ state: 'waiting', sendAgain: false });
    esplora.tipHeight = 105;
    expect(await progress()).toEqual({ state: 'failed' });
  });

  it('waits while the other transaction is not confirmed, and does not replace it', async () => {
    esplora.answers.set(outspend(coins[1]!), spentBy(OTHER_TXID, false));
    expect(await progress()).toEqual({ state: 'waiting', sendAgain: false });
  });

  it('can be sent again where the API cannot say who spent a coin', async () => {
    for (const coin of coins) esplora.answers.set(outspend(coin), 404);
    expect(await progress()).toEqual({ state: 'waiting', sendAgain: true });
    esplora.answers.set(outspend(coins[1]!), spentBy(OTHER_TXID, false));
    expect(await progress()).toEqual({ state: 'waiting', sendAgain: false });
  });

  it('does not take itself for another transaction', async () => {
    const { id } = await rail.sign(payment);
    esplora.answers.set(outspend(coins[0]!), spentBy(id, true));
    esplora.tipHeight = 200;
    expect(await progress()).toEqual({ state: 'waiting', sendAgain: true });
  });

  it('throws when the network cannot say', async () => {
    const signed = await rail.sign(payment);
    const ask = () => rail.progress(payment, signed);

    esplora.answers.set(outspend(coins[0]!), 500);
    await expect(ask()).rejects.toThrow('500');
    esplora.answers.set(outspend(coins[0]!), {});
    await expect(ask()).rejects.toThrow('cannot read');
    esplora.answers.set(`/tx/${signed.id}`, 503);
    await expect(ask()).rejects.toThrow('503');
    esplora.answers.set(`/tx/${signed.id}`, { txid: OTHER_TXID });
    await expect(ask()).rejects.toThrow('cannot read');
    esplora.reachable = false;
    await expect(ask()).rejects.toThrow('Network request failed');
  });
});
