import { FeedWake, StorageError, WalletError } from '@synonymdev/react-native-paykit';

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
    expect(wallet.calls).toEqual(['flush', 'receive', 'flush', 'feedWait']);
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

describe('after a failed read', () => {
  it.each([
    ['no answer', new WalletError.RetryLater(failure('transport_no_answer')), 'offline'],
    ['a takeover', new WalletError.Recovery(failure('paused')), 'other-device'],
    ['a refusal', new WalletError.Recovery(failure('dispatch_not_current')), 'account-problem'],
    ['a wrong clock', new WalletError.NeedsUser(failure('device_clock_off')), 'clock-wrong'],
    ['a full disk', new WalletError.Storage({ failure: new StorageError.Full() }), 'storage'],
    ['any other error', new Error('other'), 'account-problem'],
  ])('%s: pauses as long as Paykit says and reads again', async (_name, error, state) => {
    const { wallet, states } = await setUpWaiting();
    wallet.reads.push(error);
    wallet.wake(FeedWake.Ready);
    await settle();
    await jest.advanceTimersByTimeAsync(999);
    expect(wallet.calls).toEqual(['receive']);
    await jest.advanceTimersByTimeAsync(1);
    expect(wallet.calls).toEqual(['receive', 'receive', 'feedWait']);
    expect(states).toEqual(['online', state, 'online']);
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
    expect(wallet.calls).toEqual(['receive', 'flush', 'receive', 'feedWait']);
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
