// What an Ethereum transaction did, read from what WDK's `getTransaction`
// answers. Activity follows our own sends with it (./useActivity.ts).
//
// Pure: no native imports, unit tested.
import { parseBaseUnits } from './amounts';

/** `fee` is the exact network fee paid, in wei, if WDK reported it. A reverted transaction pays too. */
export type EvmTransaction =
  | { state: 'unknown' }
  | { state: 'pending' }
  | { state: 'dropped' }
  | { state: 'failed'; fee?: bigint }
  | { state: 'succeeded'; fee?: bigint };

/**
 * From WDK EVM `getTransaction(hash)` (finality, success and the ethers
 * receipt as JSON). `unknown` covers "not found": a missing receipt is never
 * proof that a payment failed.
 */
export function evmTransactionFrom(result: unknown): EvmTransaction {
  const tx = result as {
    finality?: unknown;
    success?: unknown;
    fee?: unknown;
    receipt?: { status?: unknown } | null;
  } | null;
  if (!tx || typeof tx !== 'object') return { state: 'unknown' };
  if (tx.finality === 'dropped') return { state: 'dropped' };
  if (tx.finality === 'pending' || !tx.receipt) return { state: 'pending' };
  const success = tx.success === true || tx.receipt.status === 1 || tx.receipt.status === '1';
  return { state: success ? 'succeeded' : 'failed', fee: parseBaseUnits(String(tx.fee)) };
}

/**
 * The end state of one of our own Ethereum sends, or undefined while it has
 * none yet. 'dropped' means WDK saw another transaction take its nonce (a
 * replacement), so it can never be mined: that is a failed send too, not
 * one to keep showing as Pending. 'unknown' (not found yet) and 'pending'
 * stay pending and are asked about again.
 */
export function sendOutcomeOf(tx: EvmTransaction): 'confirmed' | 'failed' | undefined {
  if (tx.state === 'succeeded') return 'confirmed';
  if (tx.state === 'failed' || tx.state === 'dropped') return 'failed';
  return undefined;
}
