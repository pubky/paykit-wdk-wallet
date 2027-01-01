// The service with a fake Paykit, a fake Pubky package and a real (unencrypted)
// SQLite database, so that what stays on the phone can be checked.
import {
  AppApprovalOutcome,
  EndpointSource,
  FeedWake,
  PaidFor,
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
import { pubkyError, serverError } from '../../homeserver/__tests__/fakePubkyClient';
import { AttemptJournal } from '../../method/attemptJournal';
import { openNodeDatabase } from '../../store/__tests__/nodeDatabase';
import type { SqlDatabase } from '../../store';
import { toHex } from '../bytes';
import { ContactRecords } from '../contactRecords';
import { CreditRecords } from '../creditRecords';
import { EnrolmentRecords } from '../enrolmentRecord';
import { PaymentRecords } from '../paymentRecords';
import { PaykitService } from '../paykitService';
import { loadSigner } from '../signerIdStorage';
import { FakePaykit, idBytes } from './fakePaykit';
import { bytes32, failure, FakeWallet, report } from './fakeWallet';

const { err } = jest.requireActual('@synonymdev/result');

const loadSignerId = async (publicKey: string) => (await loadSigner(publicKey))?.id;

/** The pubkys of the phrases "ana" and "ben". Ana's key is 32 zero bytes. */
const mockPubkys: Record<string, string> = { ana: 'y'.repeat(52), ben: 'b'.repeat(51) + 'y' };
const { ana: ANA, ben: BEN } = mockPubkys;
const OFFLINE = 'Failed to sign in: Request failed: HTTP transport error: error sending request';
const CODE_REFUSED = 'signup failure: Request failed: Server responded with an error: 401 Unauthorized - Invalid token';
const HOUR = 60 * 60 * 1000;
/** The backup file. */
const PATH = '/priv/paykit-wdk-wallet/v1/backup';

/** Everything that happens outside the service, in order. */
const mockLog: string[] = [];
const mockSecureItems = new Map<string, string>();
/** The user's private files on the homeserver, as base64. They outlive the phone. */
const mockFiles = new Map<string, string>();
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
  const { serverError } = jest.requireActual('../../homeserver/__tests__/fakePubkyClient');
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
    sessionGetBytes: async (path: string) => {
      const answer = mockPubkyAnswers.sessionGetBytes?.shift();
      if (answer) return answer;
      const file = mockFiles.get(path);
      return file === undefined
        ? result.err(serverError(404))
        : result.ok(file);
    },
    sessionExists: async (path: string) => mockPubkyAnswers.sessionExists?.shift() ?? result.ok(mockFiles.has(path)),
    sessionPutBytes: async (path: string, content: string) => {
      const answer = mockPubkyAnswers.sessionPutBytes?.shift();
      if (answer) return answer;
      mockFiles.set(path, content);
      return result.ok('done');
    },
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
    const values = new Map<string, unknown>();
    return {
      getString: (key: string) => values.get(key),
      getNumber: (key: string) => values.get(key),
      set: (key: string, value: unknown) => void values.set(key, value),
      remove: (key: string) => values.delete(key),
    };
  },
}));

jest.mock('expo-crypto', () => ({
  getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(bytes),
}));

// The wallet's accounts. No test here pays.
jest.mock('@tetherto/wdk-react-native-core', () => ({ BaseAsset: class {} }));
// No address was ever used.
jest.mock('../../method/bitcoin/bitcoinChain', () => ({
  ...jest.requireActual('../../method/bitcoin/bitcoinChain'),
  hasTransactions: async () => false,
}));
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
    restore: (appId: ArrayBuffer, bytes: ArrayBuffer) => wrap(paykit.host.restore(appId, bytes)),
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

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockLog.length = 0;
  mockSecureItems.clear();
  mockFiles.clear();
  Object.keys(mockPubkyAnswers).forEach((name) => delete mockPubkyAnswers[name]);
  mockSessionIsCurrent.mockReset().mockResolvedValue(true);
  mockDatabase = undefined;
  clearSetUpPubky();
});

