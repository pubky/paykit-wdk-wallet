// Contacts tab: the people this wallet asks for payments and pays. Both sides
// must add each other before that works. Requests that wait for this user come first.
import { StyleSheet, View } from 'react-native';

import type { MainTabScreenProps } from '../../navigation/types';
import { usePeople } from '../../paykit/service';
import { Button, Divider, EmptyState, Row, Screen, Seal, Text, space } from '../../ui';
import { linkText, nameOf } from './contactText';
import { RECEIVED_REQUEST_TEXT, canBePaid } from './paymentText';
import { PubkyNeeded } from './PubkyNeeded';
import { RequestRow } from './RequestRow';

export function ContactsScreen({ navigation }: MainTabScreenProps<'Contacts'>) {
  const people = usePeople();

  if (!people) {
    return (
      <Screen scroll title="Contacts" edges={['top']} testID="contacts-screen">
        <PubkyNeeded onSetUp={() => navigation.navigate('PubkySetup')} />
      </Screen>
    );
  }

  const { contacts, receivedRequests } = people;
  const openRequests = receivedRequests.filter(canBePaid);

  return (
    <Screen scroll title="Contacts" edges={['top']} testID="contacts-screen">
      {openRequests.length > 0 ? (
        <View style={styles.requests}>
          <Text variant="heading">Requests for you</Text>
          {openRequests.map(({ id, payee, asset, amount, state, createdAtMs }) => (
            <RequestRow
              key={id}
              title={nameOf(contacts, payee)}
              status={state === 'open' ? 'Asks you for money.' : RECEIVED_REQUEST_TEXT[state]}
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
