import { sendFailureFor } from '../sendChecks';
import { inSpendingTurn, StillSendingError } from '../spendingQueue';

const settle = () => new Promise((resolve) => setImmediate(resolve));

it('runs one payment at a time on a chain, and does not hold up the other chain', async () => {
  const log: string[] = [];
  let finishFirst = () => {};
  const first = inSpendingTurn('bitcoin', async () => {
    log.push('first');
    await new Promise<void>((resolve) => (finishFirst = resolve));
    log.push('first done');
  });
  const second = inSpendingTurn('bitcoin', async () => void log.push('second'));
  await inSpendingTurn('ethereum', async () => void log.push('ethereum'));
  await settle();
  expect(log).toEqual(['first', 'ethereum']);
  finishFirst();
  await Promise.all([first, second]);
  expect(log).toEqual(['first', 'ethereum', 'first done', 'second']);
});

it('goes on after a payment that failed, and passes the failure on', async () => {
  const failed = inSpendingTurn('ethereum', async () => {
    throw new Error('refused');
  });
  const next = inSpendingTurn('ethereum', async () => 'sent');
  await expect(failed).rejects.toThrow('refused');
  expect(await next).toBe('sent');
});

it('gives up a payment that waited too long, never starts it, and keeps the turn of the one that runs', async () => {
  jest.useFakeTimers();
  try {
    let finishFirst = () => {};
    const first = inSpendingTurn('bitcoin', () => new Promise<void>((resolve) => (finishFirst = resolve)));
    const late = jest.fn(async () => {});
    const given = inSpendingTurn('bitcoin', late).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(30_000);
    const error = await given;
    expect(error).toBeInstanceOf(StillSendingError);
    expect(sendFailureFor(error, 'btc')).toEqual({
      outcome: 'not-sent',
      message: 'Nothing was sent, because another payment is still being sent. Try again in a minute.',
    });

    const next = jest.fn(async () => 'sent');
    const sent = inSpendingTurn('bitcoin', next);
    await jest.advanceTimersByTimeAsync(0);
    expect(next).not.toHaveBeenCalled();
    finishFirst();
    await first;
    expect(await sent).toBe('sent');
    expect(late).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});
