// Pay (modal): a request that came in, or a contact without one.
//
//   compose   the amount, only without a request
//   review    what is paid, to whom and where, then one Pay button
//   done      how it ended
//
// A warning can come before the review, and the user has to accept it. If the
// payment is no longer what the review showed, nothing is paid and a new review
// opens. This screen never pays again by itself.
import { useEffect, useState } from 'react';
import { ActivityIndicator, Keyboard, StyleSheet, View } from 'react-native';

import type { RootScreenProps } from '../../navigation/types';
import {
  paykitService,
  usePeople,
  type PayAnswer,
  type PaymentConfirmation,
  type PaymentPreview,
  type PaymentReview as Review,
} from '../../paykit/service';
import { Button, EmptyState, SheetScreen, Text, colors, space, useExclusive } from '../../ui';
import { ASSETS, checkAffordable, formatUnits, parseTypedAmount, useWalletBalances } from '../../wallet';
import { AMOUNT_ERRORS, AmountField } from '../wallet/send/AmountField';
import { nameOf } from './contactText';
import { PaymentReview } from './PaymentReview';
import { PAY_ANSWER_TEXT, confirmationText } from './paymentText';

type Step =
  | { step: 'compose' }
  | { step: 'checking' }
  | { step: 'warning'; warning: PaymentConfirmation }
  | { step: 'review'; review: Review; changed: boolean }
  | { step: 'done'; answer: PayAnswer };

export function PayScreen({ navigation, route }: RootScreenProps<'Pay'>) {
  const close = () => navigation.goBack();
  return (
    <SheetScreen title="Pay" onClose={close} testID="pay-screen">
      {usePeople() ? (
        <Payment target={route.params} onClose={close} />
      ) : (
        <EmptyState title="Pubky is not connected right now" message="You can pay once it is connected again." />
      )}
    </SheetScreen>
  );
}

function Payment({ target, onClose }: { target: RootScreenProps<'Pay'>['route']['params']; onClose: () => void }) {
  const requestId = 'requestId' in target ? target.requestId : undefined;
  const contacts = usePeople()?.contacts ?? [];
  const [current, setCurrent] = useState<Step>({ step: requestId ? 'checking' : 'compose' });
  const { running, exclusive } = useExclusive<'check' | 'pay'>();
  const paying = running === 'pay';

  useEffect(() => {
    if (requestId) void paykitService.people?.previewRequest(requestId).then((preview) => setCurrent(stepFrom(preview)));
  }, [requestId]);

  /** Shows what `ask` answers. */
  const check = (ask: () => Promise<PaymentPreview> | undefined) =>
    exclusive('check', async () => {
      setCurrent({ step: 'checking' });
      const preview = await ask();
      if (preview) setCurrent(stepFrom(preview));
    });

  const pay = (review: Review) =>
    exclusive('pay', async () => {
      const { people } = paykitService;
      if (!people) return;
      const answer = await people.pay(review);
      if (answer !== 'changed') return setCurrent({ step: 'done', answer });
      setCurrent({ step: 'checking' });
      setCurrent(stepFrom(await people.previewAgain(review), true));
    });

  switch (current.step) {
    case 'compose':
      return 'pubky' in target ? (
        <Compose name={nameOf(contacts, target.pubky)} onReview={(amount) => void check(() => paykitService.people?.previewContact(target.pubky, amount))} />
      ) : null;
    case 'checking':
      return <ActivityIndicator color={colors.seal} accessibilityLabel="Checking the payment" />;
    case 'warning':
      return (
        <View style={styles.body} testID="payment-warning">
          <Text>{confirmationText(current.warning)}</Text>
          <Button
            label="Go on to the review"
            variant="secondary"
            onPress={() => void check(() => paykitService.people?.confirmWarning(current.warning))}
            testID="payment-accept-warning"
          />
        </View>
      );
    case 'review':
      return (
        <PaymentReview
          review={current.review}
          name={nameOf(contacts, current.review.payee)}
          changed={current.changed && !paying}
          paying={paying}
          onPay={() => void pay(current.review)}
        />
      );
    case 'done':
      return (
        <View style={styles.body}>
          <Text variant="heading" accessibilityLiveRegion="polite" testID="payment-answer">
            {PAY_ANSWER_TEXT[current.answer]}
          </Text>
          <Button label="Close" onPress={onClose} testID="payment-close" />
        </View>
      );
  }
}

/** `changed` says that the preview takes the place of a review that no longer holds. */
function stepFrom(preview: PaymentPreview, changed = false): Step {
  switch (preview.step) {
    case 'review':
      return { step: 'review', review: preview.review, changed };
    case 'warning':
      return preview;
    case 'failed':
      return { step: 'done', answer: preview.failure };
  }
}

/** The amount for a payment without a request. Only USD₮, because only its payments show who made them. */
function Compose({ name, onReview }: { name: string; onReview: (amount: bigint) => void }) {
  const { balances } = useWalletBalances();
  const [amountText, setAmountText] = useState('');
  const parsed = parseTypedAmount(amountText, 'usdt');
  const amount = parsed.ok ? parsed.value : 0n;
  const problem = amount > 0n ? checkAffordable({ asset: 'usdt', amount, balances }) : undefined;

  return (
    <View style={styles.body}>
      <Text>Pay {name} in USD₮.</Text>
      <AmountField
        asset="usdt"
        text={amountText}
        onChangeText={setAmountText}
        balance={balances.usdt}
        onMax={() => balances.usdt !== undefined && setAmountText(formatUnits(balances.usdt, ASSETS.usdt.decimals))}
        error={parsed.ok ? problem?.message : AMOUNT_ERRORS[parsed.reason]}
      />
      <Text variant="secondary" color="graphite">
        A Bitcoin payment does not show who made it. To pay in Bitcoin, let them send you a request.
      </Text>
      <Button
        label="Review"
        onPress={() => {
          Keyboard.dismiss();
          onReview(amount);
        }}
        disabled={amount === 0n || !!problem}
        testID="pay-review"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.xl },
});
