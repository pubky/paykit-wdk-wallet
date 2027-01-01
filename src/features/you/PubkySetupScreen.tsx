// Set up Pubky (pushed from the You tab): make the wallet's pubky with an
// invite code, or sign in to the account it already has.
//
// paykitService does the work and keeps the progress, so leaving this screen
// does not stop it. Once the account exists, setup goes on without the code,
// also after a restart.
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { RootScreenProps } from '../../navigation/types';
import { paykitService, usePaykitStatus } from '../../paykit/service';
import { Button, Input, PushedScreen, Text, space } from '../../ui';
import { PubkySection } from './PubkySection';
import { pubkyStatusText } from './pubkyText';

export function PubkySetupScreen({ navigation }: RootScreenProps<'PubkySetup'>) {
  const status = usePaykitStatus();
  // Kept here, not in the form, so that a refused code can be corrected.
  const [code, setCode] = useState('');
  const showForm = !status.publicKey && status.state !== 'working';

  return (
    <PushedScreen
      title="Set up Pubky"
      onBack={() => navigation.goBack()}
      footer={status.state === 'ready' ? <Button label="Done" onPress={() => navigation.goBack()} testID="pubky-setup-done" /> : undefined}
      testID="pubky-setup"
    >
      <View style={styles.body}>
        <Text color="graphite">
          A pubky is a public key that people can know you by. Yours comes from this wallet’s recovery phrase, so the same words
          bring it back.
        </Text>
        {showForm ? (
          <>
            <Input
              label="Invite code"
              value={code}
              onChangeText={setCode}
              placeholder="XXXX-XXXX-XXXX"
              autoCapitalize="characters"
              secret
              hint="A new pubky needs an invite code. Each code works once."
              testID="invite-code"
            />
            {status.state === 'failed' ? (
              <Text color="alert" accessibilityLiveRegion="polite" testID="pubky-setup-error">
                {pubkyStatusText(status)}
              </Text>
            ) : null}
            <Button
              label="Create my pubky"
              onPress={() => void paykitService.setUp({ code: code.trim() })}
              disabled={!code.trim()}
              testID="create-pubky"
            />
            <Button
              label="I already have an account"
              variant="secondary"
              onPress={() => void paykitService.setUp({ signIn: true })}
              testID="sign-in-pubky"
            />
          </>
        ) : (
          <PubkySection />
        )}
        {status.state === 'working' ? (
          <Text variant="caption" color="graphite">
            This can take a minute. You can leave this screen while it runs.
          </Text>
        ) : null}
      </View>
    </PushedScreen>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.l },
});
