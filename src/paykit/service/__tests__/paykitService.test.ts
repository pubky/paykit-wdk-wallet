// The service with a fake Paykit, a fake Pubky package and a real (unencrypted)
// SQLite database, so that what stays on the phone can be checked.
import {
  AppApprovalOutcome,
  FeedWake,
  LeaveOutcome,
  PayeeStatus,
  StorageError,
  WalletError,
  WalletEventData,
  WalletHost,
  type NativeWalletInterface,
  type WalletHomeserver,
} from '@synonymdev/react-native-paykit';

import { BTC_CHAIN } from '../../../config/btcChain';
import { EVM_CHAIN } from '../../../config/evmChain';
import { clearSetUpPubky, getSetUpPubky, saveSetUpPubky } from '../../../settings/appSettings';
import { openNodeDatabase } from '../../store/__tests__/nodeDatabase';
import type { SqlDatabase } from '../../store';
import { ContactRecords } from '../contactRecords';
import { CreditRecords } from '../creditRecords';
import { EnrolmentRecords } from '../enrolmentRecord';
import { PaykitService } from '../paykitService';
import { loadSignerId } from '../signerIdStorage';
import { FakePaykit, idBytes } from './fakePaykit';
import { bytes32, failure, FakeWallet } from './fakeWallet';

const { err } = jest.requireActual('@synonymdev/result');

/** The pubkys of the phrases "ana" and "ben". Ana's key is 32 zero bytes. */
const mockPubkys: Record<string, string> = { ana: 'y'.repeat(52), ben: 'b'.repeat(51) + 'y' };
const { ana: ANA, ben: BEN } = mockPubkys;
const OFFLINE = 'Failed to sign in: Request failed: HTTP transport error: error sending request';
const CODE_REFUSED = 'signup failure: Request failed: Server responded with an error: 401 Unauthorized - Invalid token';
const HOUR = 60 * 60 * 1000;

/** Everything that happens outside the service, in order. */
const mockLog: string[] = [];
const mockSecureItems = new Map<string, string>();
/** Results for the next calls. Without one, a call works. */
const mockPubkyAnswers: Record<string, unknown[]> = {};
/** The lookup of the user's homeserver. */
const mockSessionIsCurrent = jest.fn<Promise<boolean>, string[]>();
let mockHost: Record<string, unknown>;
let mockEnrollment: unknown;
let mockHomeserver: WalletHomeserver;
/** The database file and its owner. */
let mockDatabase: { owner: string; connection: SqlDatabase } | undefined;

jest.mock('@synonymdev/react-native-paykit', () => ({
  ...jest.requireActual('@synonymdev/react-native-paykit'),
  WalletHost: jest.fn((_store: unknown, homeserver: WalletHomeserver) => {
    mockHomeserver = homeserver;
    return mockHost;
  }),
  WalletEnrollment: jest.fn(() => mockEnrollment),
}));

jest.mock('@synonymdev/react-native-pubky', () => {
  const result = jest.requireActual('@synonymdev/result');
  const call = (name: string, value: (...args: string[]) => unknown) =>
    async (...args: string[]) => {
      mockLog.push(name);
      return mockPubkyAnswers[name]?.shift() ?? result.ok(value(...args));
    };
  const session = () => ({ homeserver: 'homeserver', grant_secret: 'grant' });
  return {
    configureClient: async () => result.ok('done'),
    // The phrase of these tests is the name of the identity.
    mnemonicPhraseToKeypair: async (phrase: string) =>
      result.ok({ secret_key: '5e'.repeat(32), public_key: mockPubkys[phrase] }),
    getHomeserver: async () => result.err('No homeserver found for this public key'),
    signUp: call('signUp', session),
    signIn: call('signIn', session),
    signOut: call('pubky.signOut', () => 'done'),
    sessionGetBytes: call('sessionGetBytes', () => ''),
  };
});

jest.mock('../../homeserver/sessionIsCurrent/sessionIsCurrent', () => ({
  sessionIsCurrent: (...args: string[]) => mockSessionIsCurrent(...args),
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: async (name: string) => mockSecureItems.get(name) ?? null,
  setItemAsync: async (name: string, value: string) => void mockSecureItems.set(name, value),
  deleteItemAsync: async (name: string) => void mockSecureItems.delete(name),
}));

jest.mock('react-native-mmkv', () => ({
  createMMKV: () => {
    const values = new Map<string, string>();
    return {
      getString: (key: string) => values.get(key),
      set: (key: string, value: string) => void values.set(key, value),
      remove: (key: string) => values.delete(key),
    };
  },
}));

jest.mock('expo-crypto', () => ({
  getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(bytes),
}));

