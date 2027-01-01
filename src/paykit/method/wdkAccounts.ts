// Every call that the payment method makes to WDK. The keys stay in WDK's
// worklet. wdk.config.js lists the methods that the worklet accepts.
//
// WDK gives its calls no time limit, so callers set one.
import { EVM_CHAIN } from '../../config/evmChain';
import { BTC_NETWORK, EVM_NETWORK } from '../../config/wdk';
import { isErc20PaymentTypedData, type Erc20PaymentTypedData } from '../../wallet/erc20PaymentProof';
// By path, because the package exports only hooks for this, and Paykit calls
// the payment method outside React. useAccount makes its calls through this too.
// Check the path when you update the package.
import { AccountService } from '../../../node_modules/@tetherto/wdk-react-native-core/src/services/accountService';

/** All payments are made from this account. */
const SPENDING_ACCOUNT = 0;

/** An EIP-1559 call to a contract. WDK fills in nothing when it only signs, so every field is needed. */
export type EvmContractCall = {
  to: string;
  data: string;
  nonce: number;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
};

export function addressAt(network: typeof BTC_NETWORK | typeof EVM_NETWORK, accountIndex: number): Promise<string> {
  return callForText(network, accountIndex, 'getAddress');
}

/** The raw transaction as hex. `feeRate` is in sats per vbyte; without it WDK estimates one. */
export function signBitcoinTransaction(transaction: { to: string; value: bigint; feeRate?: bigint }): Promise<string> {
  const { to, value, feeRate } = transaction;
  return callForText(BTC_NETWORK, SPENDING_ACCOUNT, 'signTransaction', {
    to,
    value: value.toString(),
    feeRate: feeRate === undefined ? undefined : Number(feeRate),
  });
}

/**
 * After it has sent the transaction, WDK waits up to 10 seconds until the
 * server no longer lists the spent coins. That keeps the next payment from
 * choosing them again.
 */
export async function sendBitcoinTransaction(raw: string): Promise<void> {
  await AccountService.callAccountMethod<string>(BTC_NETWORK, SPENDING_ACCOUNT, 'sendTransaction', raw);
}

/** The raw transaction as 0x hex. */
export function signEvmContractCall(call: EvmContractCall): Promise<string> {
  return callForText(EVM_NETWORK, SPENDING_ACCOUNT, 'signTransaction', {
    type: 2,
    chainId: EVM_CHAIN.chainId,
    to: call.to,
    data: call.data,
    value: '0',
    nonce: call.nonce,
    gasLimit: call.gasLimit.toString(),
    maxFeePerGas: call.maxFeePerGas.toString(),
    maxPriorityFeePerGas: call.maxPriorityFeePerGas.toString(),
  });
}

/** Signs nothing but a payment proof: other typed data can authorize spending. */
export async function signPaymentProof(typedData: Erc20PaymentTypedData): Promise<string> {
  if (!isErc20PaymentTypedData(typedData, EVM_CHAIN.chainId)) throw new Error('This is not a payment proof');
  return callForText(EVM_NETWORK, SPENDING_ACCOUNT, 'signTypedData', typedData);
}

async function callForText(network: string, accountIndex: number, method: string, ...args: unknown[]): Promise<string> {
  const result: unknown = await AccountService.callAccountMethod<string>(network, accountIndex, method, ...args);
  if (typeof result !== 'string' || result === '') throw new Error(`WDK gave no text for ${method}`);
  return result;
}
