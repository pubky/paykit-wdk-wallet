// You > Pubky: the wallet's pubky, how its connection is doing, and what the
// person can do about it. The setup screen shows it too, once there is
// something to follow.
import { useNavigation } from '@react-navigation/native';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';

import { paykitService, usePaykitStatus } from '../../paykit/service';
import { Button, KeyText, Text, colors, space } from '../../ui';
import { isPubkyProblem, needsSetupForm, pubkyStatusText } from './pubkyText';

function confirmSignOut() {
  Alert.alert(
    'Sign out of Pubky?',
    'This wallet disconnects from your pubky and deletes its Pubky data on this phone. Your money stays, and you can sign in again later.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void paykitService.signOut() },
    ],
  );
}

function confirmSignHere() {
  Alert.alert(
    'Sign with this phone?',
    'Only one app or device can sign for your pubky. The one that signs now will stop.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign with this phone', style: 'destructive', onPress: () => void paykitService.takeOverSigning() },
    ],
  );
}

export function PubkySection() {
  const navigation = useNavigation();
  const status = usePaykitStatus();
  const { state, publicKey } = status;
  const working = state === 'working';
  const openSetup = !publicKey && needsSetupForm(status);

  return (
    <View style={styles.root}>
      {publicKey ? <KeyText value={publicKey} testID="you-pubky" /> : null}
      <View style={styles.status} accessibilityLiveRegion="polite">
        {working ? <ActivityIndicator color={colors.seal} /> : null}
        <Text variant="secondary" color={isPubkyProblem(status) ? 'alert' : 'graphite'} style={styles.statusText} testID="pubky-status">
          {pubkyStatusText(status)}
        </Text>
      </View>

      {openSetup ? (
        <Button label="Set up Pubky" variant="secondary" compact onPress={() => navigation.navigate('PubkySetup')} testID="set-up-pubky" />
      ) : null}
      {state === 'failed' && !openSetup ? (
        <Button label="Try again" variant="secondary" compact onPress={() => void paykitService.retry()} testID="retry-pubky" />
      ) : null}
      {state === 'removed' ? (
        <Button label="Connect again" variant="secondary" compact onPress={() => void paykitService.retry()} testID="reconnect-pubky" />
      ) : null}
      {state === 'signer-elsewhere' ? (
        <Button label="Sign with this phone" variant="secondary" compact onPress={confirmSignHere} testID="sign-with-this-phone" />
      ) : null}
      {publicKey && !working ? (
        <Button label="Sign out of Pubky" variant="destructive" compact onPress={confirmSignOut} testID="sign-out-pubky" />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: space.m, alignItems: 'flex-start' },
  status: { flexDirection: 'row', alignItems: 'center', gap: space.s },
  statusText: { flexShrink: 1 },
});
