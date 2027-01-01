// You > Pubky: the wallet's pubky, how its connection is doing, and what the
// person can do about it. The setup screen shows it too, once there is
// something to follow.
import { useNavigation } from '@react-navigation/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { paykitService, useBackupStatus, usePaykitStatus, type PaykitStatus } from '../../paykit/service';
import { Button, KeyText, ProblemText, Text, colors, confirm, space, useExclusive } from '../../ui';
import { backupText, isPubkyProblem, needsSetupForm, pubkyStatusText, takeBackProblem } from './pubkyText';

async function signOut() {
  if (await paykitService.signOut()) return;
  const confirmed = await confirm(
    "Couldn't save a backup",
    'If you sign out now, you lose what changed since your last backup. To keep it, cancel, and try again once Pubky is connected.',
    'Sign out anyway',
  );
  if (confirmed) await paykitService.signOut({ withoutBackup: true });
}

function confirmSignOut(): Promise<boolean> {
  return confirm(
    'Sign out of Pubky?',
    'This saves an encrypted backup, then deletes your contacts and requests from this phone. Signing in again brings them back, also on another phone with the same recovery phrase. Your money stays.',
    'Sign out',
  );
}

function confirmUseThisPhone(): Promise<boolean> {
  return confirm(
    'Use this phone?',
    'This phone goes on from your newest backup, and the other copy of this wallet pauses. Anything newer there may be missing here.',
    'Use this phone',
  );
}

async function startOver() {
  const confirmed = await confirm(
    'Start over without your backup?',
    'You may lose your contacts, your requests and the record of who you paid, and a new backup replaces the old one. Your money stays.',
    'Start over',
  );
  if (confirmed) void paykitService.retry();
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
      if (status.failure === 'backup-unusable') {
        return { label: 'Start over', onPress: () => void startOver(), testID: 'start-over-pubky' };
      }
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
  const paused = state === 'stopped' && status.reason === 'other-device';
  const { running, exclusive } = useExclusive<'sign-out' | 'use-this-phone'>();
  const [problem, setProblem] = useState<string>();
  const step = nextStep(status, () => navigation.navigate('PubkySetup'));

  const onUseThisPhone = async () => {
    if (!(await confirmUseThisPhone())) return;
    await exclusive('use-this-phone', async () => {
      setProblem(undefined);
      const failure = await paykitService.useThisPhone();
      if (failure) setProblem(takeBackProblem(failure));
    });
  };

  const onSignOut = async () => {
    // The last backup can take a while.
    if (await confirmSignOut()) await exclusive('sign-out', signOut);
  };

  return (
    <View style={styles.root}>
      {publicKey ? <KeyText value={publicKey} testID="you-pubky" /> : null}
      <View style={styles.status} accessibilityLiveRegion="polite">
        {working ? <ActivityIndicator color={colors.seal} /> : null}
        <Text variant="secondary" color={isPubkyProblem(status) ? 'alert' : 'graphite'} style={styles.statusText} testID="pubky-status">
          {pubkyStatusText(status)}
        </Text>
      </View>
      {state === 'ready' ? <BackupLine /> : null}

      {paused ? (
        <>
          <ProblemText testID="use-this-phone-problem">{problem}</ProblemText>
          <Button
            label="Use this phone"
            variant="secondary"
            compact
            disabled={running !== null}
            onPress={() => void onUseThisPhone()}
            testID="use-this-phone"
          />
        </>
      ) : null}
      {step ? <Button {...step} variant="secondary" compact /> : null}
      {publicKey && !working ? (
        <Button
          label="Sign out of Pubky"
          variant="destructive"
          compact
          loading={running === 'sign-out'}
          disabled={running !== null}
          onPress={() => void onSignOut()}
          testID="sign-out-pubky"
        />
      ) : null}
    </View>
  );
}

function BackupLine() {
  const backup = useBackupStatus();
  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <Text variant="caption" color="graphite" testID="pubky-backup">
      {backupText(backup, nowMs)}
    </Text>
  );
}

const styles = StyleSheet.create({
  root: { gap: space.m, alignItems: 'flex-start' },
  status: { flexDirection: 'row', alignItems: 'center', gap: space.s },
  statusText: { flexShrink: 1 },
});
