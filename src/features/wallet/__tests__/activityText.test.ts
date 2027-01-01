import { withBtcChain, withEvmChain } from '../../../config/__tests__/withEnv';
import type { ActivityItem } from '../../../wallet';
import { activityStatusWords, activityTitle, faucetMintSource, isFaucetMint, networkName } from '../activity/activityText';

const base: ActivityItem = {
  id: 'ethereum:0x1:usdt:0',
  chain: 'ethereum',
  asset: 'usdt',
  direction: 'in',
  amount: 1n,
  hash: '0x1',
  status: 'confirmed',
  accountIndex: 0,
};

const btcItem: ActivityItem = { ...base, chain: 'bitcoin', asset: 'btc' };

describe('activity words', () => {
  it('recognises faucet mints, local or indexed', () => {
    expect(isFaucetMint({ ...base, counterpartyAddress: '0x0000000000000000000000000000000000000000' })).toBe(true);
    expect(isFaucetMint({ ...base, id: 'ethereum:0x1:local:faucet' })).toBe(true);
    expect(isFaucetMint({ ...base, counterpartyAddress: '0x83A881Ddad0F675A3d57d306F3F4E6b352b95CD0' })).toBe(false);
    expect(activityTitle({ ...base, id: 'ethereum:0x1:local:faucet' })).toBe('Test USD₮ minted');
  });

  it("names the faucet as a mint's source, and nothing else", () => {
    expect(faucetMintSource({ ...base, id: 'ethereum:0x1:local:faucet' })).toBe('Aave’s Sepolia test-token faucet');
    expect(faucetMintSource({ ...base, counterpartyAddress: '0x83A881Ddad0F675A3d57d306F3F4E6b352b95CD0' })).toBeUndefined();
  });

  it('names sends and receipts', () => {
    expect(activityTitle({ ...base, counterpartyAddress: '0xabc' })).toBe('Received');
    expect(activityTitle({ ...base, direction: 'out' })).toBe('Sent');
  });

  it('describes status', () => {
    expect(activityStatusWords({ ...base, status: 'pending' })).toBe('Pending');
    expect(activityStatusWords(base)).toBe('Confirmed');
    expect(activityStatusWords({ ...base, status: 'failed' })).toBe('Failed');
  });
});

describe('activity words on the local Arbitrum fork', () => {
  const ZERO = '0x0000000000000000000000000000000000000000';
  const fork = () => withEvmChain('arbitrum-fork', () => jest.requireActual<typeof import('../activity/activityText')>('../activity/activityText'));

  it('never calls a zero-address USD₮ transfer a faucet mint (USD₮0 is minted when bridged in)', () => {
    const text = fork();
    expect(text.isFaucetMint({ ...base, counterpartyAddress: ZERO })).toBe(false);
    expect(text.isFaucetMint({ ...base, id: 'ethereum:0x1:local:faucet' })).toBe(false);
    expect(text.activityTitle({ ...base, counterpartyAddress: ZERO })).toBe('Received');
    expect(text.faucetMintSource({ ...base, counterpartyAddress: ZERO })).toBeUndefined();
  });

  it('names the fork as the network, and Bitcoin is unchanged', () => {
    const text = fork();
    expect(text.networkName(base)).toBe('Arbitrum (local fork)');
    expect(text.networkName(btcItem)).toBe('Bitcoin (Mutinynet)');
  });
});

describe('the network an item names', () => {
  it('says Mutinynet and Sepolia in a default build', () => {
    expect(networkName(btcItem)).toBe('Bitcoin (Mutinynet)');
    expect(networkName(base)).toBe('Ethereum (Sepolia)');
  });

  it("says Bitkit's regtest in a regtest build, and Sepolia is unchanged", () => {
    const regtest = withBtcChain('bitkit-regtest', () => jest.requireActual<typeof import('../activity/activityText')>('../activity/activityText'));
    expect(regtest.networkName(btcItem)).toBe('Bitcoin (Bitkit regtest)');
    expect(regtest.networkName(base)).toBe('Ethereum (Sepolia)');
  });
});
