import { HomeserverError_Tags } from '@synonymdev/react-native-paykit';

import { createWalletHomeserver } from '../../homeserver';
import { FakePubkyClient, pubkyError, serverError } from '../../homeserver/__tests__/fakePubkyClient';
import { identityToPubky } from '../../homeserver/z32';
import { readBackupFile, replaceBackupFile } from '../backupFile';

const PUBKY = identityToPubky(new Uint8Array(32).fill(1).buffer);

function setUp() {
  const client = new FakePubkyClient(PUBKY);
  const onSessionRejected = jest.fn();
  const homeserver = createWalletHomeserver({
    client,
    session: async () => ({ secret: 'test-secret', homeserver: 'test-homeserver' }),
    sessionIsCurrent: async () => true,
    onSessionRejected,
  });
  return { client, homeserver, onSessionRejected };
}

const UNAVAILABLE = { tag: HomeserverError_Tags.Unavailable };

it('replaces the one file, and reads it back', async () => {
  const { client, homeserver } = setUp();
  await replaceBackupFile(homeserver, PUBKY, Uint8Array.of(1));
  // A view into a larger buffer: only its own bytes count.
  await replaceBackupFile(homeserver, PUBKY, Uint8Array.of(0, 2, 3).subarray(1));
  expect([...client.files.keys()]).toEqual(['/priv/paykit-wdk-wallet/v1/backup']);
  expect(await readBackupFile(homeserver, PUBKY)).toEqual(Uint8Array.of(2, 3));
});

it('answers undefined when there is no backup for sure', async () => {
  const { homeserver, onSessionRejected } = setUp();
  expect(await readBackupFile(homeserver, PUBKY)).toBeUndefined();
  expect(onSessionRejected).not.toHaveBeenCalled();
});

it('is not sure when the homeserver does not know the grant, and reports the session', async () => {
  const { client, homeserver, onSessionRejected } = setUp();
  client.knowsGrant = false;
  await expect(readBackupFile(homeserver, PUBKY)).rejects.toMatchObject(UNAVAILABLE);
  expect(onSessionRejected).toHaveBeenCalledWith(PUBKY);
});

it('is not sure after a lost connection or an error of the homeserver', async () => {
  const { client, homeserver } = setUp();
  client.fail('sessionGetBytes', pubkyError({ kind: 'transport' }), serverError(500), serverError(404));
  client.fail('sessionExists', pubkyError({ kind: 'transport' }));
  for (let i = 0; i < 3; i += 1) await expect(readBackupFile(homeserver, PUBKY)).rejects.toMatchObject(UNAVAILABLE);
});

it('does not replace the backup with one that is too large to read', async () => {
  const { client, homeserver } = setUp();
  await expect(replaceBackupFile(homeserver, PUBKY, new Uint8Array(5 * 1024 * 1024 + 1))).rejects.toThrow();
  expect(client.files.size).toBe(0);
});
