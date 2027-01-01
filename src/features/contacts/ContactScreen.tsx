// Contact (pushed): one person, their name on this phone and their pubky.
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { RootScreenProps } from '../../navigation/types';
import { paykitService, usePeople, type Contact } from '../../paykit/service';
import { Button, EmptyState, Input, KeyText, PushedScreen, Seal, Text, confirm, space } from '../../ui';
import { linkText, removeContactText } from './contactText';

export function ContactScreen({ navigation, route }: RootScreenProps<'Contact'>) {
  const contact = usePeople()?.contacts.find(({ pubky }) => pubky === route.params.pubky);
  const back = () => navigation.goBack();

  return (
    <PushedScreen title={contact?.name ?? 'Contact'} onBack={back} testID="contact-screen">
      {contact ? (
        <ContactDetails contact={contact} onRemoved={back} />
      ) : (
        <EmptyState
          title="Contact not available"
          message="It was removed, or Pubky is not connected right now."
          action={{ label: 'Back', onPress: back }}
        />
      )}
    </PushedScreen>
  );
}

function ContactDetails({ contact, onRemoved }: { contact: Contact; onRemoved: () => void }) {
  const { pubky, state } = contact;
  const [name, setName] = useState(contact.name);
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const waiting = linkText(state);
  const newName = name.trim();

  const rename = () => {
    setProblem(undefined);
    try {
      paykitService.people?.renameContact(pubky, newName);
    } catch {
      setProblem("Couldn't save the name. Check that this phone has free space, then try again.");
    }
  };

  const remove = async () => {
    const { title, message, action } = removeContactText(contact.name);
    if (!(await confirm(title, message, action))) return;
    const { people } = paykitService;
    if (!people) return;
    setProblem(undefined);
    setRemoving(true);
    try {
      await people.removeContact(pubky);
      onRemoved();
    } catch {
      setProblem("Couldn't remove this contact. Check your connection, then try again.");
      setRemoving(false);
    }
  };

  return (
    <View style={styles.body}>
      <View style={styles.person}>
        <Seal pubky={pubky} size={96} ring={state} />
        <KeyText value={pubky} testID="contact-key" />
        {waiting ? <Text color="graphite">{waiting}</Text> : null}
      </View>

      <View style={styles.name}>
        <Input label="Name" value={name} onChangeText={setName} autoCapitalize="words" maxLength={50} returnKeyType="done" testID="contact-name" />
        <Button
          label="Save name"
          variant="secondary"
          compact
          onPress={rename}
          disabled={!newName || newName === contact.name}
          testID="contact-rename"
        />
      </View>

      {problem ? (
        <Text color="alert" accessibilityLiveRegion="polite" testID="contact-problem">
          {problem}
        </Text>
      ) : null}
      <Button label="Remove contact" variant="destructive" compact loading={removing} onPress={() => void remove()} testID="contact-remove" />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.xl },
  person: { gap: space.m, alignItems: 'flex-start' },
  name: { gap: space.m },
});
