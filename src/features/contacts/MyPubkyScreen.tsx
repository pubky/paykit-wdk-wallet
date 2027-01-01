// My pubky (modal): what another person needs to add this wallet. The QR code
// and the shared text are the plain pubky, which other apps can read too.
import { Share, StyleSheet } from 'react-native';

import type { RootScreenProps } from '../../navigation/types';
import { usePaykitStatus } from '../../paykit/service';
import { Button, Card, KeyText, QrCode, Seal, SheetScreen, Text, space } from '../../ui';

export function MyPubkyScreen({ navigation }: RootScreenProps<'MyPubky'>) {
  const { publicKey } = usePaykitStatus();

  return (
    <SheetScreen title="My pubky" onClose={() => navigation.goBack()} testID="my-pubky-screen">
      {publicKey ? (
        <Card style={styles.card}>
          <Seal pubky={publicKey} />
          <QrCode value={publicKey} size={208} />
          <KeyText value={publicKey} testID="my-pubky-key" />
          <Button label="Share" variant="secondary" compact onPress={() => void Share.share({ message: publicKey })} style={styles.share} testID="my-pubky-share" />
          <Text variant="caption" color="graphite" style={styles.note}>
            Let the other person scan this, or send it to them. Add them too.
          </Text>
        </Card>
      ) : (
        <Text color="graphite">This wallet has no pubky yet.</Text>
      )}
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  card: { alignItems: 'center', gap: space.l },
  share: { alignSelf: 'center' },
  note: { textAlign: 'center' },
});
