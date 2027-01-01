import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { WalletError, type NativeWalletInterface } from '@synonymdev/react-native-paykit';

import { readAppRows, writeAppRows, type AppRows } from '../../backup/appRows';
import { writeBackup, type Backup } from '../../backup/backupFormat';
import { sealBackup } from '../../backup/sealedFile';
import { identityToPubky } from '../../homeserver/z32';
import { openNodeDatabase } from '../../store/__tests__/nodeDatabase';
import { copyToBuffer } from '../../store/copyToBuffer';
import { toHex } from '../bytes';
import { EnrolmentRecords, type AuthValues, type EnrolmentRecord, type ReplaceableBackup } from '../enrolmentRecord';
import { replaceApp, restoreApp, takeAppBack } from '../restore';
import type { SavedSigner } from '../signerIdStorage';
import { bytes32, failure } from './fakeWallet';

jest.mock('expo-crypto', () => ({
  getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(bytes),
}));
jest.mock('react-native-nitro-modules', () => ({}));

const ANA = { publicKey: identityToPubky(bytes32(1)), secret: new Uint8Array(32).fill(5) };
const APP_ID = '0a'.repeat(16);
const BACKUP_SIGNER = { id: '0b'.repeat(16), sinceMs: 2_000 };
const OLDER_SIGNER = { id: '0c'.repeat(16), sinceMs: 1_999 };
const NEWER_SIGNER = { id: '0c'.repeat(16), sinceMs: 2_001 };

const NO_ROWS: AppRows = { contacts: [], orders: [], credits: [], payments: [], payment_attempts: [], issued_addresses: [] };
const ROWS: AppRows = { ...NO_ROWS, contacts: [{ pubky: 'ben', name: 'Ben', linked: 1 }] };

type Options = { signer?: SavedSigner; joined?: string; record?: EnrolmentRecord; backup?: Partial<Backup> | null };

/** A phone, and what it does in order. `steps.failAt` ends the app right after that step. */
function setUp({ signer, joined, record, backup = {} }: Options = {}) {
  const database = openNodeDatabase(':memory:');
  const records = new EnrolmentRecords(database);
  if (joined) records.save({ step: 'joined', publicKey: ANA.publicKey, appId: joined });
  if (record) records.save(record);
  const phone = { signer, failAt: '', steps: [] as string[], shutdowns: 0 };
  const step = (name: string) => {
    phone.steps.push(name);
    if (phone.failAt === name) throw new Error('crash');
  };
  const save = records.save.bind(records);
  records.save = (record) => {
    step('save joined');
    save(record);
  };

  const text = writeBackup({
    appId: APP_ID,
    signer: BACKUP_SIGNER,
    paykitBackup: new Uint8Array([123, 125]).buffer,
    highestIssuedAddress: 7,
    rows: ROWS,
    ...backup,
  });
  const file = copyToBuffer(sealBackup(ANA.secret, ANA.publicKey, text));
  const restore = jest.fn(async (appId: ArrayBuffer, _bytes: ArrayBuffer) => {
    step(`restore with ${readAppRows(database).contacts.length} contacts`);
    return { appId: async () => appId, shutdown: async () => void (phone.shutdowns += 1) } as NativeWalletInterface;
  });
  const setup = {
    records,
    host: { restore },
    homeserver: { get: jest.fn(async (): Promise<ArrayBuffer | undefined> => (backup ? file : undefined)) },
    database,
    onRestoring: () => step('say so'),
    addresses: { skipAfterRestore: jest.fn(async (highest: number) => step(`skip after ${highest}`)) },
    randomBytes: (length: number) => new Uint8Array(length).fill(3),
    loadSigner: async () => phone.signer,
    saveSignerId: async (_publicKey: string, id: string, sinceMs = Date.now()) => {
      step('save signer ID');
      phone.signer = { id, sinceMs };
    },
  };
  return { setup, phone, database, records, restore, fileHash: bytesToHex(sha256(new Uint8Array(file))) };
}

const STEPS = ['say so', 'skip after 7', 'save signer ID', 'restore with 1 contacts', 'save joined'];

beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

