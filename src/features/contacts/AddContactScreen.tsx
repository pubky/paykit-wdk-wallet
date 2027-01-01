// Add a contact (modal): their pubky, typed, pasted or scanned, and a name for
// them that stays on this phone.
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { RootScreenProps } from '../../navigation/types';
import { paykitService, usePaykitStatus, usePeople } from '../../paykit/service';
import { Button, EmptyState, Input, SheetScreen, Text, space } from '../../ui';
import { addContactProblem, pubkyFrom, pubkyNeededText } from './contactText';

export function AddContactScreen({ navigation, route }: RootScreenProps<'AddContact'>) {
  const walletIsOpen = usePeople() !== undefined;
  const pubkyNeeded = pubkyNeededText(usePaykitStatus());
  const [pubkyText, setPubkyText] = useState(route.params?.pubky ?? '');
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string>();

  const changePubky = (text: string) => {
    setPubkyText(text);
    setProblem(undefined);
  };

  const onAdd = () => {
    const { people } = paykitService;
    if (!people) return;
    try {
      const pubky = pubkyFrom(pubkyText);
      const refused = addContactProblem(pubky ? people.addContact(pubky, name.trim()) : 'not-a-pubky');
      if (refused) setProblem(refused);
      else navigation.popTo('Main', { screen: 'Contacts' });
    } catch {
      setProblem("Couldn't save this contact. Check that this phone has free space, then try again.");
    }
  };

  return (
    <SheetScreen title="Add contact" onClose={() => navigation.goBack()} testID="add-contact-screen">
      {walletIsOpen ? (
        <View style={styles.body}>
          <Input
            label="Their pubky"
            value={pubkyText}
            onChangeText={changePubky}
            mono
            multiline
            blurOnSubmit
            returnKeyType="done"
            error={problem}
            accessory={
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Paste"
                onPress={async () => changePubky((await Clipboard.getStringAsync()).trim())}
                hitSlop={8}
                testID="contact-paste"
              >
                <Text variant="bodyStrong" color="seal">
                  Paste
                </Text>
              </Pressable>
            }
            testID="contact-pubky"
          />
          {/* Replaced, because the scanner opens this screen again with what it read. */}
          <Button label="Scan their pubky" variant="secondary" compact onPress={() => navigation.replace('ScanQr')} testID="contact-scan" />
          <Input label="Name" value={name} onChangeText={setName} autoCapitalize="words" maxLength={50} returnKeyType="done" testID="contact-name" />
          <Text color="graphite">They must add you too.</Text>
          <Button label="Add contact" onPress={onAdd} disabled={!pubkyText.trim() || !name.trim()} testID="contact-add" />
        </View>
      ) : (
        <EmptyState
          title={pubkyNeeded.title}
          action={{ label: pubkyNeeded.action, onPress: () => navigation.navigate('PubkySetup') }}
        />
      )}
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.l },
});
