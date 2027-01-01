// Reading transactions back from what WDK answers.
import { evmTransactionFrom, sendOutcomeOf } from '../paymentEvidence';

describe('evmTransactionFrom', () => {
  it('reads the fee paid, for a reverted transaction too', () => {
    const mined = { finality: 'confirmed', receipt: {} };
    expect(evmTransactionFrom({ ...mined, success: true, fee: '129966' })).toMatchObject({ state: 'succeeded', fee: 129_966n });
    expect(evmTransactionFrom({ ...mined, success: false, fee: '129966' })).toMatchObject({ state: 'failed', fee: 129_966n });
    expect(evmTransactionFrom({ ...mined, success: true, fee: 'junk' })).toMatchObject({ state: 'succeeded', fee: undefined });
  });

  it('tells pending, dropped, failed and unknown apart', () => {
    expect(evmTransactionFrom({ finality: 'pending', receipt: null })).toEqual({ state: 'pending' });
    expect(evmTransactionFrom({ finality: 'dropped' })).toEqual({ state: 'dropped' });
    expect(evmTransactionFrom({ finality: 'confirmed', success: false, receipt: { status: 0 } })).toEqual({ state: 'failed' });
    expect(evmTransactionFrom(undefined)).toEqual({ state: 'unknown' });
  });
});

describe('sendOutcomeOf', () => {
  it('ends a send that was mined, reverted or replaced, and keeps the rest pending', () => {
    expect(sendOutcomeOf({ state: 'succeeded' })).toBe('confirmed');
    expect(sendOutcomeOf({ state: 'failed' })).toBe('failed');
    // Another transaction took its nonce: it will never be mined.
    expect(sendOutcomeOf({ state: 'dropped' })).toBe('failed');
    expect(sendOutcomeOf({ state: 'pending' })).toBeUndefined();
    expect(sendOutcomeOf({ state: 'unknown' })).toBeUndefined();
  });
});
