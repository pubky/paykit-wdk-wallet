// Contact (pushed): one person, their pubky, the requests and
// payments between you, and their name on this phone.
import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import type { RootScreenProps } from '../../navigation/types';
import { paykitService, usePeople, type Contact, type PeopleSnapshot } from '../../paykit/service';
import { Button, Divider, EmptyState, KeyText, ProblemText, PushedScreen, Seal, Text, confirm, space } from '../../ui';
import { ContactNameField } from './ContactNameField';
import { linkText, removeContactText } from './contactText';
import { historyWith } from './paymentText';
import { RequestRow } from './RequestRow';

export function ContactScreen({ navigation, route }: RootScreenProps<'Contact'>) {
  const { pubky } = route.params;
  const people = usePeople();
  const contact = people?.contacts.find((candidate) => candidate.pubky === pubky);
  const history = people ? historyWith(people, pubky) : [];
  const back = () => navigation.goBack();

  return (
    <PushedScreen title={contact?.name ?? 'Contact'} onBack={back} testID="contact-screen">
      {people && contact ? (
        <ContactDetails contact={contact} snapshot={people} onRemoved={() => navigation.isFocused() && back()}>
          <View style={styles.actions}>
            <Button label="Ask for money" variant="secondary" onPress={() => navigation.navigate('Ask', { pubky })} style={styles.action} testID="contact-ask" />
            <Button label="Pay" onPress={() => navigation.navigate('Pay', { pubky })} style={styles.action} testID="contact-pay" />
          </View>
          {history.length > 0 ? (
            <View>
              <Text variant="heading">Requests and payments</Text>
              {history.map(({ id, direction, ...item }, index) => (
                <View key={id}>
                  {index > 0 ? <Divider /> : null}
                  <RequestRow
                    {...item}
                    onPress={direction && (() => navigation.navigate('Request', { id, direction }))}
                    testID={`history-${id}`}
                  />
                </View>
              ))}
            </View>
          ) : null}
        </ContactDetails>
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

/** `children` go between the person and their name. */
function ContactDetails({
  contact,
  snapshot,
  onRemoved,
  children,
}: {
  contact: Contact;
  snapshot: PeopleSnapshot;
  onRemoved: () => void;
  children: ReactNode;
}) {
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
    const { title, message, action } = removeContactText(contact, snapshot);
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

      {children}

      <View style={styles.name}>
        <ContactNameField value={name} onChangeText={setName} />
        <Button
          label="Save name"
          variant="secondary"
          compact
          onPress={rename}
          disabled={!newName || newName === contact.name}
          testID="contact-rename"
        />
      </View>

      <ProblemText testID="contact-problem">{problem}</ProblemText>
      <Button label="Remove contact" variant="destructive" compact loading={removing} onPress={() => void remove()} testID="contact-remove" />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.xl },
  person: { gap: space.m, alignItems: 'flex-start' },
  actions: { flexDirection: 'row', gap: space.s },
  action: { flex: 1 },
  name: { gap: space.m },
});