describe('restoreApp', () => {
  it('writes the rows before Paykit is restored, and puts the app on record last', async () => {
    const { setup, phone, records, restore } = setUp();
    const wallet = await restoreApp(setup, ANA);
    expect(toHex(await wallet!.appId())).toBe(APP_ID);
    expect(phone.steps).toEqual(STEPS);
    expect(restore.mock.calls[0]![1]).toEqual(new Uint8Array([123, 125]).buffer);
    expect(phone.signer).toEqual(BACKUP_SIGNER);
    const restoredAtMs = expect.any(Number);
    expect(records.load(ANA.publicKey)).toEqual({ step: 'joined', publicKey: ANA.publicKey, appId: APP_ID, restoredAtMs });
  });

  it.each(STEPS)('can run again after the app ended at: %s', async (step) => {
    const { setup, phone, records, database } = setUp();
    phone.failAt = step;
    await expect(restoreApp(setup, ANA)).rejects.toThrow();
    expect(records.load(ANA.publicKey)).toBeUndefined();
    // An open wallet that nobody got would block the next try.
    expect(phone.shutdowns).toBe(step === 'save joined' ? 1 : 0);

    phone.failAt = '';
    expect(await restoreApp(setup, ANA)).toBeDefined();
    expect(records.load(ANA.publicKey)).toMatchObject({ step: 'joined' });
    expect(readAppRows(database)).toEqual(ROWS);
  });

  it('replaces an older signer ID on this phone', async () => {
    const { setup, phone } = setUp({ signer: OLDER_SIGNER });
    await restoreApp(setup, ANA);
    expect(phone.signer).toEqual(BACKUP_SIGNER);
  });

  it('keeps a newer signer ID on this phone', async () => {
    const { setup, phone } = setUp({ signer: NEWER_SIGNER });
    await restoreApp(setup, ANA);
    expect(phone.signer).toEqual(NEWER_SIGNER);
  });

  it('keeps the signer ID of this phone when the backup has none', async () => {
    const { setup, phone } = setUp({ signer: OLDER_SIGNER, backup: { signer: undefined } });
    await restoreApp(setup, ANA);
    expect(phone.signer).toEqual(OLDER_SIGNER);
    expect(phone.steps).not.toContain('save signer ID');
  });

  it('does nothing without a backup', async () => {
    const { setup, phone } = setUp({ backup: null });
    expect(await restoreApp(setup, ANA)).toBeUndefined();
    expect(phone.steps).toEqual([]);
  });

  const { publicKey } = ANA;
  const PREPARED = { step: 'prepared', publicKey, reference: '01', auth: {} as AuthValues } as const;

  it.each<EnrolmentRecord>([
    { step: 'accepted', publicKey, reference: '01' },
    { step: 'joined', publicKey, appId: APP_ID },
  ])('does not look for a backup with this on record: %j', async (record) => {
    const { setup, phone } = setUp({ record });
    expect(await restoreApp(setup, ANA)).toBeUndefined();
    expect(setup.homeserver.get).not.toHaveBeenCalled();
    expect(phone.steps).toEqual([]);
  });

  it.each<EnrolmentRecord>([{ step: 'started', publicKey, reference: '01' }, PREPARED])(
    'takes the backup that another phone made over an unfinished enrolment: %j',
    async (record) => {
      const { setup, records } = setUp({ record });
      expect(await restoreApp(setup, ANA)).toBeDefined();
      expect(records.load(publicKey)).toMatchObject({ step: 'joined', publicKey, appId: APP_ID });
    },
  );

  it('goes on with a new app while the backup is still the one that it may replace', async () => {
    const { setup, phone, records, fileHash } = setUp();
    for (const mayReplace of [{ appId: APP_ID }, { fileHash }]) {
      records.save({ ...PREPARED, mayReplace });
      phone.steps.length = 0;
      expect(await restoreApp(setup, ANA)).toBeUndefined();
      expect(phone.steps).toEqual([]);
      expect(records.load(publicKey)).toEqual({ ...PREPARED, mayReplace });
    }
  });

  it.each<ReplaceableBackup>([{ appId: '0d'.repeat(16) }, { fileHash: '0d'.repeat(32) }])(
    'restores a backup that took the place of the one that the new app may replace: %j',
    async (mayReplace) => {
      const { setup, records } = setUp({ record: { ...PREPARED, mayReplace } });
      expect(await restoreApp(setup, ANA)).toBeDefined();
      expect(records.load(publicKey)).toMatchObject({ step: 'joined', appId: APP_ID });
      expect(records.load(publicKey)?.mayReplace).toBeUndefined();
    },
  );

  it('goes on with an unfinished enrolment when there is no backup', async () => {
    const { setup, records } = setUp({ record: PREPARED, backup: null });
    expect(await restoreApp(setup, ANA)).toBeUndefined();
    expect(records.load(publicKey)).toEqual(PREPARED);
  });

  it('refuses a file that does not open, and changes nothing', async () => {
    const { setup, phone, fileHash } = setUp();
    const identity = { ...ANA, secret: new Uint8Array(32) };
    await expect(restoreApp(setup, identity)).rejects.toMatchObject({ failure: 'backup-unusable', fileHash });
    expect(phone.steps).toEqual([]);
  });

  it.each([
    new WalletError.InvalidInput({ field: 'backup' }),
    new WalletError.Recovery(failure('backup_unusable')),
    new WalletError.Recovery(failure('backup_outdated')),
  ])('says which file Paykit refused for good: %s', async (error) => {
    const { setup, restore, records, fileHash } = setUp();
    restore.mockRejectedValueOnce(error);
    await expect(restoreApp(setup, ANA)).rejects.toMatchObject({ failure: 'backup-unusable', fileHash });
    expect(records.load(ANA.publicKey)).toBeUndefined();
  });
});

