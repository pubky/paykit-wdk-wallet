// Reading transactions back from what WDK and a node answer.
import { SEPOLIA_USDT } from '../../config/chains';
import {
  ERC20_TRANSFER_TOPIC,
  erc20TransferFromLog,
  evmTransactionFrom,
  findErc20TransferLog,
  sendOutcomeOf,
} from '../paymentEvidence';

const FROM = '0x83a881ddad0f675a3d57d306f3f4e6b352b95cd0';
const TO = '0x6620afba9eb4ae3ca540ce715420ffeb70ba3b0a';
const pad = (a: string) => `0x${'0'.repeat(24)}${a.slice(2)}`;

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

describe('ERC-20 Transfer logs', () => {
  const log = { address: SEPOLIA_USDT, topics: [ERC20_TRANSFER_TOPIC, pad(FROM), pad(TO)], data: `0x${(5_000_000).toString(16).padStart(64, '0')}` };

  it('reads a Transfer event and finds ours by its receipt position', () => {
    expect(erc20TransferFromLog(log)).toEqual({ token: SEPOLIA_USDT.toLowerCase(), from: FROM, to: TO, amount: 5_000_000n });
    expect(erc20TransferFromLog({ ...log, topics: [log.topics[0]!] })).toBeUndefined();
    const approval = { ...log, topics: ['0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925', pad(FROM), pad(TO)] };
    expect(findErc20TransferLog([approval, log], { token: SEPOLIA_USDT, from: FROM, to: TO, amount: 5_000_000n })).toBe(1);
    expect(findErc20TransferLog([log], { token: SEPOLIA_USDT, from: FROM, to: TO, amount: 1n })).toBeUndefined();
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
