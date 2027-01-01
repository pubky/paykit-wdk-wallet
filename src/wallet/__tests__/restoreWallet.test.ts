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
  ])('does not lock or delete the stored wallet for %s', async (_name, phrase) => {
    const { calls, manager } = fakeManager();
    await expect(replaceWallet(manager, phrase)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('replaces the stored wallet with a valid phrase', async () => {
    const { calls, manager } = fakeManager();
    await replaceWallet(manager, VALID);
    expect(calls).toEqual(['lock', 'delete', 'restore']);
  });
});