// The wallet's accounts. No test here pays.
jest.mock('@tetherto/wdk-react-native-core', () => ({ BaseAsset: class {} }));
jest.mock('../../method/wdkAccounts', () => ({ addressAt: async () => '0x52908400098527886E0F7030069857D2E4169EE7' }));

jest.mock('../../store', () => ({
  SqliteWalletStore: jest.fn(),
  openWalletDatabase: (owner: string) => {
    mockLog.push(`open database of ${owner}`);
    if (mockDatabase?.owner !== owner) mockDatabase = { owner, connection: mockOpenDatabase() };
    return { ...mockDatabase.connection, close: () => void mockLog.push('close database') };
  },
  deleteWalletDatabase: async () => {
    mockLog.push('delete database');
    mockDatabase = undefined;
  },
}));
const mockOpenDatabase = () => openNodeDatabase(':memory:');

const settle = () => jest.advanceTimersByTimeAsync(0);

/** A phone, and the servers it talks to. */
function setUp(phrase = 'ana') {
  const paykit = new FakePaykit();
  const wallets: FakeWallet[] = [];
  const wrap = async (opened: Promise<NativeWalletInterface>) => {
    const real = await opened;
    const wallet = new FakeWallet();
    // So that FakePaykit refuses a second open wallet.
    wallet.onShutdown = () => real.shutdown();
    wallets.push(wallet);
    return Object.assign(wallet, { appId: () => real.appId() });
  };
  const resumeAppApprovals = jest.fn(async (..._args: unknown[]): Promise<unknown> => ({
    signerId: idBytes(paykit.identitySigner ?? ''),
    approvals: [],
    periodicWorkError: undefined,
  }));
  mockEnrollment = paykit.enrollment;
  mockHost = {
    ...paykit.host,
    completeEnrollment: (reference: ArrayBuffer) => wrap(paykit.host.completeEnrollment(reference)),
    load: (appId: ArrayBuffer) => wrap(paykit.host.load(appId)),
    resumeAppApprovals,
  };
  const phone = { phrase };
  const readPhrase = async () => phone.phrase;
  return {
    paykit,
    phone,
    readPhrase,
    resumeAppApprovals,
    service: new PaykitService(),
    /** The last wallet that was opened. */
    wallet: () => wallets[wallets.length - 1],
    wallets,
  };
}

/** A phone on which Ana is set up and the wallet waits for its feed. */
async function setUpReady() {
  const all = setUp();
  await all.service.start(all.readPhrase);
  await all.service.setUp({ code: 'CODE' });
  await settle();
  mockLog.length = 0;
  return all;
}

