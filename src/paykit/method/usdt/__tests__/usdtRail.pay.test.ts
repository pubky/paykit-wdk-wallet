// The payer's side, with the real WDK guard, and ethers as WDK's signer.
import { MethodError } from '@synonymdev/react-native-paykit';
import { Transaction } from 'ethers';

import { EVM_CHAIN } from '../../../../config/evmChain';
import type { Payment, SignedTransaction } from '../../rail';
import { transferCallData } from '../transaction';
import { ERC20_TRANSFER_TOPIC } from '../transferLog';
import { UsdtRail } from '../usdtRail';
import { FakeEvmNode, rpcError, type FakeReceipt } from './fakeEvmNode';
import vectors from './fixtures/usdt-payment-proofs.json';
import { callAccount, wallet } from './wdkWallet';

jest.mock('../../../../config/evmChain', () => {
  const actual = jest.requireActual('../../../../config/evmChain');
  return { ...actual, EVM_CHAIN: actual.evmChainFromEnv('arbitrum-fork') };
});
const mockCall = jest.fn();
jest.mock('@tetherto/wdk-react-native-core', () => ({ BaseAsset: class {} }));
jest.mock('../../../../../node_modules/@tetherto/wdk-react-native-core/src/services/accountService', () => ({
  AccountService: { callAccountMethod: (...args: unknown[]) => mockCall(...args) },
}));

const payment: Payment = {
  attemptId: 'attempt',
  endpoint: 'usdt-arbitrum-address',
  payer: vectors.keys.payer,
  payee: vectors.keys.payee,
  address: vectors.keys.payee_address.toLowerCase(),
  amount: 12_500_000n,
};
const BLOCK_NUMBER = '0x10';
const BLOCK = { hash: `0x${'a'.repeat(64)}`, timestamp: '0x6955ba2c' };
const NONCE = 300;

const rail = new UsdtRail();
let node: FakeEvmNode;

beforeEach(() => {
  node = new FakeEvmNode();
  node.nonce = NONCE;
  node.install();
  mockCall.mockReset().mockImplementation(callAccount);
});
afterEach(() => jest.restoreAllMocks());

const word = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;
function transferLog(change: Partial<{ token: string; from: string; to: string; amount: bigint }> = {}) {
  const { token = EVM_CHAIN.usdtToken, from = wallet.address, to = payment.address, amount = payment.amount } = change;
  return { address: token, topics: [ERC20_TRANSFER_TOPIC, word(from), word(to)], data: `0x${amount.toString(16).padStart(64, '0')}` };
}

function mine(signed: SignedTransaction, change: Partial<FakeReceipt> = {}): void {
  node.nonce = NONCE + 1;
  node.chain.blocks[BLOCK_NUMBER] = BLOCK;
  node.chain.receipts[signed.id] = {
    transactionHash: signed.id,
    status: '0x1',
    blockNumber: BLOCK_NUMBER,
    blockHash: BLOCK.hash,
    logs: [transferLog()],
    ...change,
  };
}

async function reasonOf(work: Promise<unknown>): Promise<string> {
  const error = await work.then(() => undefined, (thrown: unknown) => thrown);
  if (!MethodError.instanceOf(error) || !MethodError.NotSubmitted.instanceOf(error)) throw new Error('Not a NotSubmitted');
  return error.inner.reason;
}

const signedMethods = () => mockCall.mock.calls.map(([, , method]) => method).filter((method) => method !== 'getAddress');

