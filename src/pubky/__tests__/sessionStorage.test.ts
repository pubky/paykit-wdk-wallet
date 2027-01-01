import * as SecureStore from 'expo-secure-store';

import { deleteSession, loadSession, saveSession } from '../sessionStorage';

const mockItems = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'after first unlock, this device',
  getItemAsync: jest.fn(async (name: string) => mockItems.get(name) ?? null),
  setItemAsync: jest.fn(async (name: string, value: string) => void mockItems.set(name, value)),
  deleteItemAsync: jest.fn(async (name: string) => void mockItems.delete(name)),
}));

const SESSION = { publicKey: 'ana', homeserver: 'staging', grantSecret: 'secret' };

beforeEach(() => mockItems.clear());

it('saves one session, readable after the first unlock and on this device only', async () => {
  await saveSession(SESSION);
  expect(await loadSession('ana')).toEqual(SESSION);
  expect(SecureStore.setItemAsync).toHaveBeenCalledWith('pubky-session', expect.any(String), {
    keychainAccessible: 'after first unlock, this device',
  });

  await saveSession({ ...SESSION, grantSecret: 'newer' });
  expect(mockItems.size).toBe(1);
  expect(await loadSession('ana')).toMatchObject({ grantSecret: 'newer' });
});

it("finds nothing when there is no session, or only another identity's", async () => {
  expect(await loadSession('ana')).toBeUndefined();
  await saveSession(SESSION);
  expect(await loadSession('ben')).toBeUndefined();
});

it('treats a damaged record as no session', async () => {
  mockItems.set('pubky-session', '{"publicKey":"ana","grantSecret":"sec');
  expect(await loadSession('ana')).toBeUndefined();
});

it('reports a failed read instead of answering that there is no session', async () => {
  jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error('locked'));
  await expect(loadSession('ana')).rejects.toThrow('locked');
});

it('deletes the session', async () => {
  await saveSession(SESSION);
  await deleteSession();
  expect(mockItems.size).toBe(0);
});