describe('replaceApp', () => {
  const { publicKey } = ANA;
  const OTHER_APP_ID = '0d'.repeat(16);
  const NEW_ENROLMENT = { step: 'started', publicKey, reference: '03'.repeat(16) };

  it.each<EnrolmentRecord>([
    { step: 'joined', publicKey, appId: OTHER_APP_ID },
    { step: 'accepted', publicKey, reference: '01' },
    { step: 'started', publicKey, reference: '01', mayReplace: { appId: OTHER_APP_ID } },
  ])('restores the backup of another app over this on record: %j', async (record) => {
    const { setup, records } = setUp({ record });
    expect(await replaceApp(setup, ANA)).toBeDefined();
    expect(records.load(publicKey)).toMatchObject({ step: 'joined', appId: APP_ID });
  });

  it('starts a new app in place of the removed one, and lets it replace that backup', async () => {
    const { setup, records, restore } = setUp({ joined: APP_ID });
    expect(await replaceApp(setup, ANA)).toBeUndefined();
    expect(restore).not.toHaveBeenCalled();
    expect(records.load(publicKey)).toEqual({ ...NEW_ENROLMENT, mayReplace: { appId: APP_ID } });
  });

  it('starts a new app without a backup, which may not replace one that another app makes meanwhile', async () => {
    const { setup, records } = setUp({ joined: APP_ID, backup: null });
    expect(await replaceApp(setup, ANA)).toBeUndefined();
    expect(records.load(publicKey)).toEqual({ ...NEW_ENROLMENT, mayReplace: { appId: APP_ID } });
  });

  it('keeps what the new app may replace when its enrolment was refused', async () => {
    const { setup, records, fileHash } = setUp();
    records.save({ step: 'started', publicKey, reference: '01', mayReplace: { fileHash } });
    expect(await replaceApp(setup, ANA)).toBeUndefined();
    expect(records.load(publicKey)).toEqual({ ...NEW_ENROLMENT, mayReplace: { fileHash } });
  });

  it('keeps what is on record when the file does not open', async () => {
    const { setup, records } = setUp({ joined: APP_ID });
    const identity = { ...ANA, secret: new Uint8Array(32) };
    await expect(replaceApp(setup, identity)).rejects.toMatchObject({ failure: 'backup-unusable' });
    expect(records.load(publicKey)).toMatchObject({ step: 'joined', appId: APP_ID });
  });
});

describe('takeAppBack', () => {
  it('merges the rows, skips addresses and takes the newer signer ID', async () => {
    const { setup, phone, database } = setUp({ joined: APP_ID, signer: OLDER_SIGNER });
    writeAppRows(database, { ...NO_ROWS, contacts: [{ pubky: 'cleo', name: 'Cleo', linked: 0 }] });
    await takeAppBack(setup, ANA);
    expect(phone.steps).toEqual(['save joined', ...STEPS.map((step) => step.replace('1 contacts', '2 contacts'))]);
    expect(phone.signer).toEqual(BACKUP_SIGNER);
    expect(readAppRows(database).contacts).toEqual([{ pubky: 'cleo', name: 'Cleo', linked: 0 }, ...ROWS.contacts]);
  });

  it('keeps a newer signer ID on this phone', async () => {
    const { setup, phone } = setUp({ joined: APP_ID, signer: NEWER_SIGNER });
    await takeAppBack(setup, ANA);
    expect(phone.signer).toEqual(NEWER_SIGNER);
  });

  it('has the restore on record before Paykit starts, for a launch after a crash', async () => {
    const { setup, phone, records } = setUp({ joined: APP_ID });
    phone.failAt = 'restore with 1 contacts';
    await expect(takeAppBack(setup, ANA)).rejects.toThrow();
    expect(records.load(ANA.publicKey)).toMatchObject({ step: 'joined', appId: APP_ID, restoredAtMs: expect.any(Number) });
  });

  it.each([
    ['is of another app', { joined: '0d'.repeat(16) }],
    ['is not there', { joined: APP_ID, backup: null }],
  ])('changes nothing when the backup %s', async (_name, options) => {
    const { setup, phone } = setUp(options);
    await expect(takeAppBack(setup, ANA)).rejects.toMatchObject({ failure: 'backup-unusable' });
    expect(phone.steps).toEqual([]);
  });
});
