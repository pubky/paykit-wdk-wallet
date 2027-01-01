// One payment at a time from each chain's account.
//
// Two transactions made at the same moment can pick the same coins (Bitcoin)
// or the same nonce (Ethereum), and then only one of them can confirm. So
// everything that spends waits here: the Send screen, the faucet mint and the
// payments of Paykit (src/paykit/method/payer.ts).
import { createSerialQueue, type SerialQueue } from '../serialQueue';
import type { Chain } from './assets';

const queues: Record<Chain, SerialQueue> = { bitcoin: createSerialQueue(), ethereum: createSerialQueue() };

/** Runs `spend` when every earlier one on this chain has ended, also if that failed. */
export function inSpendingTurn<T>(chain: Chain, spend: () => Promise<T>): Promise<T> {
  return queues[chain](spend);
}
