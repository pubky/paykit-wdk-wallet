import { HomeserverError, HomeserverError_Tags } from '@synonymdev/react-native-paykit';

import { createWalletHomeserver } from '../walletHomeserver';
import { identityToPubky } from '../z32';
import { FakePubkyClient, pubkyError, serverError } from './fakePubkyClient';
import { describeWalletHomeserverContract } from './homeserverContract';

const { Refused, Timeout, TooLarge, Unavailable } = HomeserverError_Tags;

const IDENTITY = new Uint8Array(32).fill(1).buffer;
const STRANGER = new Uint8Array(32).fill(2).buffer;
const PUBKY = identityToPubky(IDENTITY);
const SESSION = { secret: 'test-secret', homeserver: 'test-homeserver' };
const LIMIT_MS = 10_000n;
const FILE = '/priv/app/file';
const FOLDER = '/priv/app/';

function setUp() {
  const client = new FakePubkyClient(PUBKY);
  const sessionIsCurrent = jest.fn(async () => true);
  const onSessionRejected = jest.fn();
  const homeserver = createWalletHomeserver({
    client,
    session: async (pubky) => (pubky === PUBKY ? SESSION : undefined),
    sessionIsCurrent,
    onSessionRejected,
    maxReadBytes: 4,
  });
  return { client, homeserver, sessionIsCurrent, onSessionRejected };
}

/** Makes the next `method` call wait until the returned function is called. */
function hold(client: FakePubkyClient, method: 'sessionGetBytes' | 'sessionPutBytes') {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const original = client[method].bind(client) as (...args: string[]) => Promise<never>;
  jest.spyOn(client, method).mockImplementationOnce(async (...args: string[]) => {
    await released;
    return original(...args);
  });
  return release;
}

const failsWith = (call: Promise<unknown>, tag: HomeserverError_Tags) => expect(call).rejects.toMatchObject({ tag });

describeWalletHomeserverContract('createWalletHomeserver', () => ({
  homeserver: setUp().homeserver,
  identity: IDENTITY,
  stranger: STRANGER,
}));

describe('get', () => {
  it('reads /pub/ publicly, even while the session queue is busy', async () => {
    const { client, homeserver } = setUp();
    client.addFile('/pub/app/file', 1);
    client.addFile(FILE, 2);
    const release = hold(client, 'sessionGetBytes');
    const privateRead = homeserver.get(IDENTITY, FILE, LIMIT_MS);

    await homeserver.get(IDENTITY, '/pub/app/file', LIMIT_MS);
    expect(client.requests).toEqual([`publicGetBytes pubky://${PUBKY}/pub/app/file`]);

    release();
    await privateRead;
  });

  it('calls a file absent only after the session proved to work', async () => {
    const { client, homeserver, onSessionRejected } = setUp();
    expect(await homeserver.get(IDENTITY, FILE, LIMIT_MS)).toBeUndefined();
    expect(client.requests).toEqual([`sessionGetBytes ${FILE}`, `sessionExists ${FILE}`]);
    expect(onSessionRejected).not.toHaveBeenCalled();
  });

  it('does not call a file absent when the homeserver does not know the grant', async () => {
    const { client, homeserver, onSessionRejected } = setUp();
    client.addFile(FILE, 1);
    client.knowsGrant = false;
    await failsWith(homeserver.get(IDENTITY, FILE, LIMIT_MS), Unavailable);
    expect(onSessionRejected).toHaveBeenCalledWith(PUBKY);
  });

  it('does not call a file absent when it is there on the second look, or the look fails', async () => {
    const { client, homeserver } = setUp();
    client.addFile(FILE, 1);
    client.fail('sessionGetBytes', serverError(404), serverError(404));
    await failsWith(homeserver.get(IDENTITY, FILE, LIMIT_MS), Unavailable);

    client.fail('sessionExists', pubkyError({ kind: 'transport' }));
    await failsWith(homeserver.get(IDENTITY, FILE, LIMIT_MS), Unavailable);
  });

  it('reports a rejected session, but not a refused path', async () => {
    const { client, homeserver, onSessionRejected } = setUp();
    client.fail('sessionGetBytes', serverError(403), serverError(401));
    await failsWith(homeserver.get(IDENTITY, FILE, LIMIT_MS), Refused);
    expect(onSessionRejected).not.toHaveBeenCalled();
    await failsWith(homeserver.get(IDENTITY, FILE, LIMIT_MS), Unavailable);
    expect(onSessionRejected).toHaveBeenCalledTimes(1);
  });

  it.each([FILE, '/pub/app/file'])('refuses a body over the limit from %s', async (path) => {
    const { client, homeserver } = setUp();
    client.addFile(path, 1, 2, 3, 4);
    expect((await homeserver.get(IDENTITY, path, LIMIT_MS))?.byteLength).toBe(4);
    client.addFile(path, 1, 2, 3, 4, 5);
    await expect(homeserver.get(IDENTITY, path, LIMIT_MS)).rejects.toMatchObject({
      tag: TooLarge,
      inner: { limit: 4n },
    });
  });
});