type Phone = Awaited<ReturnType<typeof setUpReady>>;

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockLog.length = 0;
  mockSecureItems.clear();
  Object.keys(mockPubkyAnswers).forEach((name) => delete mockPubkyAnswers[name]);
  mockSessionIsCurrent.mockReset().mockResolvedValue(true);
  mockDatabase = undefined;
  clearSetUpPubky();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('setting up', () => {
  it('signs up, enrols and gets online', async () => {
    const { service, readPhrase, paykit } = setUp();
    const states: string[] = [];
    service.subscribe(() => states.push(service.getSnapshot().state));
    await service.start(readPhrase);
    expect(service.getSnapshot()).toMatchObject({ state: 'not-set-up', publicKey: undefined });

    await service.setUp({ code: 'CODE' });
    await settle();

    expect(states).toEqual(['working', 'working', 'ready', 'ready']);
    expect(service.getSnapshot()).toEqual({ state: 'ready', connection: 'online', publicKey: ANA });
    expect(getSetUpPubky()).toBe(ANA);
    expect(paykit.joinedApps).toHaveLength(1);
  });

  it('reads nothing at launch when Pubky was never set up', async () => {
    const { service } = setUp();
    const readPhrase = jest.fn();
    await service.start(readPhrase);
    expect(readPhrase).not.toHaveBeenCalled();
    expect(mockLog).toEqual([]);
  });

  it('shows why the sign-up failed and can try it again', async () => {
    const { service, readPhrase } = setUp();
    await service.start(readPhrase);
    mockPubkyAnswers.signUp = [err(CODE_REFUSED)];
    await service.setUp({ code: 'WRONG' });
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'code-refused', publicKey: undefined });

    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
  });

  it('a retry after the sign-up goes on with the enrolment and uses no code', async () => {
    const { service, readPhrase, paykit } = setUp();
    await service.start(readPhrase);
    jest
      .spyOn(paykit.enrollment, 'beginEnrollment')
      .mockRejectedValueOnce(new WalletError.RetryLater(failure('dispatch_unavailable')));
    await service.setUp({ code: 'CODE' });
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'try-again', publicKey: ANA });
    expect(mockLog.at(-1)).toBe('close database');

    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(mockLog.filter((entry) => entry === 'signUp')).toHaveLength(1);
  });

  it('a second tap does not set up twice', async () => {
    const { service, readPhrase, wallets } = setUp();
    await service.start(readPhrase);
    await Promise.all([service.setUp({ signIn: true }), service.setUp({ signIn: true })]);
    expect(mockLog.filter((entry) => entry === 'signIn')).toHaveLength(1);
    expect(wallets).toHaveLength(1);
  });

  it('takes signing over only when the user asks', async () => {
    const { service, readPhrase, paykit } = setUp();
    paykit.identitySigner = 'f'.repeat(32);
    await service.start(readPhrase);
    await service.setUp({ signIn: true });
    expect(service.getSnapshot()).toMatchObject({ state: 'signer-elsewhere', publicKey: ANA });
    expect(paykit.calls).not.toContain('takeOverSigning');

    await service.takeOverSigning();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    await service.takeOverSigning();
    expect(paykit.calls.filter((call) => call === 'takeOverSigning')).toHaveLength(1);
  });

  it('a retry repeats a takeover that failed, but not one that worked', async () => {
    const { service, readPhrase, paykit, wallet } = setUp();
    const takeovers = () => paykit.calls.filter((call) => call === 'takeOverSigning').length;
    paykit.identitySigner = 'f'.repeat(32);
    await service.start(readPhrase);
    await service.setUp({ signIn: true });
    jest
      .spyOn(paykit.host, 'takeOverSigning')
      .mockRejectedValueOnce(new WalletError.RetryLater(failure('dispatch_unavailable')));
    // The service got a copy of the host's calls.
    mockHost.takeOverSigning = paykit.host.takeOverSigning;
    await service.takeOverSigning();
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'try-again' });
    await service.retry();
    await settle();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(takeovers()).toBe(1);

    wallet().reads.push(new WalletError.NeedsUser(failure('app_removed')));
    wallet().wake(FeedWake.Ready);
    await settle();
    expect(service.getSnapshot()).toMatchObject({ state: 'removed' });
    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.joinedApps).toHaveLength(2);
    expect(takeovers()).toBe(1);
  });

  it('a retry does not repeat a takeover that worked before a later step failed', async () => {
    const { service, readPhrase, paykit } = setUp();
    paykit.identitySigner = 'f'.repeat(32);
    await service.start(readPhrase);
    await service.setUp({ signIn: true });
    paykit.afterCall = (call) => {
      if (call === 'approveOwnEnrollment') throw new WalletError.RetryLater(failure('dispatch_unavailable'));
    };
    await service.takeOverSigning();
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'try-again' });

    paykit.afterCall = () => {};
    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.calls.filter((call) => call === 'takeOverSigning')).toHaveLength(1);
  });
});

describe('a launch', () => {
  it('opens the same app again', async () => {
    const { paykit, readPhrase, wallets } = await setUpReady();
    paykit.restart();
    const service = new PaykitService();
    expect(service.getSnapshot()).toEqual({ state: 'working', step: 'connecting', publicKey: ANA });

    await service.start(readPhrase);
    await service.start(readPhrase);

    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.calls.at(-1)).toBe('load');
    expect(wallets).toHaveLength(2);
  });

  it("never opens another phrase's store or session", async () => {
    const { paykit, readPhrase, phone } = await setUpReady();
    paykit.restart();
    phone.phrase = 'ben';
    const service = new PaykitService();
    await service.start(readPhrase);
    expect(service.getSnapshot()).toEqual({ state: 'not-set-up', publicKey: undefined });
    expect(mockLog).toEqual([]);

    await service.setUp({ signIn: true });
    expect(mockLog).toEqual(['signIn', `open database of ${BEN}`]);
  });
});

