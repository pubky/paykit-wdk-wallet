// Contacts tab: the people this wallet asks for payments and pays. Both sides
// must add each other before that works. Requests that wait for this user come first.
import { StyleSheet, View } from 'react-native';

import type { MainTabScreenProps } from '../../navigation/types';
import { usePaykitStatus, usePeople } from '../../paykit/service';
import { Button, Divider, EmptyState, Row, Screen, Seal, Text, space } from '../../ui';
import { linkText, nameOf, pubkyNeededText } from './contactText';
import { RequestRow } from './RequestRow';

export function ContactsScreen({ navigation }: MainTabScreenProps<'Contacts'>) {
  const people = usePeople();
  const pubkyNeeded = pubkyNeededText(usePaykitStatus());

  if (!people) {
    return (
      <Screen scroll title="Contacts" edges={['top']} testID="contacts-screen">
        <EmptyState
          title={pubkyNeeded.title}
          action={{ label: pubkyNeeded.action, onPress: () => navigation.navigate('PubkySetup') }}
        />
      </Screen>
    );
  }

  const { contacts, receivedRequests } = people;
  const openRequests = receivedRequests.filter(({ state }) => state === 'open');

  return (
    <Screen scroll title="Contacts" edges={['top']} testID="contacts-screen">
      {openRequests.length > 0 ? (
        <View style={styles.requests}>
          <Text variant="heading">Requests for you</Text>
          {openRequests.map(({ id, payee, asset, amount, createdAtMs }) => (
            <RequestRow
              key={id}
              title={nameOf(contacts, payee)}
              status="Asks you for money."
              asset={asset}
              amount={amount}
              atMs={createdAtMs}
              onPress={() => navigation.navigate('Request', { id, direction: 'received' })}
              testID={`open-request-${id}`}
            />
          ))}
        </View>
      ) : null}

      <View style={styles.actions}>
        <Button label="Add contact" onPress={() => navigation.navigate('AddContact')} style={styles.action} testID="add-contact" />
        <Button label="My pubky" variant="secondary" onPress={() => navigation.navigate('MyPubky')} style={styles.action} testID="my-pubky" />
      </View>

      {contacts.length === 0 ? (
        <EmptyState title="No contacts yet" message="Add someone with their pubky, and show them yours so that they can add you." />
      ) : (
        contacts.map(({ pubky, name, state }, index) => (
          <View key={pubky}>
            {index > 0 ? <Divider /> : null}
            <Row
              title={name}
              subtitle={linkText(state)}
              leading={<Seal pubky={pubky} ring={state} />}
              onPress={() => navigation.navigate('Contact', { pubky })}
              testID={`contact-${pubky}`}
            />
          </View>
        ))
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  requests: { marginBottom: space.xl },
  actions: { flexDirection: 'row', gap: space.s, marginBottom: space.l },
  action: { flex: 1 },
});