describe('list', () => {
  it('asks for pages until one is empty', async () => {
    const { client, homeserver } = setUp();
    for (const name of ['a', 'b', 'c', 'd']) client.addFile(FOLDER + name, 1);
    expect(await homeserver.list(IDENTITY, FOLDER)).toEqual(['a', 'b', 'c', 'd']);
    expect(client.requests).toHaveLength(3);
  });

  it('does not call a folder empty when the homeserver does not know the grant', async () => {
    const { client, homeserver } = setUp();
    client.knowsGrant = false;
    await failsWith(homeserver.list(IDENTITY, FOLDER), Unavailable);
  });

  it.each([
    ['a 404', serverError(404), Unavailable],
    ['a refusal', serverError(403), Refused],
    ['a lost connection', pubkyError({ kind: 'transport' }), Unavailable],
  ])('fails as a whole after %s on a later page', async (_name, error, tag) => {
    const { client, homeserver } = setUp();
    for (const name of ['a', 'b', 'c']) client.addFile(FOLDER + name, 1);
    const firstPage = await client.sessionList(FOLDER, SESSION.secret, { shallow: true });
    jest.spyOn(client, 'sessionList').mockResolvedValueOnce(firstPage).mockRejectedValueOnce(error);
    await failsWith(homeserver.list(IDENTITY, FOLDER), tag);
  });

  it('fails when the cursor does not move', async () => {
    const { client, homeserver } = setUp();
    client.addFile(`${FOLDER}a`, 1);
    const page = await client.sessionList(FOLDER, SESSION.secret, { shallow: true });
    jest.spyOn(client, 'sessionList').mockResolvedValue(page);
    await failsWith(homeserver.list(IDENTITY, FOLDER), Unavailable);
  });
});

describe('put and delete', () => {
  it.each(['put', 'delete_'] as const)('%s tells a write that may have landed from one that did not', async (method) => {
    const { client, homeserver } = setUp();
    const write = () =>
      method === 'put' ? homeserver.put(IDENTITY, FILE, new ArrayBuffer(1)) : homeserver.delete_(IDENTITY, FILE);
    client.fail(
      method === 'put' ? 'sessionPutBytes' : 'sessionDelete',
      serverError(429),
      serverError(500),
      new Error('not from the client'),
    );
    await failsWith(write(), Unavailable);
    await failsWith(write(), Timeout);
    await failsWith(write(), Timeout);
  });

  it('reports a grant that the homeserver does not know', async () => {
    const { client, homeserver, onSessionRejected } = setUp();
    client.knowsGrant = false;
    await failsWith(homeserver.put(IDENTITY, FILE, new ArrayBuffer(1)), Unavailable);
    await failsWith(homeserver.delete_(IDENTITY, FILE), Unavailable);
    expect(onSessionRejected).toHaveBeenCalledTimes(2);
  });
});

describe('waiting', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('answers a write only when its request is over, however long that takes', async () => {
    const { client, homeserver } = setUp();
    const release = hold(client, 'sessionPutBytes');
    const answered = jest.fn();
    const write = homeserver.put(IDENTITY, FILE, new ArrayBuffer(1)).then(answered);

    await jest.advanceTimersByTimeAsync(60_000);
    expect(answered).not.toHaveBeenCalled();

    release();
    await write;
    expect(client.files.has(FILE)).toBe(true);
  });

  it('does not send a request that Paykit no longer waits for', async () => {
    const { client, homeserver } = setUp();
    client.addFile(FILE, 1);
    const release = hold(client, 'sessionGetBytes');
    const running = homeserver.get(IDENTITY, FILE, LIMIT_MS);
    const waiting = [
      homeserver.get(IDENTITY, '/priv/app/late', 2_000n),
      homeserver.put(IDENTITY, '/priv/app/late', new ArrayBuffer(1)),
      homeserver.get(IDENTITY, FILE, 10_001n),
    ];
    const answers = Promise.allSettled(waiting);

    await jest.advanceTimersByTimeAsync(10_000);
    release();
    await running;

    const [read, write, readInTime] = await answers;
    expect(read).toMatchObject({ status: 'rejected', reason: { tag: Timeout } });
    expect(write).toMatchObject({ status: 'rejected', reason: { tag: Timeout } });
    expect(readInTime.status).toBe('fulfilled');
    expect(client.requests).toEqual([`sessionGetBytes ${FILE}`, `sessionGetBytes ${FILE}`]);
  });
});

describe('sessionIsCurrent', () => {
  it("asks about the session's homeserver, and reports the session only when the user has moved", async () => {
    const { homeserver, sessionIsCurrent, onSessionRejected } = setUp();
    expect(await homeserver.sessionIsCurrent(IDENTITY)).toBe(true);
    expect(sessionIsCurrent).toHaveBeenCalledWith(PUBKY, SESSION.homeserver);
    expect(onSessionRejected).not.toHaveBeenCalled();

    sessionIsCurrent.mockResolvedValueOnce(false);
    expect(await homeserver.sessionIsCurrent(IDENTITY)).toBe(false);
    expect(onSessionRejected).toHaveBeenCalledWith(PUBKY);
  });

  it('answers a failed lookup with an error', async () => {
    const { homeserver, sessionIsCurrent, onSessionRejected } = setUp();
    sessionIsCurrent.mockRejectedValueOnce(new HomeserverError.Timeout()).mockRejectedValueOnce(new Error('other'));
    await failsWith(homeserver.sessionIsCurrent(IDENTITY), Timeout);
    await failsWith(homeserver.sessionIsCurrent(IDENTITY), Unavailable);
    expect(onSessionRejected).not.toHaveBeenCalled();
  });
});