describe('a wallet that is open', () => {
  it('stays open without a connection', async () => {
    const { service, wallet, wallets } = await setUpReady();
    wallet().reads.push(new WalletError.RetryLater(failure('transport_no_answer')));
    wallet().wake(FeedWake.Ready);
    await settle();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready', connection: 'offline' });

    await jest.advanceTimersByTimeAsync(1_000);
    expect(service.getSnapshot()).toMatchObject({ state: 'ready', connection: 'online' });
    expect(wallets).toHaveLength(1);
    expect(wallet().shutdown).not.toHaveBeenCalled();
  });

  it('stays open in the background, and reads again on return', async () => {
    const { service, wallet } = await setUpReady();
    service.enterBackground();
    await settle();
    expect(wallet().isWaiting).toBe(false);
    service.enterForeground();
    await settle();
    expect(wallet().isWaiting).toBe(true);
    expect(wallet().shutdown).not.toHaveBeenCalled();
  });

  it('pays through WDK', async () => {
    await setUpReady();
    const [, , method, declaration, endpoints] = jest.mocked(WalletHost).mock.lastCall ?? [];
    expect(endpoints?.map(({ identifier }) => identifier)).toEqual([BTC_CHAIN.endpointId, EVM_CHAIN.endpointId]);
    expect(declaration?.idempotent).toBe(true);
    expect(await method?.payment('1')).toBeUndefined();
  });

  it('does not start its work when it opens in the background', async () => {
    const { service, readPhrase, wallet, resumeAppApprovals } = setUp();
    await service.start(readPhrase);
    service.enterBackground();
    await service.setUp({ signIn: true });
    await settle();
    expect(wallet().calls).toEqual([]);
    expect(resumeAppApprovals).not.toHaveBeenCalled();

    service.enterForeground();
    await settle();
    expect(wallet().isWaiting).toBe(true);
    expect(resumeAppApprovals).toHaveBeenCalledTimes(1);
  });

  it('connects as a new app when the user retries after a removal', async () => {
    const { service, wallet, wallets, paykit } = await setUpReady();
    wallet().reads.push(new WalletError.NeedsUser(failure('app_removed')));
    wallet().wake(FeedWake.Ready);
    await settle();
    expect(service.getSnapshot()).toMatchObject({ state: 'removed', publicKey: ANA });
    expect(paykit.joinedApps).toHaveLength(1);

    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.joinedApps).toHaveLength(2);
    expect(wallets[0].uniffiDestroy).toHaveBeenCalledTimes(1);
  });

  it('still connects as a new app when the first retry fails before it forgets the old one', async () => {
    const { service, wallet, paykit } = await setUpReady();
    wallet().reads.push(new WalletError.NeedsUser(failure('app_removed')));
    wallet().wake(FeedWake.Ready);
    await settle();
    jest.spyOn(EnrolmentRecords.prototype, 'clear').mockImplementationOnce(() => {
      throw new StorageError.Full();
    });
    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'storage' });

    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.joinedApps).toHaveLength(2);
  });

  it('closes completely before a retry opens the store again', async () => {
    const { service, wallet, wallets } = await setUpReady();
    wallet().reads.push(new WalletError.Recovery(failure('stopped')));
    wallet().wake(FeedWake.Ready);
    await settle();
    expect(service.getSnapshot()).toMatchObject({ state: 'stopped', reason: 'account-problem' });

    let finishShutdown = () => {};
    const { onShutdown } = wallet();
    wallet().onShutdown = async () => {
      await new Promise<void>((resolve) => (finishShutdown = resolve));
      await onShutdown();
    };
    const retried = service.retry();
    await settle();
    expect(wallets[0].shutdown).toHaveBeenCalled();
    expect(mockLog).toEqual([]);

    finishShutdown();
    await retried;
    expect(wallets[0].calls.slice(-2)).toEqual(['shutdown', 'uniffiDestroy']);
    expect(mockLog).toEqual(['close database', `open database of ${ANA}`]);
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
  });

});

