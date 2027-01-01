// Review before sending: the amount as the headline, where it goes, and the
// network fee WDK quoted. The button names the action ("Send 12 USD₮").
//
// If the fee does not fit (BTC: amount + fee above the balance; USD₮: not
// enough ETH for gas) the problem replaces the button's promise: it is shown
// in Alert and the button is disabled, so nothing is broadcast that would
// fail.
//
// If a send failed in a way that may still have reached the network
// (`outcomeUnknown`), Send stays disabled for good and the only way on is
// to close and check Activity: a second tap could pay twice.
import { StyleSheet, View } from 'react-native';

import { BTC_CHAIN } from '../../../config/btcChain';
import { EVM_CHAIN } from '../../../config/evmChain';
import { AssetAmount, Button, DetailRow, Divider, KeyText, ProblemText, Text, space } from '../../../ui';
import { CONFIRMATION_TIME, formatAssetAmount, formatFee, sentFeeLabel, type FeeQuote, type SendProblem } from '../../../wallet';
import type { PayableAsset } from '../AssetPicker';

export type SendReviewProps = {
  asset: PayableAsset;
  amount: bigint;
  address: string;
  quote: FeeQuote;
  problem?: SendProblem;
  sending: boolean;
  /** The last send may have been broadcast: never offer Send again. */
  outcomeUnknown?: boolean;
  error?: string;
  onSend: () => void;
  onEdit: () => void;
  onClose: () => void;
};

const NETWORK: Record<PayableAsset, string> = {
  btc: `${BTC_CHAIN.networkLabel}. Confirms in ${CONFIRMATION_TIME.bitcoin}.`,
  usdt: `${EVM_CHAIN.networkName}. Confirms in ${CONFIRMATION_TIME.ethereum}.`,
};

export function SendReview({ asset, amount, address, quote, problem, sending, outcomeUnknown, error, onSend, onEdit, onClose }: SendReviewProps) {
  const amountText = formatAssetAmount(amount, asset, { withSymbol: true });
  const canTryMax = asset === 'btc' && problem?.kind === 'balance';
  return (
    <View style={styles.root} testID="send-review">
      <View>
        <Text variant="secondary" color="graphite">
          You send
        </Text>
        <AssetAmount value={amount} asset={asset} size="hero" />
      </View>

      <View>
        <DetailRow
          label="To"
          value={<KeyText value={address} full small copyable={false} />}
        />
        <Divider />
        <DetailRow
          label={sentFeeLabel(quote.feeIsMaximum)}
          value={formatFee(quote.fee, quote.feeAsset)}
          hint={
            quote.feeRate !== undefined
              ? `${quote.feeRate} sat/vB, paid in BTC`
              : asset === 'usdt'
                ? `Paid in ${EVM_CHAIN.gasCoin}: token transfers need gas.`
                : undefined
          }
          testID="send-fee"
        />
        {asset === 'btc' ? (
          <>
            <Divider />
            <DetailRow label="Total" value={formatAssetAmount(amount + quote.fee, 'btc', { withSymbol: true })} />
          </>
        ) : null}
        <Divider />
        <DetailRow label="Network" value={NETWORK[asset]} />
      </View>

      <ProblemText testID="send-problem">{canTryMax ? `${problem.message} Try Max.` : problem?.message}</ProblemText>
      <ProblemText testID="send-error">{error}</ProblemText>

      <View style={styles.actions}>
        {outcomeUnknown ? (
          <Button label="Close and check Activity" onPress={onClose} testID="send-check-activity" />
        ) : (
          <>
            <Button
              label={sending ? 'Sending…' : `Send ${amountText}`}
              onPress={onSend}
              loading={sending}
              disabled={!!problem}
              testID="send-confirm"
            />
            <Button label="Change amount or recipient" variant="secondary" onPress={onEdit} disabled={sending} testID="send-edit" />
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: space.xl },
  actions: { gap: space.s },
});
