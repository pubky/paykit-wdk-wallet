// Which Pubky calls each account action makes, in what order, and what it
// keeps. The fake answers with the texts of react-native-pubky.
import { PUBKY_CLIENT_ID, STAGING_HOMESERVER } from '../../config/paykit';
import { inSessionQueue } from '../../paykit/homeserver';
import { signIn, signOut, signUp } from '../account';

const PUBKY = 'aihfhgdfshrj8nz9ofo7khayc1mgcqa4wrrdjahs5tmgo4pna3iy';
const SECRET = '5e'.repeat(32);
const NO_HOMESERVER = 'No homeserver found for this public key';
const OFFLINE = 'Request failed: HTTP transport error: error sending request';
const ALREADY_EXISTS = 'signup failure: Request failed: Server responded with an error: 409 Conflict - User already exists';

const { ok, err } = jest.requireActual('@synonymdev/result');

const mockSecureItems = new Map<string, string>();
/** Every call and its arguments, without configureClient's. */
const mockCalls: unknown[][] = [];
/** What the next calls answer, by name. */
let mockAnswers: Record<string, unknown[]>;

jest.mock('@synonymdev/react-native-pubky', () => {
  const answer = (name: string) => async (...args: unknown[]) => {
    mockCalls.push([name, ...args]);
    const next = mockAnswers[name]?.shift();
    if (!next) throw new Error(`Unexpected call: ${name}`);
    return next;
  };
  return {
    configureClient: async () => {
      mockCalls.push(['configureClient']);
      return { isErr: () => false };
    },
    mnemonicPhraseToKeypair: answer('mnemonicPhraseToKeypair'),
    getHomeserver: answer('getHomeserver'),
    signUp: answer('signUp'),
    signIn: answer('signIn'),
    signOut: answer('signOut'),
    republishHomeserver: answer('republishHomeserver'),
  };
});

jest.mock('expo-secure-store', () => ({
  getItemAsync: async (name: string) => mockSecureItems.get(name) ?? null,
  setItemAsync: async (name: string, value: string) => void mockSecureItems.set(name, value),
  deleteItemAsync: async (name: string) => void mockSecureItems.delete(name),
}));

const readPhrase = async () => 'the phrase';
const sessionInfo = ok({ pubky: PUBKY, homeserver: STAGING_HOMESERVER, grant_secret: 'grant' });
const SESSION = { publicKey: PUBKY, homeserver: STAGING_HOMESERVER, grantSecret: 'grant' };

const savedSession = () => [...mockSecureItems.values()].map((value) => JSON.parse(value))[0];
/** The names of the calls, without the two that only prepare. */
const requests = () =>
  mockCalls.map(([name]) => name).filter((name) => name !== 'configureClient' && name !== 'mnemonicPhraseToKeypair');

beforeEach(() => {
  mockSecureItems.clear();
  mockCalls.length = 0;
  mockAnswers = { mnemonicPhraseToKeypair: [ok({ secret_key: SECRET, public_key: PUBKY })] };
});

// First in the file: the client is configured once per process.
it('configures the client before any other call', async () => {
  mockAnswers.signIn = [sessionInfo];
  await signIn(readPhrase);
  expect(mockCalls[0]).toEqual(['configureClient']);
});

