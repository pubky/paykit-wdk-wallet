// Onboarding, first step: what this app is. It names the SDK because this
// app exists to show it (docs/DESIGN.md, "Writing").
import { StyleSheet, View } from 'react-native';

import type { OnboardingScreenProps } from '../../navigation/types';
import { Button, Screen, Text, space } from '../../ui';

export function WelcomeScreen({ navigation }: OnboardingScreenProps<'Welcome'>) {
  return (
    <Screen scroll footer={<Button label="Get started" onPress={() => navigation.navigate('CreateOrRestore')} testID="welcome-start" />}>
      <View style={styles.body}>
        <Text variant="title">A testnet wallet for Bitcoin and USD₮.</Text>
        <Text>Your keys stay on this phone, and one recovery phrase brings the wallet back if you lose it.</Text>
        <Text color="graphite">
          This reference app shows Tether WDK in React Native. WDK creates your keys, reads your balances and signs what you send.
        </Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.xl, paddingTop: space.xxl },
});
