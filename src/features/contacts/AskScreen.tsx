// Ask (modal): send a contact a request for Bitcoin or USD₮.
import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { RootScreenProps } from '../../navigation/types';
import { paykitService, usePeople, type PaymentAsset } from '../../paykit/service';
import { Button, EmptyState, Input, SheetScreen, Text, space } from '../../ui';
import { parseTypedAmount } from '../../wallet';
import { AssetPicker } from '../wallet/AssetPicker';
import { AMOUNT_ERRORS, AmountField } from '../wallet/send/AmountField';

const LONGEST_NOTE = 100;

export function AskScreen({ navigation, route }: RootScreenProps<'Ask'>) {
  const payer = route.params.pubky;
  const contact = usePeople()?.contacts.find(({ pubky }) => pubky === payer);
  const [asset, setAsset] = useState<PaymentAsset>('btc');
  const [amountText, setAmountText] = useState('');
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** Stops a second tap before React renders again: it would send a second request. */
  const inFlight = useRef(false);

  const parsed = parseTypedAmount(amountText, asset);
  const amount = parsed.ok ? parsed.value : 0n;
  const close = () => navigation.goBack();

  const ask = async () => {
    const { people } = paykitService;
    if (!people || inFlight.current) return;
    inFlight.current = true;
    setAsking(true);
    setProblem(undefined);
    try {
      await people.ask({ payer, asset, amount, note: note.trim() });
      // The user may have closed this screen meanwhile.
      if (navigation.isFocused()) close();
    } catch {
      setProblem("Couldn't send this request. Check your connection, then try again.");
    } finally {
      inFlight.current = false;
      setAsking(false);
    }
  };

  return (
    <SheetScreen
      title={contact ? `Ask ${contact.name}` : 'Ask'}
      onClose={close}
      footer={contact ? <Button label="Ask" onPress={() => void ask()} loading={asking} disabled={amount === 0n} testID="ask-send" /> : undefined}
      testID="ask-screen"
    >
      {contact ? (
        <View style={styles.body} pointerEvents={asking ? 'none' : 'auto'}>
          <AssetPicker value={asset} onChange={setAsset} />
          <AmountField
            asset={asset}
            text={amountText}
            onChangeText={setAmountText}
            error={parsed.ok ? undefined : AMOUNT_ERRORS[parsed.reason]}
          />
          <Input
            label="Note (optional)"
            value={note}
            onChangeText={setNote}
            autoCapitalize="sentences"
            maxLength={LONGEST_NOTE}
            returnKeyType="done"
            hint="They see this with your request."
            testID="ask-note"
          />
          {problem ? (
            <Text color="alert" accessibilityLiveRegion="polite" testID="ask-problem">
              {problem}
            </Text>
          ) : null}
        </View>
      ) : (
        <EmptyState title="Contact not available" message="It was removed, or Pubky is not connected right now." />
      )}
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.xl },
});