describe('sign', () => {
  it('fills in the nonce, the gas and the fees, and sends nothing', async () => {
    const signed = await rail.sign(payment, []);
    const transaction = Transaction.from(signed.raw);
    expect(transaction.toJSON()).toMatchObject({ type: 2, chainId: '42161', nonce: NONCE, value: '0', gasLimit: '90000' });
    expect(transaction.maxFeePerGas).toBe(2n * node.baseFee + 7n);
    expect(transaction.maxPriorityFeePerGas).toBe(7n);
    expect(transaction.to?.toLowerCase()).toBe(EVM_CHAIN.usdtToken);
    expect(transaction.data).toBe(transferCallData(payment.address, payment.amount));
    expect(transaction.from).toBe(wallet.address);
    expect(signed.id).toBe(transaction.hash);
    expect(node.paramsOf('eth_getTransactionCount')).toEqual([[wallet.address.toLowerCase(), 'pending']]);
    expect(node.paramsOf('eth_sendRawTransaction')).toEqual([]);
  });

  it('goes past the nonces of earlier transactions that the node does not list yet', async () => {
    const nonceAfter = async (earlier: SignedTransaction[]) => {
      const signed = await rail.sign(payment, earlier);
      return { signed, nonce: Transaction.from(signed.raw).nonce };
    };
    const first = await nonceAfter([]);
    const second = await nonceAfter([first.signed]);
    expect(second.nonce).toBe(NONCE + 1);
    expect((await nonceAfter([first.signed, second.signed])).nonce).toBe(NONCE + 2);
    // The node counts more: a send that was not a Paykit payment.
    node.nonce = NONCE + 5;
    expect((await nonceAfter([second.signed, first.signed])).nonce).toBe(NONCE + 5);
  });

  it('offers at least 1 gwei plus the tip when the base fee is tiny', async () => {
    node.baseFee = 44n;
    const { raw } = await rail.sign(payment, []);
    expect(Transaction.from(raw).maxFeePerGas).toBe(10n ** 9n + 7n);
  });

  it('caps the whole fee', async () => {
    node.baseFee = 60n * 10n ** 9n;
    expect(await reasonOf(rail.sign(payment, []))).toContain('fee is too high');
    expect(signedMethods()).toEqual([]);
  });

  it('needs ETH for the fee', async () => {
    node.balance = 90_000n * (2n * node.baseFee + 7n) - 1n;
    expect(await reasonOf(rail.sign(payment, []))).toContain('not enough ETH');
    node.balance += 1n;
    await expect(rail.sign(payment, [])).resolves.toBeDefined();
  });

  it('says when the token refuses the transfer', async () => {
    for (const error of [rpcError('execution reverted', 3), rpcError('VM Exception: revert')]) {
      node.answers.eth_estimateGas = () => { throw error; };
      expect(await reasonOf(rail.sign(payment, []))).toContain('token refuses');
    }
    node.answers.eth_estimateGas = () => { throw rpcError('rate limit'); };
    await expect(rail.sign(payment, [])).rejects.toThrow('rate limit');
    expect(signedMethods()).toEqual([]);
  });

  it('signs nothing for a node on another chain', async () => {
    node.chain.chain_id = '0x1';
    await expect(rail.sign(payment, [])).rejects.toThrow('another chain');
    expect(signedMethods()).toEqual([]);
  });

  it('refuses a transaction with another nonce', async () => {
    mockCall.mockImplementation((network, index, method, arg) =>
      callAccount(network, index, method, method === 'signTransaction' ? { ...arg, nonce: NONCE + 1 } : arg),
    );
    await expect(rail.sign(payment, [])).rejects.toThrow('another nonce');
  });
});

describe('broadcast', () => {
  const signed = { id: '0x1', raw: '0x02' };

  it('sends the saved bytes, and takes "already known" as success', async () => {
    await rail.broadcast(signed);
    expect(node.paramsOf('eth_sendRawTransaction')).toEqual([['0x02']]);
    for (const message of ['already known', 'AlreadyKnown', 'transaction already imported']) {
      node.answers.eth_sendRawTransaction = () => { throw rpcError(message); };
      await expect(rail.broadcast(signed)).resolves.toBeUndefined();
    }
  });

  it('passes on every other error, and does not send again', async () => {
    node.answers.eth_sendRawTransaction = () => { throw rpcError('nonce too low'); };
    await expect(rail.broadcast(signed)).rejects.toThrow('nonce too low');
    expect(node.paramsOf('eth_sendRawTransaction')).toHaveLength(1);
  });

  describe('when the node is too busy', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());
    const busy = () => new Response('', { status: 429 });

    it('sends the same bytes again after a second', async () => {
      const fetch = jest.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => busy());
      const sent = rail.broadcast(signed);
      await jest.advanceTimersByTimeAsync(999);
      expect(fetch).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      await sent;
      expect(node.paramsOf('eth_sendRawTransaction')).toEqual([['0x02']]);
    });

    it('gives up after three tries', async () => {
      const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => busy());
      const refused = expect(rail.broadcast(signed)).rejects.toThrow('answered 429');
      await jest.advanceTimersByTimeAsync(10_000);
      await refused;
      expect(fetch).toHaveBeenCalledTimes(3);
    });
  });
});

