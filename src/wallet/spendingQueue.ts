// One payment at a time from each chain's account.
//
// Two transactions made at the same moment can pick the same coins (Bitcoin)
// or the same nonce (Ethereum), and then only one of them can confirm. So
// everything that spends waits here: the Send screen, the faucet mint and the
// payments of Paykit (src/paykit/method/payer.ts).
import { createSerialQueue, type SerialQueue } from '../serialQueue';
import type { Chain } from './assets';

const queues: Record<Chain, SerialQueue> = { bitcoin: createSerialQueue(), ethereum: createSerialQueue() };

/** Longer than a payment of Paykit normally holds its turn, which is about 20 seconds at most. */
const LONGEST_WAIT_MS = 30_000;

/** The turn did not come in time, so nothing was sent. */
export class StillSendingError extends Error {
  constructor() {
    super('Another payment is still being sent');
    this.name = 'StillSendingError';
  }
}

/**
 * Runs `spend` when every earlier one on this chain has ended, also if that
 * failed. Throws StillSendingError after `waitMs` without a turn, and then never
 * runs it. A `spend` that has started has no time limit: it may still send, so
 * it keeps its turn until it ends.
 */
export function inSpendingTurn<T>(chain: Chain, spend: () => Promise<T>, waitMs = LONGEST_WAIT_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    let gaveUp = false;
    const timer = setTimeout(() => {
      gaveUp = true;
      reject(new StillSendingError());
    }, waitMs);
    queues[chain](async () => {
      clearTimeout(timer);
      if (!gaveUp) resolve(await spend());
    }).catch(reject);
  });
}
