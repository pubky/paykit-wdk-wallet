// Onboarding, second step: create a new wallet, restore one from a phrase, or keep the
// wallet already on this device.
//
// A wallet can already be here for two reasons: an onboarding that was not
// finished, or an earlier install of this app (iOS keeps Keychain items, so
// WDK's seed survives an uninstall). It may hold funds either way, so
// replacing it asks first.
//
// Dev builds can restore the git-ignored demo phrase (src/config/demo.ts)
// without it ever being put on screen.
//
// Paste reads the phrase from the clipboard and then empties the clipboard
// (the app's rule: a phrase never stays where other apps, or clipboard
// sync, can read it), and says so under the field. While the field holds
// any words, screenshots and the app-switcher snapshot are blocked
// (useScreenCaptureBlock).
//
// "Create" continues to BackupPhrase (write the new phrase down). A wallet
// that is about to be replaced can show its phrase first, so its funds are
// not lost by accident.
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';

import { demoPrefill } from '../../config/demo';
import type { OnboardingScreenProps } from '../../navigation/types';
import { paykitService } from '../../paykit/service';
import { Button, Divider, Input, Screen, Text, space, useScreenCaptureBlock } from '../../ui';
import { normalizeMnemonic, recoveryPhraseProblem, useWalletLifecycle } from '../../wallet';
import { RecoveryPhraseSection } from '../you/RecoveryPhraseSection';

/** "7 of 12 words", or a hint when the words do not form a phrase. */
function phraseHint(text: string): string | undefined {
  const count = normalizeMnemonic(text).split(' ').filter(Boolean).length;
  if (count === 0) return undefined;
  if (count === 12 || count === 24) return recoveryPhraseProblem(text) ?? `${count} words. Looks right.`;
  return `${count} of ${count > 12 ? 24 : 12} words`;
}

/** Ask before deleting the wallet on this device. Resolves true to go ahead. */
function confirmReplace(): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(
      'Replace the wallet on this device?',
      'The wallet on this device will be deleted. You can only get its funds and its pubky back with its recovery phrase.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Replace', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}

export function CreateOrRestoreScreen({ navigation }: OnboardingScreenProps<'CreateOrRestore'>) {
  const wallet = useWalletLifecycle();
  // The demo phrase is used directly and never shown, so it cannot end up in
  // a screenshot or the app-switcher snapshot.
  const [useDemoPhrase, setUseDemoPhrase] = useState(demoPrefill.mnemonic !== undefined);
  const [typedPhrase, setTypedPhrase] = useState('');
  const [clipboardCleared, setClipboardCleared] = useState(false);
  useScreenCaptureBlock(typedPhrase.trim().length > 0);

  const pastePhrase = async () => {
    const pasted = (await Clipboard.getStringAsync()) ?? '';
    setTypedPhrase(pasted);
    // Anything shaped like a phrase leaves the clipboard, typos included.
    const words = normalizeMnemonic(pasted).split(' ').filter(Boolean).length;
    if (words >= 12) {
      await Clipboard.setStringAsync('');
      setClipboardCleared(true);
    }
  };
  const [busy, setBusy] = useState<'create' | 'restore' | null>(null);
  const [error, setError] = useState<string>();

  const hasWallet = wallet.status === 'ready';
  const phrase = useDemoPhrase ? (demoPrefill.mnemonic ?? '') : typedPhrase;

  const onCreate = async () => {
    setBusy('create');
    setError(undefined);
    try {
      await wallet.createWallet();
      navigation.navigate('BackupPhrase');
    } catch {
      setError("Couldn't create the wallet. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const onRestore = async () => {
    if (hasWallet && !(await confirmReplace())) return;
    setBusy('restore');
    setError(undefined);
    try {
      await wallet.restoreWallet(phrase, () => paykitService.forgetIdentity());
      navigation.navigate('Ready');
    } catch {
      // The button is off for a bad phrase, so this is a failure on the phone.
      setError("Couldn't restore the wallet. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen scroll title="Your wallet">
      <View style={styles.section}>
        {hasWallet ? (
          <>
            <Text color="graphite">
              This device already has a wallet, from an unfinished setup or an earlier install of this app.
            </Text>
            <Button label="Continue with this wallet" onPress={() => navigation.navigate('Ready')} testID="continue-wallet" />
            <RecoveryPhraseSection />
          </>
        ) : (
          <>
            <Text color="graphite">One recovery phrase holds your Bitcoin and Ethereum keys and your pubky.</Text>
            <Button
              label="Create a new wallet"
              onPress={onCreate}
              loading={busy === 'create'}
              disabled={busy !== null}
              testID="create-wallet"
            />
          </>
        )}
      </View>
      <Divider style={styles.divider} />
      <View style={styles.section}>
        <Text variant="heading">Restore from a recovery phrase</Text>
        {useDemoPhrase ? (
          <>
            <Text color="graphite" testID="demo-phrase-note">
              Dev build: restores this device’s demo phrase from demo.local.ts. It is not shown on screen.
            </Text>
            <Button label="Type a different phrase" variant="secondary" compact onPress={() => setUseDemoPhrase(false)} />
            {error ? <Text color="alert">{error}</Text> : null}
          </>
        ) : (
          <Input
            label="Recovery phrase"
            value={typedPhrase}
            onChangeText={setTypedPhrase}
            placeholder="12 or 24 words"
            multiline
            secret
            error={error}
            hint={
              [phraseHint(typedPhrase), clipboardCleared ? 'Removed from the clipboard.' : undefined]
                .filter(Boolean)
                .join(' ') || undefined
            }
            accessory={
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Paste"
                hitSlop={8}
                onPress={() => void pastePhrase()}
                testID="paste-phrase"
              >
                <Text variant="bodyStrong" color="seal">
                  Paste
                </Text>
              </Pressable>
            }
            testID="restore-phrase"
          />
        )}
        <Button
          label={hasWallet ? 'Replace with this phrase' : 'Restore'}
          variant="secondary"
          onPress={onRestore}
          loading={busy === 'restore'}
          disabled={busy !== null || recoveryPhraseProblem(phrase) !== undefined}
          testID="restore-wallet"
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  section: { gap: space.l },
  divider: { marginVertical: space.xl },
});
