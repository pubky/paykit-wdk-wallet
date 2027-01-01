import { readAmount } from '../amounts';

describe('readAmount', () => {
  it('reads the assets of this wallet in their smallest unit', () => {
    expect(readAmount({ asset: 'btc', value: '0.00001' })).toEqual({ asset: 'btc', amount: 1_000n });
    expect(readAmount({ asset: 'usdt', value: '2.5' })).toEqual({ asset: 'usdt', amount: 2_500_000n });
  });

  it.each([
    ['another asset', 'eur', '2'],
    ['an asset in capitals', 'BTC', '2'],
    ['more decimals than the asset has', 'usdt', '0.0000001'],
    ['a text that is no number', 'usdt', '-1'],
  ])('refuses %s', (_name, asset, value) => {
    expect(readAmount({ asset, value })).toBeUndefined();
  });
});