describe('contacts, requests and payments', () => {
  const credits = () => new CreditRecords(mockDatabase!.connection).all();

  /** Ben has paid a request of Ana, and Paykit has an event about it that waits. */
  async function setUpPaid() {
    const phone = await setUpReady();
    const { service, wallet } = phone;
    await service.people!.ask({ payer: BEN, asset: 'usdt', amount: 2_500_000n, note: '' });
    wallet().activity[0]!.status = PayeeStatus.ProofReceived;
    const deliver = async () => {
      wallet().events.push({ id: bytes32(1), owners: ['paykit'], data: new WalletEventData.Other() });
      wallet().wake(FeedWake.Ready);
      await settle();
    };
    return { ...phone, deliver };
  }

  it('stores a payment before it acknowledges the event, and only once when that comes again', async () => {
    const { service, wallet, deliver } = await setUpPaid();
    let creditsAtFirst: unknown[] = [];
    const acknowledge = wallet().acknowledgeEvents.getMockImplementation()!;
    wallet().acknowledgeEvents.mockImplementationOnce(async (id) => {
      creditsAtFirst = credits();
      await acknowledge(id);
    });
    await deliver();
    expect(creditsAtFirst).toMatchObject([{ payer: BEN, asset: 'usdt', amount: '2.5' }]);
    expect(wallet().events).toEqual([]);

    await deliver();
    expect(credits()).toEqual(creditsAtFirst);
    expect(wallet().events).toEqual([]);
    expect(service.people!.getSnapshot().sentRequests).toMatchObject([{ state: 'paid' }]);
  });

  it('acknowledges nothing when it cannot store the payment, and tries both again', async () => {
    const { wallet, deliver } = await setUpPaid();
    jest.spyOn(CreditRecords.prototype, 'add').mockImplementationOnce(() => {
      throw new StorageError.Full();
    });
    await deliver();
    expect(wallet().acknowledgeEvents).not.toHaveBeenCalled();
    expect(credits()).toEqual([]);

    wallet().wake(FeedWake.Ready);
    await settle();
    expect(credits()).toHaveLength(1);
    expect(wallet().events).toEqual([]);
  });

  it('are there only while the wallet is open, with what was stored', async () => {
    const { service, readPhrase, paykit } = await setUpReady();
    service.people!.addContact(BEN, 'Ben');
    await settle();
    paykit.restart();
    const next = new PaykitService();
    expect(next.people).toBeUndefined();
    await next.start(readPhrase);
    expect(next.people!.getSnapshot().contacts).toMatchObject([{ pubky: BEN, name: 'Ben' }]);

    await next.signOut();
    expect(next.people).toBeUndefined();
  });

  it('do not keep the wallet from opening again after the database failed', async () => {
    const { service, readPhrase } = setUp();
    await service.start(readPhrase);
    jest.spyOn(ContactRecords.prototype, 'all').mockImplementationOnce(() => {
      throw new StorageError.Full();
    });
    await service.setUp({ code: 'CODE' });
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'storage' });
    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
  });

  it('a payment that hangs does not hold up a sign-out', async () => {
    const { service, wallet } = await setUpReady();
    wallet().destinations = [
      {
        appId: bytes32(2),
        identifier: EVM_CHAIN.endpointId,
        payload: '0xBen',
        payloadHash: bytes32(3),
        amount: { asset: 'usdt', value: '1' },
        confirmations: [],
      },
    ];
    const people = service.people!;
    const preview = await people.previewContact(BEN, 1_000_000n);
    if (preview.step !== 'review') throw new Error('No review');
    let cutOff = (_: Error) => {};
    wallet().payWithoutRequest.mockReturnValueOnce(new Promise((_, reject) => (cutOff = reject)));
    const answer = people.pay(preview.review);
    await settle();
    expect(wallet().payWithoutRequest).toHaveBeenCalledTimes(1);

    await service.signOut();
    expect(service.getSnapshot()).toMatchObject({ state: 'not-set-up' });
    cutOff(new WalletError.Closed());
    expect(await answer).toBe('unsure');
  });
});

describe('resumeAppApprovals', () => {
  async function comeBackAfter(service: PaykitService, ms: number) {
    service.enterBackground();
    await jest.advanceTimersByTimeAsync(ms);
    service.enterForeground();
    await settle();
  }

  it('runs at the start, and on a return only after an hour', async () => {
    const { service, resumeAppApprovals } = await setUpReady();
    expect(resumeAppApprovals).toHaveBeenCalledTimes(1);
    await comeBackAfter(service, HOUR - 1);
    expect(resumeAppApprovals).toHaveBeenCalledTimes(1);
    await comeBackAfter(service, 1);
    expect(resumeAppApprovals).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a pending approval', { approvals: [{ outcome: AppApprovalOutcome.Pending }] }],
    ['unfinished periodic work', { periodicWorkError: new WalletError.RetryLater(failure('homeserver')) }],
  ])('runs on the next return after %s', async (_name, result) => {
    const { service, resumeAppApprovals } = await setUpReady();
    resumeAppApprovals.mockResolvedValueOnce({ signerId: new ArrayBuffer(16), approvals: [], ...result });
    await comeBackAfter(service, HOUR);
    await comeBackAfter(service, 1);
    expect(resumeAppApprovals).toHaveBeenCalledTimes(3);
  });

  it('saves a signer ID that changed', async () => {
    const { service, resumeAppApprovals } = await setUpReady();
    resumeAppApprovals.mockResolvedValueOnce({ signerId: new Uint8Array(16).fill(9).buffer, approvals: [] });
    await comeBackAfter(service, HOUR);
    expect(await loadSignerId(ANA)).toBe('09'.repeat(16));
  });

  it.each([
    ['the call', (error: Error) => Promise.reject(error)],
    ['the periodic work', async (error: Error) => ({ approvals: [], periodicWorkError: error })],
  ])('restores the signer once when %s needs it', async (_name, answer) => {
    const { service, resumeAppApprovals, paykit } = await setUpReady();
    resumeAppApprovals.mockImplementation(() => answer(new WalletError.SignerRestoreRequired()));
    await comeBackAfter(service, HOUR);
    expect(paykit.calls.filter((call) => call === 'restoreOwnSigner')).toHaveLength(1);
    expect(resumeAppApprovals).toHaveBeenCalledTimes(3);
    expect(await loadSignerId(ANA)).toBe(paykit.identitySigner);
  });

  it('is no problem on a phone that does not sign', async () => {
    const { service, resumeAppApprovals } = await setUpReady();
    resumeAppApprovals.mockRejectedValueOnce(new WalletError.NotSigner());
    await comeBackAfter(service, HOUR);
    await comeBackAfter(service, 1);
    expect(resumeAppApprovals).toHaveBeenCalledTimes(2);
    expect(service.getSnapshot()).toMatchObject({ state: 'ready', connection: 'online' });
  });
});

