// Request (pushed): one request that you sent or received, how it stands, and
// what you can do about it.
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { RootScreenProps } from '../../navigation/types';
import { paykitService, usePeople, type SentRequest } from '../../paykit/service';
import { AssetAmount, Button, DetailRow, Divider, EmptyState, KeyText, PushedScreen, Text, confirm, formatDateTime, space } from '../../ui';
import { nameOf } from './contactText';
import { RECEIVED_REQUEST_TEXT, SENT_REQUEST_TEXT } from './paymentText';

/** The states of a sent request in which its money has arrived. */
const MONEY_IS_HERE: SentRequest['state'][] = ['paid', 'not-confirmed', 'paid-too-late'];

export function RequestScreen({ navigation, route }: RootScreenProps<'Request'>) {
  const { id, direction } = route.params;
  const people = usePeople();
  const sent = direction === 'sent' ? people?.sentRequests.find((request) => request.id === id) : undefined;
  const received = direction === 'received' ? people?.receivedRequests.find((request) => request.id === id) : undefined;
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState<string>();

  const title = direction === 'sent' ? 'Your request' : 'Their request';
  const back = () => navigation.goBack();

  /** Runs `action`, and shows `failed` if it throws. */
  const stop = async (action: () => Promise<void> | undefined, failed: string) => {
    setProblem(undefined);
    setStopping(true);
    try {
      await action();
    } catch {
      setProblem(`${failed} It may have changed meanwhile. If not, check your connection and try again.`);
    }
    setStopping(false);
  };

  const cancel = async () => {
    const message = 'They can no longer pay it then. A payment that is already on its way still counts.';
    if (!(await confirm('Cancel this request?', message, 'Yes, cancel it'))) return;
    await stop(() => paykitService.people?.cancelRequest(id), "Couldn't cancel this request.");
  };

  const reject = async () => {
    if (!(await confirm('Reject this request?', 'You cannot pay it then. They can send you a new one.', 'Reject'))) return;
    await stop(() => paykitService.people?.rejectRequest(id), "Couldn't reject this request.");
  };

  const request = sent ?? received;
  if (!people || !request) {
    return (
      <PushedScreen title={title} onBack={back} testID="request-screen">
        <EmptyState title="Request not available" message="Pubky is not connected right now, or is still loading." action={{ label: 'Back', onPress: back }} />
      </PushedScreen>
    );
  }

  const person = 'payer' in request ? request.payer : request.payee;
  const personLabel = received ? 'Asked by' : sent?.state === 'paid' ? 'Paid by' : 'Asked';
  return (
    <PushedScreen title={title} onBack={back} testID="request-screen">
      <View style={styles.body}>
        <View style={styles.headline}>
          <AssetAmount value={request.amount} asset={request.asset} size="hero" />
          <Text testID="request-state">{'payer' in request ? SENT_REQUEST_TEXT[request.state] : RECEIVED_REQUEST_TEXT[request.state]}</Text>
          {sent?.asset === 'btc' && MONEY_IS_HERE.includes(sent.state) ? (
            <Text color="graphite">This Bitcoin is on its own address. This wallet does not show it in the balance yet.</Text>
          ) : null}
        </View>

        <View>
          <DetailRow
            label={personLabel}
            value={
              <>
                <Text>{nameOf(people.contacts, person)}</Text>
                <KeyText value={person} small />
              </>
            }
          />
          {request.note ? (
            <>
              <Divider />
              <DetailRow label="Note" value={request.note} testID="request-note" />
            </>
          ) : null}
          {request.stopReason ? (
            <>
              <Divider />
              <DetailRow label="Their reason" value={request.stopReason} />
            </>
          ) : null}
          <Divider />
          <DetailRow label="Asked on" value={formatDateTime(request.createdAtMs)} />
        </View>

        {problem ? (
          <Text color="alert" accessibilityLiveRegion="polite" testID="request-problem">
            {problem}
          </Text>
        ) : null}
        {sent?.state === 'waiting' ? (
          <Button label="Cancel request" variant="destructive" loading={stopping} onPress={() => void cancel()} testID="request-cancel" />
        ) : null}
        {received?.state === 'open' ? (
          <View style={styles.actions}>
            <Button label="Pay" disabled={stopping} onPress={() => navigation.navigate('Pay', { requestId: id })} testID="request-pay" />
            <Button label="Reject" variant="destructive" loading={stopping} onPress={() => void reject()} testID="request-reject" />
          </View>
        ) : null}
      </View>
    </PushedScreen>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.xl },
  headline: { gap: space.s },
  actions: { gap: space.s },
});
