// The number must outlive everything but the wallet that the addresses belong to.
import { replaceWallet } from '../../wallet/useWalletLifecycle';
import { clearHighestIssuedAddress, getHighestIssuedAddress, saveHighestIssuedAddress } from '../appSettings';

jest.mock('@tetherto/wdk-react-native-core', () => ({
  BaseAsset: class {},
  createSecureStorage: () => ({ hasWallet: async () => true }),
}));

// A public BIP-39 test vector.
const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

const manager = {
  status: 'UNLOCKED' as const,
  lock: async () => {},
  deleteWallet: async () => {},
  restoreWallet: async () => 'wallet',
};

it('is 0 until an address was given out', () => {
  clearHighestIssuedAddress();
  expect(getHighestIssuedAddress()).toBe(0);
});

it('is forgotten when the wallet is replaced', async () => {
  saveHighestIssuedAddress(5);
  await replaceWallet(manager, PHRASE, async () => {});
  expect(getHighestIssuedAddress()).toBe(0);
});

it('stays when the old wallet could not be deleted', async () => {
  saveHighestIssuedAddress(5);
  const deleteWallet = () => Promise.reject(new Error('storage'));
  await expect(replaceWallet({ ...manager, deleteWallet }, PHRASE, async () => {})).rejects.toThrow('storage');
  expect(getHighestIssuedAddress()).toBe(5);
});
