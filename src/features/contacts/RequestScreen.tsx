// Request (pushed): one request that you sent or received, how it stands, and
// what you can do about it.
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { RootScreenProps } from '../../navigation/types';
import { paykitService, usePeople } from '../../paykit/service';
import { AssetAmount, Button, DetailRow, Divider, EmptyState, KeyText, ProblemText, PushedScreen, Text, confirm, formatDateTime, space, useExclusive } from '../../ui';
import { nameOf } from './contactText';
import { DOUBT_SAVED_TEXT, RECEIVED_REQUEST_TEXT, SENT_REQUEST_TEXT, canBePaid, doubtProblem, separateBitcoinText } from './paymentText';

export function RequestScreen({ navigation, route }: RootScreenProps<'Request'>) {
  const { id, direction } = route.params;
  const people = usePeople();
  const sent = direction === 'sent' ? people?.sentRequests.find((request) => request.id === id) : undefined;
  const received = direction === 'received' ? people?.receivedRequests.find((request) => request.id === id) : undefined;
  const { running, exclusive } = useExclusive<'stop' | 'paid' | 'not-paid'>();
  const [problem, setProblem] = useState<string>();
  const [answerSaved, setAnswerSaved] = useState(false);

  const title = direction === 'sent' ? 'Your request' : 'Their request';
  const back = () => navigation.goBack();

  /** Runs `action`, and shows `failed` if it throws. */
  const stop = (action: () => Promise<void> | undefined, failed: string) =>
    exclusive('stop', async () => {
      setProblem(undefined);
      try {
        await action();
      } catch {
        setProblem(`${failed} It may have changed meanwhile. If not, check your connection and try again.`);
      }
    });

  const cancel = async () => {
    const message = 'They can no longer pay it then. A payment that is already on its way still counts.';
    if (!(await confirm('Cancel this request?', message, 'Yes, cancel it'))) return;
    await stop(() => paykitService.people?.cancelRequest(id), "Couldn't cancel this request.");
  };

  const reject = async () => {
    if (!(await confirm('Reject this request?', 'You cannot pay it then. They can send you a new one.', 'Reject'))) return;
    await stop(() => paykitService.people?.rejectRequest(id), "Couldn't reject this request.");
  };

  const resolveDoubt = (answer: 'paid' | 'not-paid') =>
    exclusive(answer, async () => {
      setProblem(undefined);
      setAnswerSaved(false);
      const result = await paykitService.people?.resolveDoubt(id, answer);
      if (result) setProblem(doubtProblem(result));
      setAnswerSaved(result === 'done');
    });

  const markPaid = async () => {
    const message = 'This wallet then shows the request as paid, and you cannot pay it here any more.';
    if (await confirm('Did you pay this?', message, 'I paid this')) await resolveDoubt('paid');
  };

  const markNotPaid = async () => {
    const message = 'Check with them first. If you are wrong and pay again, you may pay twice.';
    if (await confirm('Are you sure that you did not pay?', message, 'I did not pay this')) await resolveDoubt('not-paid');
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
  const separateBitcoin = sent && separateBitcoinText(sent);
  const personLabel = received ? 'Asked by' : sent?.state === 'paid' ? 'Paid by' : 'Asked';
  return (
    <PushedScreen title={title} onBack={back} testID="request-screen">
      <View style={styles.body}>
        <View style={styles.headline}>
          <AssetAmount value={request.amount} asset={request.asset} size="hero" />
          <Text testID="request-state">{'payer' in request ? SENT_REQUEST_TEXT[request.state] : RECEIVED_REQUEST_TEXT[request.state]}</Text>
          {separateBitcoin ? <Text color="graphite">{separateBitcoin}</Text> : null}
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

        <ProblemText testID="request-problem">{problem}</ProblemText>
        {sent?.state === 'waiting' ? (
          <Button label="Cancel request" variant="destructive" loading={running !== null} onPress={() => void cancel()} testID="request-cancel" />
        ) : null}
        {received && canBePaid(received) ? (
          <View style={styles.actions}>
            <Button label="Pay" disabled={running !== null} onPress={() => navigation.navigate('Pay', { requestId: id })} testID="request-pay" />
            {/* Paykit rejects no request that an earlier try has accepted. */}
            {received.state === 'open' ? (
              <Button label="Reject" variant="destructive" loading={running !== null} onPress={() => void reject()} testID="request-reject" />
            ) : null}
            {received.state === 'may-be-paid' ? (
              <>
                {answerSaved ? (
                  <Text color="graphite" accessibilityLiveRegion="polite" testID="request-answer-saved">
                    {DOUBT_SAVED_TEXT}
                  </Text>
                ) : null}
                <Button
                  label="I paid this"
                  variant="secondary"
                  loading={running === 'paid'}
                  disabled={running !== null}
                  onPress={() => void markPaid()}
                  testID="request-paid"
                />
                <Button
                  label="I did not pay this"
                  variant="secondary"
                  loading={running === 'not-paid'}
                  disabled={running !== null}
                  onPress={() => void markNotPaid()}
                  testID="request-not-paid"
                />
              </>
            ) : null}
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
