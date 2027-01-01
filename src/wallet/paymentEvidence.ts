// What an Ethereum transaction did, read from what WDK or a node answers.
//
// - Activity follows our own sends with WDK's `getTransaction`
//   (./useActivity.ts).
// - Paykit payments in USD₮ read the Transfer event in the receipt's logs
//   (src/paykit/method/usdt): the payer for its proof, the payee to check one.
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

/** keccak256("Transfer(address,address,uint256)"): topic 0 of every ERC-20 Transfer log. */
export const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/** One log of a transaction receipt. */
export type EvmLog = { address: string; topics: string[]; data: string };

/** An ERC-20 Transfer event read from one log. Addresses lowercase. */
export type Erc20Transfer = { token: string; from: string; to: string; amount: bigint };

const TOPIC_ADDRESS = /^0x0{24}([0-9a-fA-F]{40})$/;

/** The Transfer event in `log`, or undefined if the log is anything else. */
export function erc20TransferFromLog(log: EvmLog | undefined): Erc20Transfer | undefined {
  if (!log || log.topics.length !== 3 || log.topics[0]?.toLowerCase() !== ERC20_TRANSFER_TOPIC) return undefined;
  const from = TOPIC_ADDRESS.exec(log.topics[1] ?? '')?.[1];
  const to = TOPIC_ADDRESS.exec(log.topics[2] ?? '')?.[1];
  if (!from || !to || !/^0x[0-9a-fA-F]{1,64}$/.test(log.data)) return undefined;
  return { token: log.address.toLowerCase(), from: `0x${from.toLowerCase()}`, to: `0x${to.toLowerCase()}`, amount: BigInt(log.data) };
}

/**
 * The payer's side: the receipt-relative index of the Transfer that sent
 * `amount` of `token` from `from` to `to`, for the proof's
 * `receipt_log_index`. Undefined if the receipt has no such log.
 */
export function findErc20TransferLog(logs: EvmLog[], expected: { token: string; from: string; to: string; amount: bigint }): number | undefined {
  const index = logs.findIndex((log) => {
    const transfer = erc20TransferFromLog(log);
    return (
      !!transfer &&
      transfer.token === expected.token.toLowerCase() &&
      transfer.from === expected.from.toLowerCase() &&
      transfer.to === expected.to.toLowerCase() &&
      transfer.amount === expected.amount
    );
  });
  return index >= 0 ? index : undefined;
}
