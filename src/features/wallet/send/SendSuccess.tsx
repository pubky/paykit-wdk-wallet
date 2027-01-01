// After a broadcast: what was sent, to whom, and the transaction hash with
// an explorer link (where the network has one). The send is "pending" in
// Activity until it is in a block; the screen says how long that usually
// takes (on regtest, it says the block comes when someone mines one).
import { StyleSheet, View } from 'react-native';

import { BTC_CHAIN } from '../../../config/btcChain';
import { EVM_CHAIN } from '../../../config/evmChain';
import { AssetAmount, Button, DetailRow, ExplorerButton, Divider, KeyText, Text, space } from '../../../ui';
import { formatFee, sentFeeLabel, type SendResult } from '../../../wallet';
import type { PayableAsset } from '../AssetPicker';

export type SendSuccessProps = {
  asset: PayableAsset;
  amount: bigint;
  toLabel: string;
  result: SendResult;
  onDone: () => void;
};

const PENDING: Record<PayableAsset, string> = {
  btc: `It shows as pending in Activity until ${BTC_CHAIN.pendingUntil}.`,
  usdt: `It shows as pending in Activity until ${EVM_CHAIN.pendingUntil}.`,
};

export function SendSuccess({ asset, amount, toLabel, result, onDone }: SendSuccessProps) {
  const { explorerUrl } = result;
  return (
    <View style={styles.root} testID="send-success">
      <View style={styles.headline}>
        <Text variant="title">Sent</Text>
        <AssetAmount value={amount} asset={asset} size="hero" />
        <Text color="graphite">
          {PENDING[asset]}
        </Text>
      </View>
      <View>
        <DetailRow label="To" value={<KeyText value={toLabel} full small copyable={false} />} />
        {result.fee !== undefined ? (
          <>
            <Divider />
            <DetailRow label={sentFeeLabel(result.feeIsMaximum)} value={formatFee(result.fee, asset === 'btc' ? 'btc' : 'eth')} />
          </>
        ) : null}
        <Divider />
        <DetailRow label="Transaction" value={<KeyText value={result.hash} small testID="send-hash" />} />
      </View>
      <View style={styles.actions}>
        <ExplorerButton url={explorerUrl} />
        <Button label="Done" onPress={onDone} testID="send-done" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: space.xl },
  headline: { gap: space.s },
  actions: { gap: space.s },
});
