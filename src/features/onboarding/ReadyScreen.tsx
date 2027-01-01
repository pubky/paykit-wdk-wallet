// Onboarding, last step: the wallet is ready.
//
// Finishing sets the onboarding flag, and this is the only place that does;
// the root navigator then swaps the onboarding stack for the tabs.
import { StyleSheet, View } from 'react-native';

import type { OnboardingScreenProps } from '../../navigation/types';
import { useOnboardingComplete } from '../../settings/appSettings';
import { Button, Screen, Text, space } from '../../ui';

export function ReadyScreen(_props: OnboardingScreenProps<'Ready'>) {
  const [, setOnboarded] = useOnboardingComplete();

  return (
    <Screen scroll footer={<Button label="Go to wallet" onPress={() => setOnboarded(true)} testID="go-to-wallet" />}>
      <View style={styles.body}>
        <Text variant="title">You’re ready</Text>
        <Text color="graphite">Your wallet can hold test bitcoin and test USD₮. To get some, open You &gt; Test funds.</Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.xl, paddingTop: space.xxl },
});
