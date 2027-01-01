// Stands in for WDK's worklet: the spec's payer account, signing with ethers, as WDK does.
import { Wallet } from 'ethers';

export const wallet = new Wallet(`0x${'1'.padStart(64, '0')}`);

export async function callAccount(network: string, accountIndex: number, method: string, arg?: unknown): Promise<unknown> {
  if (network !== 'ethereum' || accountIndex !== 0) throw new Error('Not the spending account');
  switch (method) {
    case 'getAddress':
      return wallet.address;
    case 'signTransaction':
      return wallet.signTransaction(arg as Parameters<Wallet['signTransaction']>[0]);
    case 'signTypedData': {
      const { domain, types, message } = arg as Record<string, never>;
      return wallet.signTypedData(domain!, types!, message!);
    }
    default:
      throw new Error(`Not allowed: ${method}`);
  }
}
