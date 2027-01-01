import { WalletError, WalletScopes } from '@synonymdev/react-native-paykit';
import * as SecureStore from 'expo-secure-store';

import { openNodeDatabase } from '../../store/__tests__/nodeDatabase';
import { enrol, startRecord, type EnrolmentSetup } from '../enrol';
import { EnrolmentRecords } from '../enrolmentRecord';
import { takeOverSigning } from '../signer';
import { deleteSignerId, loadSigner, saveSignerId } from '../signerIdStorage';
import { FakePaykit } from './fakePaykit';

const mockItems = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'after first unlock, this device',
  getItemAsync: jest.fn(async (name: string) => mockItems.get(name) ?? null),
  setItemAsync: jest.fn(async (name: string, value: string) => void mockItems.set(name, value)),
  deleteItemAsync: jest.fn(async (name: string) => void mockItems.delete(name)),
}));

const loadSignerId = async (publicKey: string) => (await loadSigner(publicKey))?.id;

/** The backup that a new app may replace. */
const OLD_BACKUP = { fileHash: '0f'.repeat(32) };
const ANA = { publicKey: 'ana', secret: new Uint8Array(32).fill(7) };

/** Everything that a first enrolment saves or asks Paykit, in order. */
const STEPS = [
  'save started',
  'beginEnrollment',
  'save prepared',
  'prepareEnrollment',
  'approveOwnEnrollment',
  'save signer ID',
  'acceptApproval',
  'save accepted',
  'completeEnrollment',
  'save joined',
];

/** One phone. `onStep` runs after each step took effect; throw from it to crash the app there. */
function setUp(onStep: (step: string) => void = () => {}) {
  const phone = { onStep };
  const paykit = new FakePaykit();
  paykit.afterCall = (call) => phone.onStep(call);

  const newRecords = () => {
    const records = new EnrolmentRecords(openNodeDatabase(':memory:'));
    const save = records.save.bind(records);
    records.save = (record) => {
      save(record);
      phone.onStep(`save ${record.step}`);
    };
    return records;
  };

  let lastByte = 0;
  const setup: EnrolmentSetup = {
    enrollment: paykit.enrollment,
    host: paykit.host,
    records: newRecords(),
    loadSigner,
    saveSignerId: async (publicKey, signerId) => {
      await saveSignerId(publicKey, signerId);
      phone.onStep('save signer ID');
    },
    randomBytes: jest.fn((length) => new Uint8Array(length).fill((lastByte += 1))),
  };
  const reinstall = () => {
    paykit.reinstall();
    setup.records = newRecords();
  };
  return { phone, paykit, setup, reinstall };
}

/** Ends the app the first time it reaches `step`. */
function crashAfter(step: string) {
  let crashed = false;
  return (reached: string) => {
    if (crashed || reached !== step) return;
    crashed = true;
    throw new Error('crash');
  };
}

