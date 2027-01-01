import wdkConfig from '../../../wdk.config.js';

// The worklet holds the keys, and this list is all the app can ask it to do.
// Adding a method here is a security decision, not a formality: some of them
// sign. wdk.config.js says why each one is there.
describe('WDK methods the app may call', () => {
  it('are exactly these', () => {
    expect(wdkConfig.allowedMethods).toEqual({
      ethereum: {
        methods: [
          'getAddress',
          'getBalance',
          'getTokenBalance',
          'getTokenBalances',
          'quoteSendTransaction',
          'sendTransaction',
          'quoteTransfer',
          'transfer',
          'getTransaction',
          'signTransaction',
          'signTypedData',
        ],
      },
      bitcoin: {
        methods: [
          'getAddress',
          'getBalance',
          'quoteSendTransaction',
          'sendTransaction',
          'signTransaction',
          'getTransfers',
          'getMaxSpendable',
        ],
      },
    });
  });

  it('cover every network in the bundle: one without a list would allow any method', () => {
    expect(Object.keys(wdkConfig.allowedMethods ?? {}).sort()).toEqual(Object.keys(wdkConfig.networks).sort());
  });
});