afterEach(async () => {
  // A wallet that is still opening would start real timers.
  await settle();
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
    jest.spyOn(EnrolmentRecords.prototype, 'save').mockImplementationOnce(() => {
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

  it('makes a restored phone the signer, which has its ID but not its records', async () => {
    const { service, resumeAppApprovals, paykit } = await setUpReady();
    resumeAppApprovals.mockRejectedValueOnce(new WalletError.NotSigner());
    await comeBackAfter(service, HOUR);
    expect(paykit.calls.filter((call) => call === 'restoreOwnSigner')).toHaveLength(1);
    expect(await loadSignerId(ANA)).toBe(paykit.identitySigner);
  });

  it('is no problem on a phone that does not sign, and takes nothing over', async () => {
    const { service, resumeAppApprovals, paykit } = await setUpReady();
    paykit.identitySigner = 'f'.repeat(32);
    resumeAppApprovals.mockRejectedValueOnce(new WalletError.NotSigner());
    await comeBackAfter(service, HOUR);
    await comeBackAfter(service, 1);
    expect(resumeAppApprovals).toHaveBeenCalledTimes(2);
    expect(paykit.identitySigner).toBe('f'.repeat(32));
    expect(service.getSnapshot()).toMatchObject({ state: 'ready', connection: 'online' });
  });
});

describe('a session that the homeserver refuses', () => {
  const MINUTE = 60 * 1000;
  const signIns = () => mockLog.filter((entry) => entry === 'signIn').length;

  /** What Paykit does when it reads a private file with a session that has ended. */
  const readFile = async () => {
    mockPubkyAnswers.sessionGetBytes = [err(serverError(401))];
    await mockHomeserver.get(new ArrayBuffer(32), '/priv/file', 10_000n).catch(() => {});
    await settle();
  };

  it('is replaced, but not twice within a minute', async () => {
    const { service } = await setUpReady();
    await readFile();
    expect(mockLog).toEqual(['signIn']);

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
  const OFFLINE_PUT = err(pubkyError({ kind: 'transport' }));

  it('makes a last backup, then tears everything down in order, and keeps the signer ID', async () => {
    const { service, wallet } = await setUpReady();
    const signerId = await loadSignerId(ANA);
    wallet().calls.length = 0;
    expect(await service.signOut()).toBeUndefined();
    expect(wallet().calls).toEqual(['backup', 'shutdown', 'uniffiDestroy']);
    expect(mockFiles.size).toBe(1);
    expect(mockLog).toEqual(['close database', 'pubky.signOut', 'delete database']);
    expect([...mockSecureItems.keys()]).toEqual(['paykit-signer-id']);
    expect(await loadSignerId(ANA)).toBe(signerId);
    expect(service.getSnapshot()).toEqual({ state: 'not-set-up', publicKey: undefined });
    expect(service.getBackupStatus()).toEqual({ failing: false });
  });

  it('waits for the work of the signer before it closes the wallet', async () => {
    const { service, wallet, resumeAppApprovals } = await setUpReady();
    let finishApprovals = (_: unknown) => {};
    resumeAppApprovals.mockReturnValueOnce(new Promise((resolve) => (finishApprovals = resolve)));
    service.enterBackground();
    await jest.advanceTimersByTimeAsync(HOUR);
    service.enterForeground();
    await settle();

    const signedOut = service.signOut();
    await settle();
    expect(service.getSnapshot()).toMatchObject({ state: 'working', step: 'signing-out' });
    expect(wallet().isWaiting).toBe(false);
    expect(wallet().shutdown).not.toHaveBeenCalled();

    finishApprovals({ signerId: idBytes((await loadSignerId(ANA)) ?? ''), approvals: [] });
    await signedOut;
    expect(wallet().shutdown).toHaveBeenCalled();
  });

  it('does nothing when the last backup fails, until the user wants to go without', async () => {
    const { service, wallet } = await setUpReady();
    mockPubkyAnswers.sessionPutBytes = [OFFLINE_PUT];
    expect(await service.signOut()).toBe('failed');
    expect(service.getSnapshot()).toMatchObject({ state: 'ready', publicKey: ANA });
    expect(wallet().isWaiting).toBe(true);
    expect(mockLog).toEqual([]);

    mockPubkyAnswers['pubky.signOut'] = [err(OFFLINE)];
    expect(await service.signOut({ withoutBackup: true })).toBeUndefined();
    expect(service.getSnapshot()).toMatchObject({ state: 'not-set-up' });
    expect(mockDatabase).toBeUndefined();
    expect(mockFiles.size).toBe(0);
  });

  it('asks the user when the backup belongs to another app', async () => {
    const { service } = await setUpReady();
    mockFiles.set(PATH, 'AQID');
    expect(await service.signOut()).toBe('other-app');
    expect(mockFiles.get(PATH)).toBe('AQID');
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
  });

  it('does not wait for ever for the last backup', async () => {
    const { service, wallet } = await setUpReady();
    wallet().backup.mockReturnValueOnce(new Promise(() => {}));
    const signedOut = service.signOut();
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await signedOut).toBe('failed');
  });

  it('asks the user when no wallet is open to make a backup', async () => {
    const { service, readPhrase } = setUp();
    await service.start(readPhrase);
    mockPubkyAnswers.sessionGetBytes = [OFFLINE_PUT];
    await service.setUp({ signIn: true });
    expect(await service.signOut()).toBe('failed');
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', publicKey: ANA });
  });

  it('asks the user when another phone took over, because nothing was saved', async () => {
    const { service, wallet } = await setUpReady();
    wallet().backup.mockRejectedValue(new WalletError.Recovery(failure('paused')));
    expect(await service.signOut()).toBe('paused');
    expect(mockLog).toEqual([]);
    expect(service.getSnapshot()).toMatchObject({ publicKey: ANA });

    expect(await service.signOut({ withoutBackup: true })).toBeUndefined();
    expect(mockFiles.size).toBe(0);
    expect(service.getSnapshot()).toMatchObject({ state: 'not-set-up' });
  });

  it('a set-up that is asked for meanwhile starts after it, and brings the same app back', async () => {
    const { service, wallets, paykit } = await setUpReady();
    service.people!.addContact(BEN, 'Ben');
    await Promise.all([service.signOut(), service.setUp({ signIn: true })]);
    expect(service.getSnapshot()).toMatchObject({ state: 'ready', publicKey: ANA });
    expect(service.people!.getSnapshot().contacts).toMatchObject([{ pubky: BEN, name: 'Ben' }]);
    expect(mockLog).toEqual([
      'close database',
      'pubky.signOut',
      'delete database',
      'signIn',
      `open database of ${ANA}`,
    ]);
    expect(wallets).toHaveLength(2);
    expect(paykit.joinedApps).toHaveLength(1);
    expect(paykit.calls.at(-1)).toBe('restore');
  });

  it('can be tried again after a failure, without another backup', async () => {
    const { service, wallet } = await setUpReady();
    jest.spyOn(mockSecureItems, 'delete').mockImplementationOnce(() => {
      throw new Error('Keychain');
    });
    await service.signOut();
    // With the public key, the screens offer the retry and not the setup form.
    expect(service.getSnapshot()).toEqual({ state: 'failed', failure: 'unknown', publicKey: ANA });
    expect(wallet().calls.slice(-2)).toEqual(['shutdown', 'uniffiDestroy']);

    await service.setUp({ signIn: true });
    expect(service.getSnapshot()).toMatchObject({ state: 'failed' });

    expect(await service.signOut()).toBeUndefined();
    expect(service.getSnapshot()).toEqual({ state: 'not-set-up', publicKey: undefined });
    expect(wallet().count('backup')).toBe(1);
  });

  it('when the app ends in the middle, does not connect again, and the next set-up opens the same app', async () => {
    const { service, paykit, readPhrase } = await setUpReady();
    let endSession = (_: unknown) => {};
    mockPubkyAnswers['pubky.signOut'] = [new Promise((resolve) => (endSession = resolve))];
    const signedOut = service.signOut();
    await settle();

    paykit.restart();
    const next = new PaykitService();
    await next.start(readPhrase);
    expect(next.getSnapshot()).toEqual({ state: 'not-set-up', publicKey: undefined });
    expect([...mockSecureItems.keys()]).toEqual(['paykit-signer-id']);

    await next.setUp({ signIn: true });
    expect(next.getSnapshot()).toMatchObject({ state: 'ready', publicKey: ANA });
    expect(paykit.joinedApps).toHaveLength(1);

    // Or the next test would wait for it.
    endSession(err(OFFLINE));
    await signedOut;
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

describe('the backup', () => {
  const refusedSession = () => err(serverError(401));
  const notFound = () => err(serverError(404));

  /** The homeserver has Ana's backup, with the contact Ben, and this phone has nothing of hers. */
  async function setUpNewPhone() {
    const first = await setUpReady();
    first.service.people!.addContact(BEN, 'Ben');
    await first.service.signOut();
    const signerId = await loadSignerId(ANA);
    mockSecureItems.clear();
    const service = new PaykitService();
    await service.start(first.readPhrase);
    return { ...first, service, signerId };
  }

  it('is made after the wallet opened, and its status is told', async () => {
    const { service } = await setUpReady();
    expect(service.getBackupStatus()).toEqual({ failing: false });
    const listener = jest.fn();
    service.subscribe(listener);
    await jest.advanceTimersByTimeAsync(3_000);
    expect(mockFiles.has(PATH)).toBe(true);
    expect(listener).toHaveBeenCalled();
    expect(service.getBackupStatus()).toEqual({ failing: false, lastBackupAtMs: expect.any(Number) });
  });

  it('is made once for each open wallet, also when the first read is slow', async () => {
    const { service, readPhrase, paykit, wallet } = await setUpReady();
    await service.people!.ask({ payer: BEN, asset: 'usdt', amount: 1_000_000n, note: '' });
    paykit.restart();
    let finishRead = (_: ReturnType<typeof report>) => {};
    const { load } = mockHost as { load: (appId: ArrayBuffer) => Promise<unknown> };
    mockHost.load = async (appId: ArrayBuffer) => {
      const opened = await load(appId);
      wallet().reads.push(new Promise((resolve) => (finishRead = resolve)));
      return opened;
    };
    await new PaykitService().start(readPhrase);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(wallet().count('backup')).toBe(0);

    finishRead(report());
    await jest.advanceTimersByTimeAsync(10_000);
    expect(wallet().count('backup')).toBe(1);
  });

  it('is made again when the signer ID changes', async () => {
    const { service, wallet, resumeAppApprovals } = await setUpReady();
    let finishApprovals = (_: unknown) => {};
    resumeAppApprovals.mockReturnValueOnce(new Promise((resolve) => (finishApprovals = resolve)));
    service.enterBackground();
    await jest.advanceTimersByTimeAsync(HOUR);
    service.enterForeground();
    await jest.advanceTimersByTimeAsync(3_000);
    expect(wallet().count('backup')).toBe(1);

    finishApprovals({ signerId: new Uint8Array(16).fill(9).buffer, approvals: [] });
    await jest.advanceTimersByTimeAsync(3_000);
    expect(wallet().count('backup')).toBe(2);
  });

  it('is made at once when the app leaves the front', async () => {
    const { service } = await setUpReady();
    service.enterBackground();
    await settle();
    expect(mockFiles.has(PATH)).toBe(true);
  });

  it('tells the payment method of the restore before Paykit asks, and after a restart', async () => {
    const { service, readPhrase, paykit } = await setUpNewPhone();
    const lookUp = async () => (await jest.mocked(WalletHost).mock.lastCall![2].payment('1'))?.tag;
    const { restore } = mockHost as { restore: (...args: unknown[]) => Promise<unknown> };
    const answers: unknown[] = [await lookUp()];
    mockHost.restore = async (...args: unknown[]) => {
      answers.push(await lookUp());
      return restore(...args);
    };
    await service.setUp({ signIn: true });
    expect(answers).toEqual([undefined, 'Pending']);
    expect(await lookUp()).toBe('Pending');

    paykit.restart();
    await new PaykitService().start(readPhrase);
    expect(paykit.calls.at(-1)).toBe('load');
    expect(await lookUp()).toBe('Pending');
  });

  it('brings the app, the rows and the signer to a new phone', async () => {
    const { service, paykit, wallet, signerId, resumeAppApprovals } = await setUpNewPhone();
    const steps: unknown[] = [];
    service.subscribe(() => steps.push(service.getSnapshot()));
    await service.setUp({ signIn: true });
    expect(steps).toContainEqual({ state: 'working', step: 'restoring', publicKey: ANA });
    expect(await loadSignerId(ANA)).toBe(signerId);
    await settle();
    expect(service.getSnapshot()).toEqual({ state: 'ready', connection: 'online', publicKey: ANA });
    expect(service.people!.getSnapshot().contacts).toMatchObject([{ pubky: BEN, name: 'Ben' }]);
    expect(paykit.joinedApps).toHaveLength(1);
    expect(resumeAppApprovals).toHaveBeenCalled();
    // A restore withdraws the lists.
    expect(wallet().lists.size).toBe(1);

    paykit.restart();
    const next = new PaykitService();
    await next.start(async () => 'ana');
    expect(paykit.calls.at(-1)).toBe('load');
  });

  it('makes the phone refuse "not paid" for a payment that it has no record of, also after a launch', async () => {
    const { service, paykit, readPhrase, wallet } = await setUpNewPhone();
    const answerNotPaid = (opened: PaykitService) => {
      const payment = { obligation: bytes32(1), payee: undefined, requestHash: bytes32(20), beforeLoss: undefined };
      wallet().doubtful = [{ ...payment, attempts: [{ attemptId: () => '1' }] }];
      return opened.people!.resolveDoubt(toHex(bytes32(20)), 'not-paid');
    };
    await service.setUp({ signIn: true });
    expect(await answerNotPaid(service)).toBe('in-progress');

    paykit.restart();
    const next = new PaykitService();
    await next.start(readPhrase);
    expect(await answerNotPaid(next)).toBe('in-progress');
    await jest.advanceTimersByTimeAsync(24 * HOUR);
    expect(await answerNotPaid(next)).toBe('done');
  });

  it.each([
    ['is offline', () => err(pubkyError({ kind: 'transport' }))],
    ['does not say for sure that there is none', notFound],
  ])('enrols no new app when the homeserver %s', async (_name, answer) => {
    const { service, paykit } = await setUpNewPhone();
    const backup = mockFiles.get(PATH);
    // The second answers are for the try after a new sign-in.
    mockPubkyAnswers.sessionGetBytes = [answer(), answer()];
    mockPubkyAnswers.sessionExists = [refusedSession(), refusedSession()];
    await service.setUp({ signIn: true });
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'try-again' });
    expect(paykit.joinedApps).toHaveLength(1);
    expect(mockFiles.get(PATH)).toBe(backup);

    mockPubkyAnswers.sessionGetBytes = [];
    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.calls.at(-1)).toBe('restore');
  });

  it('is read after a new sign-in when the homeserver refuses the session', async () => {
    const { service, paykit } = await setUpNewPhone();
    mockPubkyAnswers.sessionGetBytes = [refusedSession()];
    mockLog.length = 0;
    await service.setUp({ signIn: true });
    expect(mockLog.filter((entry) => entry === 'signIn')).toHaveLength(2);
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.joinedApps).toHaveLength(1);
  });

  it('gives way to a new app only after the user starts over, when it cannot be used', async () => {
    const { service, paykit } = await setUpNewPhone();
    mockFiles.set(PATH, 'AQID');
    await service.setUp({ signIn: true });
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'backup-unusable' });
    expect(paykit.joinedApps).toHaveLength(1);

    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'backup-unusable' });
    expect(paykit.joinedApps).toHaveLength(1);

    await service.startOver();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.joinedApps).toHaveLength(2);
    expect(mockFiles.get(PATH)).toBe('AQID');

    // The choice is still known after a restart before the first backup.
    paykit.restart();
    const next = new PaykitService();
    await next.start(async () => 'ana');
    expect(await next.signOut()).toBeUndefined();
    expect(mockFiles.get(PATH)).not.toBe('AQID');
  });

  it('does not give way to a start over that was asked for before anybody knew that it cannot be used', async () => {
    const { service, paykit } = await setUpNewPhone();
    mockFiles.set(PATH, 'AQID');
    mockPubkyAnswers.sessionGetBytes = [err(pubkyError({ kind: 'transport' }))];
    await service.setUp({ signIn: true });
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'try-again' });

    // Two taps on "Try again".
    await Promise.all([service.retry(), service.retry()]);
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'backup-unusable' });
    expect(paykit.joinedApps).toHaveLength(1);
  });

  it('is not given up by a start over whose turn comes in another state', async () => {
    const { service, paykit } = await setUpNewPhone();
    const backup = mockFiles.get(PATH)!;
    mockFiles.set(PATH, 'AQID');
    await service.setUp({ signIn: true });
    mockFiles.set(PATH, backup);
    await Promise.all([service.retry(), service.startOver()]);
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.calls.filter((call) => call === 'restore')).toHaveLength(1);
    expect(paykit.joinedApps).toHaveLength(1);
  });

  it('is restored after a start over when a good one took the place of the one that the user gave up', async () => {
    const { service, paykit } = await setUpNewPhone();
    const backup = mockFiles.get(PATH)!;
    mockFiles.set(PATH, 'AQID');
    await service.setUp({ signIn: true });
    mockFiles.set(PATH, backup);
    await service.startOver();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.calls.at(-1)).toBe('restore');
    expect(paykit.joinedApps).toHaveLength(1);
  });

  it('is made after a request was rejected, which only Paykit knows', async () => {
    const { service, wallet } = await setUpReady();
    await jest.advanceTimersByTimeAsync(10_000);
    const before = wallet().count('backup');
    await service.people!.rejectRequest('00').catch(() => {});
    await jest.advanceTimersByTimeAsync(3_000);
    expect(wallet().count('backup')).toBe(before + 1);
  });

  /** The user removed the app of this phone from the identity. */
  async function remove(wallet: FakeWallet) {
    wallet.reads.push(new WalletError.NeedsUser(failure('app_removed')));
    wallet.wake(FeedWake.Ready);
    await settle();
  }

  it('of another app is restored when the user connects again after a removal', async () => {
    const { service: other, readPhrase, paykit, wallet } = await setUpReady();
    other.people!.addContact(BEN, 'Ben');
    await other.signOut();
    const backup = mockFiles.get(PATH)!;
    // This phone enrolled an app of its own before that backup was there.
    mockFiles.clear();
    const service = new PaykitService();
    await service.start(readPhrase);
    await service.setUp({ signIn: true });
    await settle();
    expect(paykit.joinedApps).toHaveLength(2);
    mockFiles.set(PATH, backup);

    await remove(wallet());
    expect(service.getSnapshot()).toMatchObject({ state: 'removed' });
    await service.retry();
    await settle();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(service.people!.getSnapshot().contacts).toMatchObject([{ name: 'Ben' }]);
    expect(paykit.calls.at(-1)).toBe('restore');
    expect(paykit.joinedApps).toHaveLength(2);
    expect(await service.signOut()).toBeUndefined();
  });

  it('that does not open needs a second answer of the user after a removal', async () => {
    const { service, paykit, wallet } = await setUpReady();
    mockFiles.set(PATH, 'AQID');
    await remove(wallet());
    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'backup-unusable' });
    expect(paykit.joinedApps).toHaveLength(1);
    await service.startOver();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.joinedApps).toHaveLength(2);
    expect(await service.signOut()).toBeUndefined();
    expect(mockFiles.get(PATH)).not.toBe('AQID');
  });

  it('is looked for again when the homeserver could not say after a removal', async () => {
    const { service, paykit, wallet } = await setUpReady();
    await jest.advanceTimersByTimeAsync(3_000);
    await remove(wallet());
    mockPubkyAnswers.sessionGetBytes = [err(pubkyError({ kind: 'transport' }))];
    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'try-again' });
    expect(paykit.joinedApps).toHaveLength(1);
    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.joinedApps).toHaveLength(2);
    // The new app replaces the backup of the removed one.
    const removed = mockFiles.get(PATH);
    expect(await service.signOut()).toBeUndefined();
    expect(mockFiles.get(PATH)).not.toBe(removed);
  });

  it('is looked for when an enrolment was refused, before a new one starts', async () => {
    const { service, paykit } = await setUpNewPhone();
    const backup = mockFiles.get(PATH)!;
    mockFiles.clear();
    mockHost.approveOwnEnrollment = async () => {
      throw new WalletError.ApprovalRefused();
    };
    await service.setUp({ signIn: true });
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'start-over' });
    mockFiles.set(PATH, backup);
    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.calls.at(-1)).toBe('restore');
    expect(paykit.joinedApps).toHaveLength(1);
  });

  it('does not bring the old app back when the user wanted a new one and a later step failed', async () => {
    const { service, paykit, wallet } = await setUpReady();
    await jest.advanceTimersByTimeAsync(3_000);
    wallet().reads.push(new WalletError.NeedsUser(failure('app_removed')));
    wallet().wake(FeedWake.Ready);
    await settle();
    jest
      .spyOn(paykit.enrollment, 'beginEnrollment')
      .mockRejectedValueOnce(new WalletError.RetryLater(failure('dispatch_unavailable')));
    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'failed', failure: 'try-again' });
    await service.retry();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.joinedApps).toHaveLength(2);
    expect(paykit.calls).not.toContain('restore');
  });
});

