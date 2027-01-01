// Restoring deletes the stored wallet, so a bad phrase must stop first.
import { replaceWallet } from '../useWalletLifecycle';

jest.mock('@tetherto/wdk-react-native-core', () => ({
  BaseAsset: class {},
  createSecureStorage: () => ({ hasWallet: async () => true }),
}));

// A public BIP-39 test vector.
const VALID = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

function fakeManager() {
  const calls: string[] = [];
  return {
    calls,
    beforeReplace: async () => void calls.push('before'),
    manager: {
      status: 'UNLOCKED' as const,
      lock: async () => void calls.push('lock'),
      deleteWallet: async () => void calls.push('delete'),
      restoreWallet: async () => {
        calls.push('restore');
        return 'wallet';
      },
    },
  };
}

describe('replaceWallet', () => {
  it.each([
    ['a misspelled word', VALID.replace('sausage', 'sausagge')],
    ['a wrong checksum', 'abandon '.repeat(12)],
    ['a missing word', VALID.replace('legal ', '')],
  ])('changes nothing for %s', async (_name, phrase) => {
    const { calls, manager, beforeReplace } = fakeManager();
    await expect(replaceWallet(manager, phrase, beforeReplace)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('runs the callback before it replaces the stored wallet', async () => {
    const { calls, manager, beforeReplace } = fakeManager();
    await replaceWallet(manager, VALID, beforeReplace);
    expect(calls).toEqual(['before', 'lock', 'delete', 'restore']);
  });

  it('keeps the stored wallet when the callback fails', async () => {
    const { calls, manager } = fakeManager();
    const beforeReplace = () => Promise.reject(new Error('storage'));
    await expect(replaceWallet(manager, VALID, beforeReplace)).rejects.toThrow('storage');
    expect(calls).toEqual([]);
  });
});
