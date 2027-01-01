// A local record of transactions this app sent, kept in memory.
//
// Blockscout needs a few seconds to index a new Sepolia transaction, and an
// unconfirmed BTC send may not be in Electrum's history immediately. The
// activity list merges these records in until the indexer has the same hash
// (see mergeActivity in ./activity.ts). Lost on restart, which is fine
// where an indexer exists: by then it has caught up. On a chain with no
// indexer (the Arbitrum fork) these records are the only EVM history, and
// a restart loses them. The list keeps only the latest 50 sends, BTC and
// EVM together, so older fork sends drop out of it within a launch too: a
// known gap (docs/BITKIT-USDT-FORK.md, "Known gaps").
//
// Blockscout often lists a Sepolia transaction a minute or more after its
// block. So that the sender does not watch "Pending" all that time,
// useActivity asks WDK for the receipt of a pending Ethereum record and
// marks it here (markSentTransaction).
import type { ActivityItem } from './activity';
import { ASSETS, type AssetId } from './assets';

type Listener = () => void;

let records: ActivityItem[] = [];
const listeners = new Set<Listener>();

export function recordSentTransaction(item: ActivityItem): void {
  records = [item, ...records.filter((r) => r.id !== item.id)].slice(0, 50);
  for (const listener of listeners) listener();
}

/** Records a payment that this app has just sent. */
export function recordOutgoingSend({
  asset,
  hash,
  to,
  ...amounts
}: { asset: AssetId; hash: string; to: string } & Pick<ActivityItem, 'amount' | 'fee' | 'feeIsMaximum'>): void {
  const { chain } = ASSETS[asset];
  recordSentTransaction({
    ...amounts,
    id: `${chain}:${hash}:local:${asset}`,
    chain,
    asset,
    direction: 'out',
    hash,
    counterpartyAddress: to,
    timestamp: Date.now(),
    status: 'pending',
  });
}

/**
 * Set the status of a recorded send, once WDK has its receipt. `feePaid`, if
 * known, replaces the maximum fee recorded when it was sent.
 */
export function markSentTransaction(id: string, status: ActivityItem['status'], feePaid?: bigint): void {
  const record = records.find((r) => r.id === id);
  if (!record || record.status === status) return;
  records = records.map((r) => (r.id === id ? { ...r, status, ...(feePaid !== undefined ? { fee: feePaid, feeIsMaximum: false } : {}) } : r));
  for (const listener of listeners) listener();
}

/** The array is replaced on every change, so it works as a React snapshot. */
export function sentTransactions(): ActivityItem[] {
  return records;
}

export function subscribeSentTransactions(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