describe('progress', () => {
  let signed: SignedTransaction;
  beforeEach(async () => {
    signed = await rail.sign(payment, []);
  });

  it('proves a mined transfer, in a way that the payee confirms', async () => {
    // Other logs come first, and each differs from ours in one thing.
    const others = [{ token: payment.address }, { from: payment.address }, { to: wallet.address }, { amount: 1n }].map(transferLog);
    mine(signed, { logs: [...others, transferLog()] });
    const progress = await rail.progress(payment, signed);
    if (progress.state !== 'paid') throw new Error(progress.state);
    expect(progress.proof).toMatchObject({ chain_id: '42161', transaction_hash: signed.id, receipt_log_index: '4' });
    expect(progress.paidAtMs).toBe(0x6955ba2c * 1000);

    const { payer, payee, address: payload } = payment;
    const check = { payer, payee, payload, asset: 'usdt', amount: '12.5', requested: true, proof: progress.proof };
    expect(await rail.verify(check)).toBe(progress.paidAtMs);
  });

  it('fails when the transaction reverted, once its block is final', async () => {
    mine(signed, { status: '0x0', logs: [] });
    node.finalized = Number(BLOCK_NUMBER) - 1;
    expect(await rail.progress(payment, signed)).toEqual({ state: 'waiting', sendAgain: false });
    node.finalized += 1;
    expect(await rail.progress(payment, signed)).toEqual({ state: 'failed' });
  });

  it.each(['0x1', '0x0'])('waits while a reorganization has removed the block (status %s)', async (status) => {
    mine(signed, { status });
    node.finalized = Number(BLOCK_NUMBER);
    node.chain.blocks[BLOCK_NUMBER] = { ...BLOCK, hash: `0x${'b'.repeat(64)}` };
    expect(await rail.progress(payment, signed)).toEqual({ state: 'waiting', sendAgain: false });
    node.chain.blocks[BLOCK_NUMBER] = undefined;
    expect(await rail.progress(payment, signed)).toEqual({ state: 'waiting', sendAgain: false });
  });

  it('waits without a receipt, also when the nonce was used long ago: the node may have dropped it', async () => {
    node.answers.eth_getTransactionCount = () => `0x${(NONCE + 1).toString(16)}`;
    node.finalized = Number(BLOCK_NUMBER) + 1_000_000;
    expect(await rail.progress(payment, signed)).toEqual({ state: 'waiting', sendAgain: false });
  });

  it('can be sent again only while no transaction has its nonce', async () => {
    expect(await rail.progress(payment, signed)).toEqual({ state: 'waiting', sendAgain: true });
    node.nonce = NONCE - 1;
    expect(await rail.progress(payment, signed)).toEqual({ state: 'waiting', sendAgain: true });
    node.nonce = NONCE + 1;
    expect(await rail.progress(payment, signed)).toEqual({ state: 'waiting', sendAgain: false });
    expect(node.paramsOf('eth_getTransactionCount').at(-1)).toEqual([wallet.address.toLowerCase(), 'pending']);
    node.answers.eth_getTransactionCount = () => { throw rpcError('rate limit'); };
    await expect(rail.progress(payment, signed)).rejects.toThrow('rate limit');
  });

  it('cannot say when the node is on another chain or knows no finalized block', async () => {
    mine(signed, { status: '0x0', logs: [] });
    node.answers.eth_getBlockByNumber = ([tag]) => (tag === 'finalized' ? null : BLOCK);
    await expect(rail.progress(payment, signed)).rejects.toThrow('cannot be read');
    node.chain.chain_id = '0x1';
    await expect(rail.progress(payment, signed)).rejects.toThrow('another chain');
  });

  it('gives no proof that it could not confirm itself', async () => {
    mine(signed);
    mockCall.mockImplementation((network, index, method, arg) =>
      method === 'signTypedData' ? `0x${'1'.repeat(128)}1b` : callAccount(network, index, method, arg),
    );
    await expect(rail.progress(payment, signed)).rejects.toThrow('does not check out');
  });

  it('gives no proof when our transfer is not in the receipt', async () => {
    mine(signed, { logs: [transferLog({ amount: 1n })] });
    await expect(rail.progress(payment, signed)).rejects.toThrow('no such transfer');
  });
});
