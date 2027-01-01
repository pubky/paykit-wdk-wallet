// You > Network details: the developer view of what this wallet talks to.
//
//   Chains  Electrum and esplora of the build's Bitcoin network
//           (src/config/btcChain.ts: Mutinynet, or Bitkit's regtest, which
//           also names the build's chain mode), and the build's EVM
//           chain (src/config/evmChain.ts: Sepolia, or the local Arbitrum
//           fork, named too): RPC, chain id, history API, USD₮ contract
//   Pubky   the homeserver new pubkys are created on, and the Dispatch
//           that carries Paykit's messages (src/config/paykit.ts)
//   WDK and Paykit  package versions
//
// Everything shown is public and fixed by the build, so there is nothing to
// load or refresh.
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { BTC_CHAIN } from '../../config/btcChain';
import { EVM_CHAIN } from '../../config/evmChain';
import { DISPATCH_ORIGIN, STAGING_HOMESERVER } from '../../config/paykit';
import { PAYKIT_PACKAGES, WDK_PACKAGES } from '../../config/versions';
import { DetailRow, Divider, KeyText } from '../../ui';

// The default builds (Mutinynet, Sepolia) read as they always have; any
// other chain mode also says which build-time switch picked it.
const BTC_DETAILS_HINT =
  `Fee rates and block times: ${BTC_CHAIN.esploraApi}` + (BTC_CHAIN.buildSwitch ? `. Chain mode: ${BTC_CHAIN.buildSwitch}.` : '');
const EVM_DETAILS_HINT =
  `History: ${EVM_CHAIN.activityApi ?? 'none'}` + (EVM_CHAIN.buildSwitch ? `. Chain mode: ${EVM_CHAIN.buildSwitch}.` : '');

const packageList = (packages: readonly { name: string; version: string }[]) =>
  packages.map((p) => `${p.name} ${p.version}`).join('\n');

const ROWS: { label: string; value: ReactNode; hint?: string }[] = [
  {
    label: BTC_CHAIN.detailsLabel,
    value: `Electrum ${BTC_CHAIN.electrum.protocol}://${BTC_CHAIN.electrum.host}:${BTC_CHAIN.electrum.port}`,
    hint: BTC_DETAILS_HINT,
  },
  {
    label: `${EVM_CHAIN.detailsLabel} (chain id ${EVM_CHAIN.chainId})`,
    value: `RPC ${EVM_CHAIN.rpc}`,
    hint: EVM_DETAILS_HINT,
  },
  { label: EVM_CHAIN.tokenLabel, value: <KeyText value={EVM_CHAIN.usdtToken} small /> },
  { label: 'Pubky homeserver (staging)', value: <KeyText value={STAGING_HOMESERVER} small /> },
  { label: 'Dispatch (staging)', value: DISPATCH_ORIGIN },
  { label: 'WDK', value: packageList(WDK_PACKAGES) },
  { label: 'Paykit', value: packageList(PAYKIT_PACKAGES) },
];

export function NetworkDetailsSection() {
  return (
    <View testID="network-details">
      {ROWS.map((row, index) => (
        <View key={row.label}>
          {index > 0 ? <Divider /> : null}
          <DetailRow label={row.label} value={row.value} hint={row.hint} />
        </View>
      ))}
    </View>
  );
}
