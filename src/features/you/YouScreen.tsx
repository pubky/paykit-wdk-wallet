// You tab. Sections, each in its own file next to this screen:
//   test funds        "Get test USD₮" and where the other test money comes from
//   pubky             the wallet's pubky: set up, connection, backup, sign out
//   recovery phrase   show the words, behind a confirmation
//   network details   the chains and WDK versions this build uses
import { StyleSheet } from 'react-native';

import { Screen, Text, space } from '../../ui';
import { NetworkDetailsSection } from './NetworkDetailsSection';
import { PubkySection } from './PubkySection';
import { RecoveryPhraseSection } from './RecoveryPhraseSection';
import { TestFundsSection } from './TestFundsSection';

export function YouScreen() {
  return (
    <Screen scroll title="You" edges={['top']} testID="you-screen">
      <Text variant="heading" style={styles.heading}>
        Test funds
      </Text>
      <TestFundsSection />

      <Text variant="heading" style={[styles.heading, styles.nextSection]}>
        Pubky
      </Text>
      <PubkySection />

      <Text variant="heading" style={[styles.heading, styles.nextSection]}>
        Recovery phrase
      </Text>
      <RecoveryPhraseSection />

      <Text variant="heading" style={[styles.heading, styles.nextSection]}>
        Network details
      </Text>
      <NetworkDetailsSection />
    </Screen>
  );
}

const styles = StyleSheet.create({
  heading: { marginBottom: space.s },
  nextSection: { marginTop: space.xl },
});