describe('signUp', () => {
  it('signs up on staging with the code and keeps the session', async () => {
    mockAnswers.getHomeserver = [err(NO_HOMESERVER)];
    mockAnswers.signUp = [sessionInfo];

    expect(await signUp(readPhrase, 'CODE')).toEqual(SESSION);
    expect(mockCalls).toContainEqual(['signUp', SECRET, STAGING_HOMESERVER, 'CODE', PUBKY_CLIENT_ID]);
    expect(savedSession()).toEqual(SESSION);
  });

  it('does not use the code when the identity has a homeserver', async () => {
    mockAnswers.getHomeserver = [ok('another-homeserver')];
    await expect(signUp(readPhrase, 'CODE')).rejects.toMatchObject({ failure: 'already-exists' });
    expect(requests()).toEqual(['getHomeserver']);
  });

  it('does not use the code when the lookup fails', async () => {
    mockAnswers.getHomeserver = [
      err('Failed to get homeserver: Pkarr operation failed: Failed to resolve the DHT record: x'),
    ];
    await expect(signUp(readPhrase, 'CODE')).rejects.toMatchObject({ failure: 'unreachable' });
    expect(requests()).toEqual(['getHomeserver']);
  });

  it('publishes the homeserver of an account that an earlier sign-up left unpublished', async () => {
    mockAnswers.getHomeserver = [err(NO_HOMESERVER)];
    mockAnswers.signUp = [err(ALREADY_EXISTS)];
    mockAnswers.republishHomeserver = [ok('done')];
    mockAnswers.signIn = [sessionInfo];

    expect(await signUp(readPhrase, 'CODE')).toEqual(SESSION);
    expect(requests()).toEqual(['getHomeserver', 'signUp', 'republishHomeserver', 'signIn']);
    expect(mockCalls).toContainEqual(['republishHomeserver', SECRET, STAGING_HOMESERVER]);
  });

  it('does not sign in when that homeserver cannot be published', async () => {
    mockAnswers.getHomeserver = [err(NO_HOMESERVER)];
    mockAnswers.signUp = [err(ALREADY_EXISTS)];
    mockAnswers.republishHomeserver = [
      err('Failed to republish homeserver: Pkarr operation failed: Failed to publish record to the DHT: x'),
    ];
    await expect(signUp(readPhrase, 'CODE')).rejects.toMatchObject({ failure: 'unreachable' });
    expect(requests()).not.toContain('signIn');
  });

  it('continues with signing in when only that part failed', async () => {
    mockAnswers.getHomeserver = [err(NO_HOMESERVER)];
    mockAnswers.signUp = [err(`signup succeeded but sign in failed: ${OFFLINE}`)];
    mockAnswers.signIn = [sessionInfo];

    expect(await signUp(readPhrase, 'CODE')).toEqual(SESSION);
    expect(requests()).toEqual(['getHomeserver', 'signUp', 'signIn']);
  });

  it('reports a refused code without the text that came with it', async () => {
    mockAnswers.getHomeserver = [err(NO_HOMESERVER)];
    mockAnswers.signUp = [
      err('signup failure: Request failed: Server responded with an error: 401 Unauthorized - Invalid token'),
    ];
    await expect(signUp(readPhrase, 'CODE')).rejects.toMatchObject({
      failure: 'code-refused',
      message: 'Pubky account: code-refused',
    });
    expect(mockSecureItems.size).toBe(0);
  });
});

describe('signIn', () => {
  it('signs in and keeps the session', async () => {
    mockAnswers.signIn = [sessionInfo];
    expect(await signIn(readPhrase)).toEqual(SESSION);
    expect(mockCalls).toContainEqual(['signIn', SECRET, PUBKY_CLIENT_ID]);
    expect(savedSession()).toEqual(SESSION);
  });

  it('never signs up when signing in fails', async () => {
    mockAnswers.signIn = [
      err(`Failed to sign in: Request failed: Invalid request/URI: could not resolve homeserver for ${PUBKY}`),
    ];
    await expect(signIn(readPhrase)).rejects.toMatchObject({ failure: 'no-account' });
    expect(requests()).toEqual(['signIn']);
  });
});

describe('signOut', () => {
  beforeEach(() => mockSecureItems.set('pubky-session', JSON.stringify(SESSION)));

  it('waits for the session calls before it, then ends and deletes the session', async () => {
    let finishEarlierCall = () => {};
    void inSessionQueue(() => new Promise<void>((resolve) => (finishEarlierCall = resolve)));
    mockAnswers.signOut = [ok('Sign out success')];

    const done = signOut(PUBKY);
    await new Promise(setImmediate);
    expect(requests()).toEqual([]);
    expect(savedSession()).toEqual(SESSION);

    finishEarlierCall();
    await done;
    expect(mockCalls).toContainEqual(['signOut', 'grant']);
    expect(mockSecureItems.size).toBe(0);
  });

  it('deletes the session when the homeserver cannot be reached', async () => {
    mockAnswers.signOut = [err(`Failed to import session: ${OFFLINE}`)];
    await signOut(PUBKY);
    expect(mockSecureItems.size).toBe(0);
  });

  it('asks the homeserver nothing when there is no session', async () => {
    mockSecureItems.clear();
    await signOut(PUBKY);
    expect(requests()).toEqual([]);
  });
});
