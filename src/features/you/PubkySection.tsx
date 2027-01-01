// You > Pubky: the wallet's pubky, how its connection is doing, and what the
// person can do about it. The setup screen shows it too, once there is
// something to follow.
import { useNavigation } from '@react-navigation/native';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { paykitService, usePaykitStatus, type PaykitStatus } from '../../paykit/service';
import { Button, KeyText, Text, colors, confirm, space } from '../../ui';
import { isPubkyProblem, needsSetupForm, pubkyStatusText } from './pubkyText';

async function signOut() {
  const confirmed = await confirm(
    'Sign out of Pubky?',
    'This saves an encrypted backup, then deletes your contacts and requests on this phone. Signing in again brings them back. Your money stays.',
    'Sign out',
  );
  if (!confirmed || (await paykitService.signOut())) return;
  const confirmedWithoutBackup = await confirm(
    "Couldn't save a backup",
    'If you sign out now, you lose what changed since your last backup. To keep it, cancel, check your connection and try again.',
    'Sign out anyway',
  );
  if (confirmedWithoutBackup) void paykitService.signOut({ withoutBackup: true });
}

async function signHere() {
  const confirmed = await confirm(
    'Sign with this phone?',
    'Only one app or device can sign for your pubky. The one that signs now will stop.',
    'Sign with this phone',
  );
  if (confirmed) void paykitService.takeOverSigning();
}

/** The button that gets the person on from here, if there is one. */
function nextStep(status: PaykitStatus, openSetup: () => void) {
  if (needsSetupForm(status)) return { label: 'Set up Pubky', onPress: openSetup, testID: 'set-up-pubky' };
  switch (status.state) {
    case 'failed':
      return { label: 'Try again', onPress: () => void paykitService.retry(), testID: 'retry-pubky' };
    case 'removed':
      return { label: 'Connect again', onPress: () => void paykitService.retry(), testID: 'reconnect-pubky' };
    case 'signer-elsewhere':
      return { label: 'Sign with this phone', onPress: () => void signHere(), testID: 'sign-with-this-phone' };
    default:
      return undefined;
  }
}

export function PubkySection() {
  const navigation = useNavigation();
  const status = usePaykitStatus();
  const { state, publicKey } = status;
  const working = state === 'working';
  const step = nextStep(status, () => navigation.navigate('PubkySetup'));

  return (
    <View style={styles.root}>
      {publicKey ? <KeyText value={publicKey} testID="you-pubky" /> : null}
      <View style={styles.status} accessibilityLiveRegion="polite">
        {working ? <ActivityIndicator color={colors.seal} /> : null}
        <Text variant="secondary" color={isPubkyProblem(status) ? 'alert' : 'graphite'} style={styles.statusText} testID="pubky-status">
          {pubkyStatusText(status)}
        </Text>
      </View>

      {step ? <Button {...step} variant="secondary" compact /> : null}
      {publicKey && !working ? (
        <Button label="Sign out of Pubky" variant="destructive" compact onPress={() => void signOut()} testID="sign-out-pubky" />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: space.m, alignItems: 'flex-start' },
  status: { flexDirection: 'row', alignItems: 'center', gap: space.s },
  statusText: { flexShrink: 1 },
});
