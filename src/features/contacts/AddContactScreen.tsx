// Add a contact (modal): their pubky, typed, pasted or scanned, and a name for
// them that stays on this phone.
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { RootScreenProps } from '../../navigation/types';
import { paykitService, usePeople } from '../../paykit/service';
import { Button, Input, PasteButton, SheetScreen, Text, space } from '../../ui';
import { pubkyFrom } from '../../wallet';
import { ContactNameField } from './ContactNameField';
import { addContactProblem } from './contactText';
import { PubkyNeeded } from './PubkyNeeded';

export function AddContactScreen({ navigation, route }: RootScreenProps<'AddContact'>) {
  const walletIsOpen = usePeople() !== undefined;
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
            accessory={<PasteButton onPaste={changePubky} testID="contact-paste" />}
            testID="contact-pubky"
          />
          {/* Replaced, because the scanner opens this screen again with what it read. */}
          <Button label="Scan their pubky" variant="secondary" compact onPress={() => navigation.replace('ScanQr')} testID="contact-scan" />
          <ContactNameField value={name} onChangeText={setName} />
          <Text color="graphite">They must add you too.</Text>
          <Button label="Add contact" onPress={onAdd} disabled={!pubkyText.trim() || !name.trim()} testID="contact-add" />
        </View>
      ) : (
        <PubkyNeeded onSetUp={() => navigation.navigate('PubkySetup')} />
      )}
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.l },
});
