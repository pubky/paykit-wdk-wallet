// Receive addresses, derived by WDK in its worklet.
//
// Account model: BTC account i is exactly one address (m/84'/1'/0'/0/i on
// testnet). This wallet uses account 0 for everything, on both chains.
import { useAccount } from '@tetherto/wdk-react-native-core';

import { BTC_NETWORK, EVM_NETWORK } from '../config/wdk';

export type WalletAddresses = {
  /** BTC account 0 (tb1q...). Undefined until WDK has derived it. */
  btc?: string;
  /** EVM account 0 (0x...), used for ETH and USD₮. */
  evm?: string;
  isLoading: boolean;
};

/** The two account 0 addresses. */
export function useWalletAddresses(): WalletAddresses {
  const btc = useAccount({ network: BTC_NETWORK, accountIndex: 0 });
  const evm = useAccount({ network: EVM_NETWORK, accountIndex: 0 });
  return {
    btc: btc.address ?? undefined,
    evm: evm.address ?? undefined,
    isLoading: btc.isLoading || evm.isLoading,
  };
}
