import { EVM_CHAIN } from '../../../config/evmChain';
import { erc20PaymentTypedData } from '../../../wallet/erc20PaymentProof';
import {
  addressAt,
  sendBitcoinTransaction,
  signBitcoinTransaction,
  signEvmContractCall,
  signPaymentProof,
} from '../wdkAccounts';

const mockCall = jest.fn();
jest.mock('@tetherto/wdk-react-native-core', () => ({ BaseAsset: class {} }));
jest.mock('../../../../node_modules/@tetherto/wdk-react-native-core/src/services/accountService', () => ({
  AccountService: { callAccountMethod: (...args: unknown[]) => mockCall(...args) },
}));

beforeEach(() => mockCall.mockReset().mockResolvedValue('result'));

const proof = (chainId: number) =>
  erc20PaymentTypedData(chainId, {
    transactionHash: `0x${'1'.repeat(64)}`,
    receiptLogIndex: '0',
    request: {
      payer: 'ana',
      payee: 'ben',
      paymentAppId: '',
      paymentRequestId: '',
      paymentReference: '',
      paymentEndpointIdentifier: '',
      periodStartsAt: '',
      periodEndsAt: '',
      conversionQuoteId: '',
    },
  });

it('reads the address of any account', async () => {
  expect(await addressAt('bitcoin', 7)).toBe('result');
  expect(mockCall).toHaveBeenCalledWith('bitcoin', 7, 'getAddress');
});

it('signs and sends Bitcoin from the spending account', async () => {
  expect(await signBitcoinTransaction({ to: 'tb1q', value: 1_000n, feeRate: 2n })).toBe('result');
  expect(mockCall).toHaveBeenLastCalledWith('bitcoin', 0, 'signTransaction', { to: 'tb1q', value: '1000', feeRate: 2 });
  await sendBitcoinTransaction('raw');
  expect(mockCall).toHaveBeenLastCalledWith('bitcoin', 0, 'sendTransaction', 'raw');
});

it('fixes the chain and the type of an EVM transaction, and sends no ETH', async () => {
  await signEvmContractCall({ to: '0x1', data: '0x2', nonce: 3, gasLimit: 4n, maxFeePerGas: 5n, maxPriorityFeePerGas: 6n });
  expect(mockCall).toHaveBeenCalledWith('ethereum', 0, 'signTransaction', {
    type: 2,
    chainId: EVM_CHAIN.chainId,
    to: '0x1',
    data: '0x2',
    value: '0',
    nonce: 3,
    gasLimit: '4',
    maxFeePerGas: '5',
    maxPriorityFeePerGas: '6',
  });
});

it('signs no typed data but a payment proof of this chain', async () => {
  const typedData = proof(EVM_CHAIN.chainId);
  expect(await signPaymentProof(typedData)).toBe('result');
  expect(mockCall).toHaveBeenCalledWith('ethereum', 0, 'signTypedData', typedData);

  mockCall.mockClear();
  const permit = { ...typedData, domain: { ...typedData.domain, name: 'Permit' } };
  await expect(signPaymentProof(permit)).rejects.toThrow('not a payment proof');
  await expect(signPaymentProof(proof(EVM_CHAIN.chainId + 1))).rejects.toThrow('not a payment proof');
  expect(mockCall).not.toHaveBeenCalled();
});

it('refuses an answer that is not text', async () => {
  mockCall.mockResolvedValue({});
  await expect(addressAt('bitcoin', 1)).rejects.toThrow('getAddress');
});