beforeEach(() => {
  mockItems.clear();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('a first enrolment', () => {
  it('takes each step once, in order, and returns the open wallet', async () => {
    const steps: string[] = [];
    const { paykit, setup } = setUp((step) => steps.push(step));

    const wallet = await enrol(setup, ANA);

    expect(steps).toEqual(STEPS);
    const appId = Buffer.from(await wallet.appId()).toString('hex');
    expect(paykit.joinedApps).toEqual([appId]);
    expect(setup.records.load('ana')).toEqual({ step: 'joined', publicKey: 'ana', appId });
    expect(await loadSignerId('ana')).toBe(paykit.identitySigner);
  });

  it('asks for paying, requesting and managing contacts only', async () => {
    const { phone, setup } = setUp();
    phone.onStep = crashAfter('save prepared');
    await expect(enrol(setup, ANA)).rejects.toThrow();
    expect(setup.records.load('ana')).toMatchObject({
      auth: { scopes: WalletScopes.create({ pay: true, request: true, manageContacts: true }) },
    });
  });

  it('opens the same app when it is called again', async () => {
    const { paykit, setup } = setUp();
    await (await enrol(setup, ANA)).shutdown();
    await enrol(setup, ANA);
    expect(paykit.calls.at(-1)).toBe('load');
    expect(paykit.joinedApps).toHaveLength(1);
  });
});

describe('after a crash', () => {
  it.each(STEPS)('right after "%s", goes on with the same enrolment', async (step) => {
    const { paykit, setup } = setUp(crashAfter(step));
    await expect(enrol(setup, ANA)).rejects.toThrow();
    paykit.restart();

    const wallet = await enrol(setup, ANA);

    expect(paykit.enrolments.size).toBe(1);
    expect(paykit.seenAuthValues.size).toBe(1);
    const appId = Buffer.from(await wallet.appId()).toString('hex');
    expect(paykit.joinedApps).toEqual([appId]);
    expect(setup.records.load('ana')).toMatchObject({ step: 'joined', appId });
    expect(await loadSignerId('ana')).toBe(paykit.identitySigner);
    // One reference, one client key and one secret.
    expect(setup.randomBytes).toHaveBeenCalledTimes(3);
  });

  it('crashing at every step in turn still ends with one app', async () => {
    const { phone, paykit, setup } = setUp();
    for (const step of STEPS) {
      phone.onStep = crashAfter(step);
      await expect(enrol(setup, ANA)).rejects.toThrow();
      paykit.restart();
    }
    await enrol(setup, ANA);
    expect(paykit.enrolments.size).toBe(1);
    expect(paykit.seenAuthValues.size).toBe(1);
    expect(paykit.joinedApps).toHaveLength(1);
  });
});

it('closes the wallet when the App ID cannot be saved, so that a retry can open it', async () => {
  const { paykit, setup } = setUp(crashAfter('save joined'));
  await expect(enrol(setup, ANA)).rejects.toThrow();
  // No restart: an open wallet would refuse this with InUse.
  await enrol(setup, ANA);
  expect(paykit.joinedApps).toHaveLength(1);
});

describe('when the identity has a signer already', () => {
  it('signs again after a reinstall with the saved signer ID, and saves the new one', async () => {
    const { paykit, setup, reinstall } = setUp();
    await enrol(setup, ANA);
    const firstId = await loadSignerId('ana');
    reinstall();

    await enrol(setup, ANA);

    expect(paykit.calls.filter((call) => call === 'restoreOwnSigner')).toHaveLength(1);
    expect(await loadSignerId('ana')).toBe(paykit.identitySigner);
    expect(paykit.identitySigner).not.toBe(firstId);
  });

  it.each(['restoreOwnSigner', 'save signer ID'])('recovers from a crash after "%s" in a restore', async (step) => {
    const { phone, paykit, setup, reinstall } = setUp();
    await enrol(setup, ANA);
    reinstall();
    phone.onStep = crashAfter(step);
    await expect(enrol(setup, ANA)).rejects.toThrow();

    await enrol(setup, ANA);
    expect(await loadSignerId('ana')).toBe(paykit.identitySigner);
  });

  it('restores at most once in one attempt', async () => {
    const { setup, paykit } = setUp();
    await enrol(setup, ANA);
    const restoreOwnSigner = jest.spyOn(paykit.host, 'restoreOwnSigner');
    jest.spyOn(paykit.host, 'approveOwnEnrollment').mockRejectedValue(new WalletError.SignerRestoreRequired());
    paykit.reinstall();
    startRecord(setup, 'ana', OLD_BACKUP);

    await expect(enrol(setup, ANA)).rejects.toMatchObject({ failure: 'unknown' });
    expect(restoreOwnSigner).toHaveBeenCalledTimes(1);
  });

  it('without a saved signer ID, waits for the user to take signing over', async () => {
    const { paykit, setup, reinstall } = setUp();
    await enrol(setup, ANA);
    await deleteSignerId();
    reinstall();

    await expect(enrol(setup, ANA)).rejects.toMatchObject({ failure: 'signer-elsewhere' });
    expect(paykit.calls).not.toContain('restoreOwnSigner');
    expect(paykit.calls).not.toContain('takeOverSigning');

    await takeOverSigning(setup, ANA);
    await enrol(setup, ANA);
    expect(await loadSignerId('ana')).toBe(paykit.identitySigner);
  });

  it('never takes the role from another device by itself', async () => {
    const { paykit, setup, reinstall } = setUp();
    await enrol(setup, ANA);
    reinstall();
    paykit.identitySigner = 'f'.repeat(32);

    await expect(enrol(setup, ANA)).rejects.toMatchObject({ failure: 'signer-elsewhere' });
    expect(paykit.identitySigner).toBe('f'.repeat(32));
    expect(paykit.calls).not.toContain('takeOverSigning');
  });
});

it('keeps a refused enrolment until the user starts a new one', async () => {
  const { paykit, setup } = setUp();
  jest.spyOn(paykit.host, 'approveOwnEnrollment').mockRejectedValueOnce(new WalletError.ApprovalRefused());

  await expect(enrol(setup, ANA)).rejects.toMatchObject({ failure: 'start-over' });
  expect(setup.records.load('ana')).toMatchObject({ step: 'prepared' });
  expect(paykit.enrolments.size).toBe(1);

  startRecord(setup, 'ana', OLD_BACKUP);
  await enrol(setup, ANA);
  expect(paykit.enrolments.size).toBe(2);
  expect(paykit.joinedApps).toHaveLength(1);
});

it('remembers at every step which backup it may replace, if there is one', async () => {
  const { setup } = setUp();
  const save = jest.spyOn(setup.records, 'save');
  startRecord(setup, 'ana', OLD_BACKUP);
  await (await enrol(setup, ANA)).shutdown();
  expect(save.mock.calls.map(([{ step, mayReplace }]) => [step, mayReplace])).toEqual([
    ['started', OLD_BACKUP],
    ['prepared', OLD_BACKUP],
    ['accepted', OLD_BACKUP],
    ['joined', OLD_BACKUP],
  ]);

  const other = setUp();
  await enrol(other.setup, ANA);
  expect(other.setup.records.load('ana')?.mayReplace).toBeUndefined();
});

it("keeps the signer ID on this device and never answers another identity's", async () => {
  await saveSignerId('ana', '01');
  expect(SecureStore.setItemAsync).toHaveBeenCalledWith('paykit-signer-id', expect.any(String), {
    keychainAccessible: 'after first unlock, this device',
  });
  expect(await loadSigner('ben')).toBeUndefined();
});

it('knows since when it signs, and takes one that an earlier version saved for the oldest', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(1_000);
  await saveSignerId('ana', '01');
  expect(await loadSigner('ana')).toEqual({ id: '01', sinceMs: 1_000 });
  mockItems.set('paykit-signer-id', JSON.stringify({ publicKey: 'ana', signerId: '02' }));
  expect(await loadSigner('ana')).toEqual({ id: '02', sinceMs: 0 });
});
