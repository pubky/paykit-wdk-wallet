import { FeedWake, PaymentStage, StorageError, WalletError } from '@synonymdev/react-native-paykit';

import { HostLoop, type FeedState } from '../hostLoop';
import { failure, FakeWallet, report } from './fakeWallet';

/** Lets every promise that is ready go on, without moving the clock. */
const settle = () => jest.advanceTimersByTimeAsync(0);

function setUp() {
  const wallet = new FakeWallet();
  const states: FeedState[] = [];
  const loop = new HostLoop(wallet, (state) => states.push(state));
  return { wallet, states, loop };
}

async function setUpWaiting() {
  const all = setUp();
  all.loop.start();
  await settle();
  all.wallet.calls.length = 0;
  return all;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('reading', () => {
  it('flushes at the start, reads, flushes the news and waits', async () => {
    const { wallet, states, loop } = setUp();
    loop.start();
    await settle();
    expect(wallet.calls).toEqual(['flush', 'receive', 'resumePayments', 'flush', 'feedWait']);
    expect(wallet.feedWait).toHaveBeenCalledWith(60, { signal: expect.anything() });
    expect(states).toEqual(['online']);
  });

  it('reads on while there is more, and flushes once at the end', async () => {
    const { wallet, loop } = await setUpWaiting();
    wallet.reads.push(report({ sequence: 2n, more: true }), report({ sequence: 3n, more: true }), report({ sequence: 4n }));
    wallet.wake(FeedWake.Ready);
    await settle();
    expect(wallet.calls).toEqual(['receive', 'receive', 'receive', 'flush', 'feedWait']);
    loop.stop();
  });

  it('does not read on after a stop, and says so until a read goes well', async () => {
    const { wallet, states } = await setUpWaiting();
    wallet.reads.push(report({ more: true, stopped: true }));
    wallet.wake(FeedWake.Ready);
    await settle();
    expect(wallet.calls).toEqual(['receive', 'feedWait']);

    wallet.wake(FeedWake.ReadLater);
    await settle();
    expect(states).toEqual(['online', 'account-problem', 'online']);
  });

  it.each([{ sequence: 2n }, { generation: 2n }])('flushes when the position moved to %p', async (position) => {
    const { wallet } = await setUpWaiting();
    wallet.reads.push(report(position));
    wallet.wake(FeedWake.Ready);
    await settle();
    expect(wallet.calls).toEqual(['receive', 'flush', 'feedWait']);
  });

  it('does not wait for a slow flush', async () => {
    const { wallet, loop } = setUp();
    wallet.flush.mockReturnValue(new Promise(() => {}));
    loop.start();
    await settle();
    expect(wallet.isWaiting).toBe(true);
  });
});

describe('after a wait', () => {
  it.each([
    ['Ready', FeedWake.Ready],
    ['ReadNow', FeedWake.ReadNow],
    ['ReadLater', FeedWake.ReadLater],
    ['Other', FeedWake.Other],
  ])('%s reads', async (_name, wake) => {
    const { wallet } = await setUpWaiting();
    wallet.wake(wake);
    await settle();
    expect(wallet.calls).toEqual(['receive', 'feedWait']);
  });

  it('Quiet waits again', async () => {
    const { wallet } = await setUpWaiting();
    wallet.wake(FeedWake.Quiet);
    await settle();
    expect(wallet.calls).toEqual(['feedWait']);
  });
});

describe('open payments', () => {
  const SECOND = 1_000;

  /** Lets each feed wait end without news after 10 seconds, and answers after how many seconds the loop resumed. */
  async function quietSeconds(wallet: FakeWallet, seconds: number) {
    const resumedAt: number[] = [];
    for (let second = 10; second <= seconds; second += 10) {
      const before = wallet.count('resumePayments');
      await jest.advanceTimersByTimeAsync(10 * SECOND);
      wallet.wake(FeedWake.Quiet);
      await settle();
      if (wallet.count('resumePayments') > before) resumedAt.push(second);
    }
    return resumedAt;
  }

  it('are resumed before the flush, which waits for that', async () => {
    const { wallet, loop } = setUp();
    let finish = (_: never[]) => {};
    wallet.resumePayments.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    loop.start();
    await settle();
    expect(wallet.calls).toEqual(['flush', 'receive']);
    finish([]);
    await settle();
    expect(wallet.calls).toEqual(['flush', 'receive', 'flush', 'feedWait']);
  });

  it('are resumed at the start only after a read that did not stop', async () => {
    const { wallet, loop } = setUp();
    wallet.stages = [PaymentStage.Paying];
    wallet.reads.push(report({ stopped: true }));
    loop.start();
    await settle();
    expect(await quietSeconds(wallet, 60)).toEqual([]);
    wallet.wake(FeedWake.Ready);
    await settle();
    expect(wallet.count('resumePayments')).toBe(1);
  });

  it('are resumed after pauses that double up to 10 minutes, each time with a flush', async () => {
    const { wallet } = await setUpWaiting();
    wallet.stages = [PaymentStage.Finished, PaymentStage.Paying];
    expect(await quietSeconds(wallet, 2200)).toEqual([30, 90, 210, 450, 930, 1530, 2130]);
    const afterResume = wallet.calls.filter((_, index) => wallet.calls[index - 1] === 'resumePayments');
    expect(afterResume).toEqual(Array(7).fill('flush'));
  });

  it('are resumed after a read only when that is due', async () => {
    const { wallet } = await setUpWaiting();
    wallet.stages = [PaymentStage.Paying];
    wallet.wake(FeedWake.Ready);
    await settle();
    expect(wallet.calls).toEqual(['receive', 'feedWait']);
    wallet.calls.length = 0;
    await jest.advanceTimersByTimeAsync(30 * SECOND);
    wallet.wake(FeedWake.Ready);
    await settle();
    expect(wallet.calls).toEqual(['receive', 'payments', 'resumePayments', 'flush', 'feedWait']);
  });

  it('start with the short pause again on a new start', async () => {
    const { wallet, loop } = await setUpWaiting();
    wallet.stages = [PaymentStage.Paying];
    await quietSeconds(wallet, 300);
    loop.stop();
    loop.start();
    await settle();
    expect(await quietSeconds(wallet, 100)).toEqual([30, 90]);
  });

  it('start with the short pause when none was open before', async () => {
    const { wallet } = await setUpWaiting();
    wallet.stages = [PaymentStage.Finished, PaymentStage.Abandoned];
    expect(await quietSeconds(wallet, 600)).toEqual([]);
    wallet.stages.push(PaymentStage.RailPaid);
    expect(await quietSeconds(wallet, 100)).toEqual([30, 90]);
  });

  it('start with the short pause again for a new one, while an old one stays open', async () => {
    const { wallet } = await setUpWaiting();
    wallet.stages = [PaymentStage.Paying];
    await quietSeconds(wallet, 1000);
    wallet.stages.push(PaymentStage.Paying);
    // The next check is after 10 seconds.
    expect(await quietSeconds(wallet, 300)).toEqual([40, 100, 220]);
  });

  it('end nothing when they cannot be resumed or listed', async () => {
    const { wallet, states } = await setUpWaiting();
    wallet.stages = [PaymentStage.Paying];
    wallet.payments.mockRejectedValueOnce(new WalletError.Storage({ failure: new StorageError.Unavailable() }));
    wallet.resumePayments.mockRejectedValueOnce(new WalletError.RetryLater(failure('transport_no_answer')));
    await quietSeconds(wallet, 60);
    expect(wallet.payments).toHaveBeenCalledTimes(2);
    expect(wallet.resumePayments).toHaveBeenCalledTimes(2);
    expect(wallet.isWaiting).toBe(true);
    expect(states).toEqual(['online']);
  });
});

describe('without news', () => {
  const MINUTE = 60_000;

  /** Lets the feed stay quiet for `minutes`, and answers in which of them the loop flushed. */
  async function quietMinutes(wallet: FakeWallet, minutes: number) {
    const flushedIn: number[] = [];
    for (let minute = 1; minute <= minutes; minute += 1) {
      const before = wallet.count('flush');
      await jest.advanceTimersByTimeAsync(MINUTE / 2);
      wallet.wake(FeedWake.Quiet);
      await jest.advanceTimersByTimeAsync(MINUTE / 2);
      wallet.wake(FeedWake.Quiet);
      await settle();
      if (wallet.count('flush') > before) flushedIn.push(minute);
    }
    return flushedIn;
  }

  it('flushes after pauses that double up to an hour', async () => {
    const { wallet } = await setUpWaiting();
    expect(await quietMinutes(wallet, 190)).toEqual([1, 3, 7, 15, 31, 63, 123, 183]);
    expect(wallet.count('flush')).toBe(8);
    expect(wallet.count('receive')).toBe(0);
  });

  it('starts again with the short pause when the position moved', async () => {
    const { wallet } = await setUpWaiting();
    await quietMinutes(wallet, 10);
    wallet.reads.push(report({ sequence: 2n }));
    wallet.wake(FeedWake.Ready);
    await settle();
    expect(await quietMinutes(wallet, 3)).toEqual([1, 3]);
  });

  it('starts again with the short pause after each resume', async () => {
    const { wallet } = await setUpWaiting();
    wallet.stages = [PaymentStage.Paying];
    // The payment is resumed after 30 seconds, then after 1, 2 and 4 minutes more.
    await quietMinutes(wallet, 8);
    expect(wallet.count('resumePayments')).toBe(4);
    wallet.stages = [PaymentStage.Finished];
    // The last resume was 30 seconds ago.
    expect(await quietMinutes(wallet, 8)).toEqual([1, 3, 7]);
  });

  it('also flushes when it is due after a read', async () => {
    const { wallet } = await setUpWaiting();
    await jest.advanceTimersByTimeAsync(MINUTE);
    wallet.wake(FeedWake.ReadLater);
    await settle();
    expect(wallet.calls).toEqual(['receive', 'payments', 'flush', 'feedWait']);
  });
});

describe('after a failed read', () => {
  it.each([
    ['no answer', new WalletError.RetryLater(failure('transport_no_answer')), 'offline'],
    ['a takeover', new WalletError.Recovery(failure('paused')), 'other-device'],
    ['a refusal', new WalletError.Recovery(failure('dispatch_not_current')), 'account-problem'],
    ['a wrong clock', new WalletError.NeedsUser(failure('device_clock_off')), 'clock-wrong'],
    ['a full disk', new WalletError.Storage({ failure: new StorageError.Full() }), 'storage'],
    ['any other error', new Error('other'), 'account-problem'],
  ])('%s: pauses as long as Paykit says, reads again and flushes', async (_name, error, state) => {
    const { wallet, states } = await setUpWaiting();
    wallet.reads.push(error);
    wallet.wake(FeedWake.Ready);
    await settle();
    await jest.advanceTimersByTimeAsync(999);
    expect(wallet.calls).toEqual(['receive']);
    await jest.advanceTimersByTimeAsync(1);
    expect(wallet.calls).toEqual(['receive', 'receive', 'resumePayments', 'flush', 'feedWait']);
    expect(states).toEqual(['online', state, 'online']);

    wallet.wake(FeedWake.Ready);
    await settle();
    expect(wallet.count('flush')).toBe(1);
  });

  it('ends for good when the app was removed', async () => {
    const { wallet, states, loop } = await setUpWaiting();
    wallet.reads.push(new WalletError.NeedsUser(failure('app_removed')));
    wallet.wake(FeedWake.Ready);
    await loop.ended;
    loop.start();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(wallet.calls).toEqual(['receive']);
    expect(states).toEqual(['online', 'removed']);
  });

  it('ends without a new state when the wallet was closed', async () => {
    const { wallet, states, loop } = await setUpWaiting();
    await wallet.leaveDispatch(0n);
    await loop.ended;
    expect(wallet.count('receive')).toBe(0);
    expect(states).toEqual(['online']);
  });
});

describe('in the background', () => {
  it('ends the wait, flushes and reads nothing', async () => {
    const { wallet, loop } = await setUpWaiting();
    await loop.enterBackground();
    await loop.ended;
    await jest.advanceTimersByTimeAsync(120_000);
    expect(wallet.calls).toEqual(['flush']);
    expect(wallet.isWaiting).toBe(false);
  });

  it('stops waiting for the flush after 5 seconds', async () => {
    const { wallet, loop } = await setUpWaiting();
    wallet.flush.mockReturnValue(new Promise(() => {}));
    void loop.enterBackground();
    const signal = wallet.flush.mock.lastCall?.[0]?.signal;
    await jest.advanceTimersByTimeAsync(4_999);
    expect(signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
  });

  it('ends the pause after a failed read', async () => {
    const { wallet, loop } = await setUpWaiting();
    wallet.reads.push(new WalletError.RetryLater(failure('transport_no_answer')));
    wallet.wake(FeedWake.Ready);
    await settle();
    loop.stop();
    await loop.ended;
    expect(jest.getTimerCount()).toBe(0);
  });

  it('flushes and reads again on return, after a read that was still under way', async () => {
    const { wallet, loop } = await setUpWaiting();
    let finishRead = (_: ReturnType<typeof report>) => {};
    wallet.reads.push(new Promise((resolve) => (finishRead = resolve)));
    wallet.wake(FeedWake.Ready);
    await settle();
    loop.stop();
    loop.start();
    await settle();
    expect(wallet.calls).toEqual(['receive']);

    finishRead(report());
    await settle();
    expect(wallet.calls).toEqual(['receive', 'flush', 'receive', 'resumePayments', 'flush', 'feedWait']);
  });
});

it('never acknowledges an event', async () => {
  const { wallet } = await setUpWaiting();
  wallet.reads.push(report({ sequence: 2n, events: [{ id: new ArrayBuffer(8) }] as never }));
  wallet.wake(FeedWake.Ready);
  await settle();
  expect(wallet.count('receive')).toBe(1);
  expect(wallet.acknowledgeEvents).not.toHaveBeenCalled();
});