describe('a session that the homeserver refuses', () => {
  const MINUTE = 60 * 1000;
  const signIns = () => mockLog.filter((entry) => entry === 'signIn').length;

  /** What Paykit does when it reads a private file with a session that has ended. */
  const readFile = async () => {
    mockPubkyAnswers.sessionGetBytes = [err(Object.assign(new Error('refused'), { kind: 'server', status: 401 }))];
    await mockHomeserver.get(new ArrayBuffer(32), '/priv/file', 10_000n).catch(() => {});
    await settle();
  };

  it('is replaced, but not twice within a minute', async () => {
    const { service } = await setUpReady();
    await readFile();
    expect(mockLog).toEqual(['sessionGetBytes', 'signIn']);

    await jest.advanceTimersByTimeAsync(MINUTE - 1);
    service.enterBackground();
    service.enterForeground();
    await readFile();
    expect(signIns()).toBe(1);

    await jest.advanceTimersByTimeAsync(1);
    await readFile();
    expect(signIns()).toBe(2);
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
  });

  it('is replaced later when the first sign-in fails', async () => {
    await setUpReady();
    mockPubkyAnswers.signIn = [err(OFFLINE)];
    await readFile();
    await readFile();
    expect(signIns()).toBe(1);

    await jest.advanceTimersByTimeAsync(MINUTE);
    await readFile();
    expect(signIns()).toBe(2);
    expect([...mockSecureItems.values()].join()).toContain(`"publicKey":"${ANA}","homeserver"`);
  });

  it('asks for one sign-in at a time', async () => {
    await setUpReady();
    let finishSignIn = (_: unknown) => {};
    mockPubkyAnswers.signIn = [new Promise((resolve) => (finishSignIn = resolve))];
    await readFile();
    await jest.advanceTimersByTimeAsync(MINUTE);
    await readFile();
    finishSignIn(err(OFFLINE));
    await settle();
    expect(signIns()).toBe(1);
  });

  it('is replaced at once after a sign-out and a new set-up', async () => {
    const { service } = await setUpReady();
    await readFile();
    await service.signOut();
    await service.setUp({ signIn: true });
    mockLog.length = 0;
    await readFile();
    expect(signIns()).toBe(1);
  });

  describe('while the wallet opens', () => {
    /** A removed app. The homeserver refuses its session until the given number of sign-ins. */
    async function setUpRemoved({ refusedUntil }: { refusedUntil: number }) {
      const phone = await setUpReady();
      const { wallet, paykit } = phone;
      wallet().reads.push(new WalletError.NeedsUser(failure('app_removed')));
      wallet().wake(FeedWake.Ready);
      await settle();

      const approve = jest.fn(async (...args: Parameters<typeof paykit.host.approveOwnEnrollment>) => {
        if (signIns() >= refusedUntil) return paykit.host.approveOwnEnrollment(...args);
        await readFile();
        throw new WalletError.RetryLater(failure('homeserver'));
      });
      mockHost.approveOwnEnrollment = approve;
      return { ...phone, approve };
    }

    it('is replaced at once, and the wallet opens as a new app', async () => {
      const { service, paykit } = await setUpRemoved({ refusedUntil: 1 });
      await service.retry();
      await settle();
      expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
      expect(paykit.joinedApps).toHaveLength(2);
      expect(signIns()).toBe(1);
    });

    it('shows why the sign-in failed, and a retry signs in again without a pause', async () => {
      const { service, paykit, approve } = await setUpRemoved({ refusedUntil: 2 });
      mockPubkyAnswers.signIn = [err(OFFLINE)];
      await service.retry();
      await settle();
      expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'unreachable' });
      expect(signIns()).toBe(1);
      expect(approve).toHaveBeenCalledTimes(1);

      await service.retry();
      expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
      expect(paykit.joinedApps).toHaveLength(2);
      expect(signIns()).toBe(2);
    });

    it('is replaced only once when the new session is refused too', async () => {
      const { service, approve } = await setUpRemoved({ refusedUntil: Infinity });
      await service.retry();
      await settle();
      expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'try-again' });
      expect(signIns()).toBe(1);
      expect(approve).toHaveBeenCalledTimes(2);
    });
  });
});

