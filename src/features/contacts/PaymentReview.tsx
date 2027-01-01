// Review before paying a person: who gets how much, at which address, and
// everything that the user agrees to. One button pays.
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { PaymentReview as Review } from '../../paykit/service';
import { AssetAmount, Button, DetailRow, Divider, KeyText, Text, space } from '../../ui';
import { checkAffordable, formatAssetAmount, formatFee, useSend, useWalletBalances, type FeeQuote } from '../../wallet';
import { confirmationText } from './paymentText';

export type PaymentReviewProps = {
  review: Review;
  name: string;
  /** The payment is not what an earlier review showed. */
  changed: boolean;
  paying: boolean;
  onPay: () => void;
};

export function PaymentReview({ review, name, changed, paying, onPay }: PaymentReviewProps) {
  const { payee, asset, amount, address, confirmations } = review;
  const { balances } = useWalletBalances();
  const fee = useFeeEstimate(review);
  // Once the payment has left, the balance is lower and the check would fail.
  const problem = paying ? undefined : checkAffordable({ asset, amount, balances, fee: fee?.fee });

  return (
    <View style={styles.root} testID="payment-review">
      {changed ? <Text testID="payment-changed">The payment details changed. Check them again before you pay.</Text> : null}
      <View>
        <Text variant="secondary" color="graphite">
          You pay
        </Text>
        <AssetAmount value={amount} asset={asset} size="hero" />
      </View>

      <View>
        <DetailRow
          label="To"
          value={
            <>
              <Text>{name}</Text>
              <KeyText value={payee} full small copyable={false} />
            </>
          }
        />
        <Divider />
        <DetailRow label="Address" value={<KeyText value={address} full small copyable={false} />} />
        <Divider />
        {/* Paykit's preview names no fee, and the payment sets its own later. */}
        <DetailRow label="Estimated network fee" value={fee ? formatFee(fee.fee, fee.feeAsset) : 'Added to the amount'} testID="payment-fee" />
      </View>

      {confirmations.map((confirmation) => (
        <Text key={confirmation.kind}>{confirmationText(confirmation)}</Text>
      ))}
      {problem ? (
        <Text color="alert" testID="payment-problem">
          {asset === 'btc' ? 'Not enough BTC for this payment and its network fee.' : problem.message}
        </Text>
      ) : null}
      <Button
        label={paying ? 'Paying…' : `Pay ${formatAssetAmount(amount, asset, { withSymbol: true })}`}
        onPress={onPay}
        loading={paying}
        disabled={!!problem}
        testID="payment-confirm"
      />
    </View>
  );
}

/** Undefined until there is one, and when there is none. */
function useFeeEstimate({ asset, address, amount }: Review): FeeQuote | undefined {
  const { quote } = useSend();
  const [fee, setFee] = useState<FeeQuote>();
  useEffect(() => {
    let current = true;
    quote({ asset, to: address, amount }).then(
      (answer) => current && setFee(answer),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [quote, asset, address, amount]);
  return fee;
}

const styles = StyleSheet.create({
  root: { gap: space.xl },
});