it('tells the payment method which payment the user called not paid', async () => {
  await setUpReady();
  const { connection } = mockDatabase!;
  const address = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
  const endpoint = BTC_CHAIN.endpointId;
  new AttemptJournal(connection).start({ attemptId: '1', endpoint, payer: ANA, payee: BEN, address, amount: 1n });
  const payments = new PaymentRecords(connection);
  payments.save({ attemptId: '1', payee: BEN, requestHash: '02', asset: 'btc', amount: '1', state: 'unsure' });

  const method = jest.mocked(WalletHost).mock.lastCall![2];
  const candidate = { id: 1, identifier: endpoint, payload: address, source: EndpointSource.Request, paidFor: PaidFor.Request };
  const payable = () => method.selectEndpoints([candidate], undefined).payable;
  expect(payable()).toEqual([]);
  payments.saveAnswer('1', 'not-paid');
  expect(payable()).toEqual([1]);
});

describe('using this phone again', () => {
  /** Another phone took over. */
  async function setUpPaused() {
    const phone = await setUpReady();
    phone.service.people!.addContact(BEN, 'Ben');
    await jest.advanceTimersByTimeAsync(3_000);
    phone.wallet().reads.push(new WalletError.Recovery(failure('paused')));
    phone.wallet().wake(FeedWake.Ready);
    await settle();
    expect(phone.service.getSnapshot()).toMatchObject({ state: 'stopped', reason: 'other-device' });
    return phone;
  }

  it('restores the newest backup over the same app', async () => {
    const { service, paykit, wallet, wallets } = await setUpPaused();
    expect(paykit.calls).not.toContain('restore');
    expect(await service.useThisPhone()).toBeUndefined();
    await settle();
    expect(service.getSnapshot()).toMatchObject({ state: 'ready', connection: 'online' });
    expect(service.people!.getSnapshot().contacts).toMatchObject([{ name: 'Ben' }]);
    expect(wallet().lists.size).toBe(1);
    expect(wallets[0].shutdown).toHaveBeenCalled();
    expect(paykit.calls.filter((call) => call === 'restore')).toHaveLength(1);
    expect(paykit.joinedApps).toHaveLength(1);
  });

  it.each([
    ['there is no backup', () => mockFiles.delete(PATH), 'backup-unusable'],
    ['the backup does not open', () => mockFiles.set(PATH, 'AQID'), 'backup-unusable'],
    [
      'the phone is offline',
      () => (mockPubkyAnswers.sessionGetBytes = [err(pubkyError({ kind: 'transport' }))]),
      'try-again',
    ],
  ])('leaves this phone as it was when %s', async (_name, prepare, reason) => {
    const { service, paykit } = await setUpPaused();
    prepare();
    expect(await service.useThisPhone()).toBe(reason);
    expect(service.getSnapshot()).toMatchObject({ state: 'ready' });
    expect(paykit.calls.at(-1)).toBe('load');
    expect(paykit.calls).not.toContain('restore');
    expect(service.people!.getSnapshot().contacts).toMatchObject([{ name: 'Ben' }]);
    expect(paykit.joinedApps).toHaveLength(1);
  });

  it('does nothing unless another phone took over', async () => {
    const { service, paykit } = await setUpReady();
    await service.useThisPhone();
    expect(paykit.calls).not.toContain('restore');
  });
});

describe('forgetting the identity', () => {
  it.each([
    ['after a last backup', 1, []],
    ['also when that fails', 0, [err(pubkyError({ kind: 'transport' }))]],
  ])('closes the wallet and deletes everything, %s', async (_name, files, answers) => {
    const { service, wallet } = await setUpReady();
    mockPubkyAnswers.sessionPutBytes = answers;
    await service.forgetIdentity();
    expect(mockFiles.size).toBe(files);
    expect(wallet().calls.slice(-3)).toEqual(['backup', 'shutdown', 'uniffiDestroy']);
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