describe('the lookup of the homeserver after the wallet opened', () => {
  const signIns = () => mockLog.filter((entry) => entry === 'signIn').length;

  async function launch() {
    const { paykit, readPhrase } = await setUpReady();
    paykit.restart();
    mockSessionIsCurrent.mockClear();
    const service = new PaykitService();
    await service.start(readPhrase);
    await settle();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready', connection: 'online' });
    expect(mockSessionIsCurrent.mock.calls).toEqual([[ANA, 'homeserver']]);
    return service;
  }

  it('signs in once when the user has moved', async () => {
    mockSessionIsCurrent.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await launch();
    expect(signIns()).toBe(1);
  });

  it('changes nothing when the session is current', async () => {
    await launch();
    expect(signIns()).toBe(0);
  });

  it('changes nothing when it fails', async () => {
    mockSessionIsCurrent.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('offline'));
    await launch();
    expect(signIns()).toBe(0);
  });

  it.each([
    ['during', (service: PaykitService, answer: () => void) => {
      const signedOut = service.signOut();
      answer();
      return signedOut;
    }],
    ['after', async (service: PaykitService, answer: () => void) => {
      await service.signOut();
      answer();
    }],
  ])('does not delay the opening, and signs nobody in when it answers %s a sign-out', async (_name, signOut) => {
    let answer = (_: boolean) => {};
    mockSessionIsCurrent
      .mockResolvedValueOnce(true)
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const service = await launch();
    await signOut(service, () => answer(false));
    await settle();
    expect(signIns()).toBe(0);
    expect(service.getSnapshot()).toEqual({ state: 'not-set-up', publicKey: undefined });
  });
});

describe('signing out', () => {
  it('tears everything down in order while the loop waits, and keeps the signer ID', async () => {
    const { service, wallet, resumeAppApprovals } = await setUpReady();
    const signerId = await loadSignerId(ANA);
    let finishApprovals = (_: unknown) => {};
    resumeAppApprovals.mockReturnValueOnce(new Promise((resolve) => (finishApprovals = resolve)));
    service.enterBackground();
    await jest.advanceTimersByTimeAsync(HOUR);
    service.enterForeground();
    await settle();
    expect(wallet().isWaiting).toBe(true);
    wallet().calls.length = 0;

    const signedOut = service.signOut();
    await settle();
    expect(service.getSnapshot()).toMatchObject({ state: 'working', step: 'signing-out' });
    expect(wallet().isWaiting).toBe(false);
    expect(wallet().calls).toEqual([]);

    finishApprovals({ signerId: idBytes(signerId ?? ''), approvals: [] });
    await signedOut;
    expect(wallet().leaveDispatch).toHaveBeenCalledWith(5_000n);
    expect(wallet().calls).toEqual(['leaveDispatch', 'shutdown', 'uniffiDestroy']);
    expect(mockLog).toEqual(['close database', 'pubky.signOut', 'delete database']);
    expect([...mockSecureItems.keys()]).toEqual(['paykit-signer-id']);
    expect(await loadSignerId(ANA)).toBe(signerId);
    expect(service.getSnapshot()).toEqual({ state: 'not-set-up', publicKey: undefined });
  });

  it.each([
    ['Pending', async () => LeaveOutcome.Pending],
    ['TakenOver', async () => LeaveOutcome.TakenOver],
    ['an error', async () => Promise.reject(new WalletError.Closed())],
  ])('finishes after %s, also offline', async (_name, leave) => {
    const { service, wallet } = await setUpReady();
    wallet().leaveDispatch.mockImplementationOnce(leave);
    mockPubkyAnswers['pubky.signOut'] = [err(OFFLINE)];
    await service.signOut();
    expect(service.getSnapshot()).toMatchObject({ state: 'not-set-up' });
    expect(mockDatabase).toBeUndefined();
    expect([...mockSecureItems.keys()]).toEqual(['paykit-signer-id']);
  });

  it('a set-up that is asked for meanwhile starts after it, as a new app', async () => {
    const { service, wallets, paykit } = await setUpReady();
    await Promise.all([service.signOut(), service.setUp({ signIn: true })]);
    expect(service.getSnapshot()).toMatchObject({ state: 'ready', publicKey: ANA });
    expect(mockLog).toEqual([
      'close database',
      'pubky.signOut',
      'delete database',
      'signIn',
      `open database of ${ANA}`,
    ]);
    expect(wallets).toHaveLength(2);
    expect(paykit.joinedApps).toHaveLength(2);
  });

  it('can be tried again after a failure, and then ends the session too', async () => {
    const { service, wallet } = await setUpReady();
    jest.spyOn(EnrolmentRecords.prototype, 'clear').mockImplementationOnce(() => {
      throw new StorageError.Full();
    });
    await service.signOut();
    // With the public key, the screens offer the retry and not the setup form.
    expect(service.getSnapshot()).toEqual({ state: 'failed', failure: 'storage', publicKey: ANA });
    expect(wallet().calls.slice(-2)).toEqual(['shutdown', 'uniffiDestroy']);
    expect(mockLog).toEqual(['close database']);

    await service.setUp({ signIn: true });
    expect(service.getSnapshot()).toMatchObject({ state: 'failed' });

    await service.retry();
    expect(service.getSnapshot()).toEqual({ state: 'not-set-up', publicKey: undefined });
    expect(mockLog).toEqual(['close database', 'pubky.signOut', 'delete database']);
  });

  describe('when the app ends in the middle', () => {
    const never = new Promise<never>(() => {});

    /** A sign-out waits for this work before it does anything else. */
    async function hangApprovals({ service, resumeAppApprovals }: Phone) {
      resumeAppApprovals.mockReturnValueOnce(never);
      service.enterBackground();
      await jest.advanceTimersByTimeAsync(HOUR);
      service.enterForeground();
      await settle();
    }

    it.each([
      // The old app has left, so the database must not lead back to it.
      ['while it leaves', 2, ({ wallet }: Phone) => void wallet().leaveDispatch.mockReturnValueOnce(never)],
      ['while it ends the session', 2, () => void (mockPubkyAnswers['pubky.signOut'] = [never])],
      // The enrolment is still on record, so the next set-up opens the same app.
      ['before it leaves', 1, hangApprovals],
    ])('does not connect again, and can be set up again: %s', async (_name, apps, hang) => {
      const phone = await setUpReady();
      await hang(phone);
      void phone.service.signOut();
      await settle();

      phone.paykit.restart();
      const next = new PaykitService();
      await next.start(phone.readPhrase);
      expect(next.getSnapshot()).toEqual({ state: 'not-set-up', publicKey: undefined });
      expect([...mockSecureItems.keys()]).toEqual(['paykit-signer-id']);

      await next.setUp({ signIn: true });
      expect(next.getSnapshot()).toMatchObject({ state: 'ready', publicKey: ANA });
      expect(phone.paykit.joinedApps).toHaveLength(apps);
    });
  });
});

