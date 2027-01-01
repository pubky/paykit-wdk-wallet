import { hasTransactions, timeReceived } from '../bitcoinChain';
import { FakeEsplora, type FakeTransaction } from './fakeEsplora';

const ADDRESS = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const SCRIPT = '0014751e76e8199196d454941c45d1b3a323f1433bd6';

const realFetch = globalThis.fetch;
let esplora: FakeEsplora;
beforeEach(() => {
  esplora = new FakeEsplora();
  globalThis.fetch = esplora.fetch as never;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

/** Pays 1 sat to the address, in the block of this height. */
const payment = (height: number): FakeTransaction => ({
  txid: height.toString(16).padStart(64, '0'),
  vout: [
    { scriptpubkey: SCRIPT, value: 1 },
    { scriptpubkey: '0014', value: 1_000 },
  ],
  status: { confirmed: true, block_height: height, block_time: height * 10 },
});
/** One payment in each block from `count` down to 1. */
const payments = (count: number) => Array.from({ length: count }, (_, index) => payment(count - index));

describe('timeReceived', () => {
  it.each([1, 25, 26, 60])('finds the oldest of %i payments', async (count) => {
    esplora.setHistory(ADDRESS, payments(count));
    expect(await timeReceived(ADDRESS, SCRIPT, 1n)).toBe(10_000);
    expect(await timeReceived(ADDRESS, SCRIPT, BigInt(count))).toBe(count * 10_000);
    expect(await timeReceived(ADDRESS, SCRIPT, BigInt(count) + 1n)).toBeUndefined();
  });

  it('answers undefined for an address without payments', async () => {
    esplora.setHistory(ADDRESS, []);
    expect(await timeReceived(ADDRESS, SCRIPT, 1n)).toBeUndefined();
  });

  it('throws when the server repeats a page instead of giving the next', async () => {
    const history = payments(30);
    esplora.setHistory(ADDRESS, history);
    esplora.answers.set(`/address/${ADDRESS}/txs/chain/${history[24]!.txid}`, history.slice(0, 25));
    await expect(timeReceived(ADDRESS, SCRIPT, 1n)).rejects.toThrow('every transaction');
  });

  it('throws when the count and the list do not match', async () => {
    esplora.setHistory(ADDRESS, payments(1));
    esplora.answers.set(`/address/${ADDRESS}/txs`, []);
    await expect(timeReceived(ADDRESS, SCRIPT, 1n)).rejects.toThrow('every transaction');
  });

  it.each([
    ['an HTTP error', 503],
    ['no list', {}],
    ['a payment without a block time', [{ ...payment(1), status: { confirmed: true, block_height: 1 } }]],
    ['an amount that is not a whole number', [{ ...payment(1), vout: [{ scriptpubkey: SCRIPT, value: 0.5 }] }]],
  ])('throws for %s', async (_, answer) => {
    esplora.setHistory(ADDRESS, payments(1));
    esplora.answers.set(`/address/${ADDRESS}/txs`, answer);
    await expect(timeReceived(ADDRESS, SCRIPT, 1n)).rejects.toThrow('esplora');
  });
});

describe('hasTransactions', () => {
  it('counts blocks and the mempool', async () => {
    esplora.setHistory(ADDRESS, []);
    expect(await hasTransactions(ADDRESS)).toBe(false);
    esplora.setHistory(ADDRESS, [payment(1)]);
    expect(await hasTransactions(ADDRESS)).toBe(true);
    esplora.setHistory(ADDRESS, [{ ...payment(1), status: { confirmed: false } }]);
    expect(await hasTransactions(ADDRESS)).toBe(true);
  });

  it('throws when it cannot say', async () => {
    await expect(hasTransactions(ADDRESS)).rejects.toThrow('404');
    esplora.answers.set(`/address/${ADDRESS}`, {});
    await expect(hasTransactions(ADDRESS)).rejects.toThrow('cannot read');
    esplora.reachable = false;
    await expect(hasTransactions(ADDRESS)).rejects.toThrow('Network request failed');
  });
});
