import { inSpendingTurn } from '../spendingQueue';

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
