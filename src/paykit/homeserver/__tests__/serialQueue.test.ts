import { createSerialQueue } from '../serialQueue';

it('starts a task only when the one before it is over', async () => {
  const inQueue = createSerialQueue();
  const events: string[] = [];
  let finishFirst = () => {};

  const first = inQueue(async () => {
    events.push('first starts');
    await new Promise<void>((resolve) => (finishFirst = resolve));
    events.push('first ends');
    return 1;
  });
  const second = inQueue(async () => {
    events.push('second starts');
    return 2;
  });

  await new Promise(process.nextTick);
  expect(events).toEqual(['first starts']);

  finishFirst();
  expect(await Promise.all([first, second])).toEqual([1, 2]);
  expect(events).toEqual(['first starts', 'first ends', 'second starts']);
});

it('goes on after a task that failed', async () => {
  const inQueue = createSerialQueue();
  const rejected = inQueue(async () => {
    throw new Error('rejected');
  });
  const thrown = inQueue(() => {
    throw new Error('thrown');
  });
  const last = inQueue(async () => 'done');

  await expect(rejected).rejects.toThrow('rejected');
  await expect(thrown).rejects.toThrow('thrown');
  await expect(last).resolves.toBe('done');
});