it('starts when an old session cannot be deleted', async () => {
  const { service, readPhrase } = setUp();
  jest.spyOn(mockSecureItems, 'delete').mockImplementationOnce(() => {
    throw new Error('Keychain');
  });
  await service.start(readPhrase);
  expect(service.getSnapshot()).toMatchObject({ state: 'not-set-up' });
});

describe('forgetting the identity', () => {
  it('closes the wallet and deletes everything, without a request', async () => {
    const { service, wallet } = await setUpReady();
    await service.forgetIdentity();
    expect(wallet().leaveDispatch).not.toHaveBeenCalled();
    expect(wallet().calls.slice(-2)).toEqual(['shutdown', 'uniffiDestroy']);
    expect(mockLog).toEqual(['close database', 'delete database']);
    expect(mockSecureItems.size).toBe(0);
    expect(service.getSnapshot()).toEqual({ state: 'not-set-up', publicKey: undefined });
  });

  it('works when nothing was ever set up', async () => {
    const { service } = setUp();
    await service.forgetIdentity();
    expect(service.getSnapshot()).toMatchObject({ state: 'not-set-up' });
  });

  it('can be set up at the start after it failed before that', async () => {
    const { service, readPhrase } = setUp();
    jest.spyOn(mockSecureItems, 'delete').mockImplementationOnce(() => {
      throw new Error('Keychain');
    });
    await expect(service.forgetIdentity()).rejects.toThrow('Keychain');
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', publicKey: undefined });

    await service.start(readPhrase);
    expect(service.getSnapshot()).toEqual({ state: 'not-set-up', publicKey: undefined });
  });

  it('throws when something could not be deleted, so that the caller keeps the phrase', async () => {
    const { service } = await setUpReady();
    jest.spyOn(mockSecureItems, 'delete').mockImplementationOnce(() => {
      throw new Error('Keychain');
    });
    await expect(service.forgetIdentity()).rejects.toThrow('Keychain');
    expect(getSetUpPubky()).toBe(ANA);
    expect(service.getSnapshot()).toMatchObject({ state: 'failed' });
  });
});

it('keeps the flag of the identity across launches', () => {
  saveSetUpPubky(ANA);
  expect(new PaykitService().getSnapshot()).toMatchObject({ publicKey: ANA });
});
