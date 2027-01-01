// What the payment method reads from the Bitcoin network, through esplora.
//
// Every function throws when esplora does not answer, or answers something
// else than expected. "I don't know" must never look like "not paid".
import { readEsplora } from '../../../wallet/esplora';
import { HttpStatusError } from '../../../wallet/http';

/** An output of an earlier transaction, which a later one can spend. */
export type Outpoint = { txid: string; vout: number };

type Transaction = {
  txid: string;
  vout: { scriptpubkey: string; value: number }[];
  status: { confirmed: boolean; block_height?: number; block_time?: number };
};

/** Whether a block or the mempool has the transaction. */
export async function isTransactionKnown(txid: string): Promise<boolean> {
  const transaction = (await readUnlessMissing(`/tx/${txid}`)) as Partial<Transaction> | null | undefined;
  if (transaction === undefined) return false;
  if (transaction?.txid !== txid) throw unexpected();
  return true;
}

/** A block this deep is not expected to be replaced any more. */
const FINAL_CONFIRMATIONS = 6;

/**
 * Whether a transaction other than `txid` spent the output. "For good" means in
 * a block that is deep enough to last: then `txid` can never confirm.
 */
export async function spentByAnother({ txid: previous, vout }: Outpoint, txid: string): Promise<'no' | 'for now' | 'for good' | 'unknown'> {
  const answer = (await readUnlessMissing(`/tx/${previous}/outspend/${vout}`)) as {
    spent?: unknown;
    txid?: unknown;
    status?: { confirmed?: unknown; block_height?: unknown };
  } | null | undefined;
  // The API of the bitkit-regtest build does not have this route. The payer still
  // sends again there, or it never could, so it may replace another transaction.
  if (answer === undefined) return 'unknown';
  if (typeof answer?.spent !== 'boolean') throw unexpected();
  if (!answer.spent) return 'no';
  if (typeof answer.txid !== 'string' || typeof answer.status?.confirmed !== 'boolean') throw unexpected();
  if (answer.txid === txid) return 'no';
  if (!answer.status.confirmed) return 'for now';
  const height = answer.status.block_height;
  const tip = await readEsplora('/blocks/tip/height');
  if (typeof height !== 'number' || typeof tip !== 'number') throw unexpected();
  return tip - height + 1 >= FINAL_CONFIRMATIONS ? 'for good' : 'for now';
}

/** Whether a block or the mempool has any transaction of the address. */
export async function hasTransactions(address: string): Promise<boolean> {
  const { confirmed, unconfirmed } = await countTransactions(address);
  return confirmed + unconfirmed > 0;
}

/**
 * When the address had received `amount`, in ms: the time of the block that
 * completes the sum. Undefined while the confirmed payments add up to less.
 * An output counts also after it was spent, or a payee that moves its money
 * could no longer credit the payment.
 */
export async function timeReceived(address: string, script: string, amount: bigint): Promise<number | undefined> {
  let sum = 0n;
  for (const { vout, status } of await confirmedTransactions(address)) {
    for (const output of vout) {
      if (output.scriptpubkey === script) sum += BigInt(output.value);
    }
    if (sum >= amount) return status.block_time! * 1000;
  }
  return undefined;
}

/** All of them, oldest block first. */
async function confirmedTransactions(address: string): Promise<Transaction[]> {
  const found = new Map<string, Transaction>();
  const readPage = async (path: string) => {
    for (const transaction of confirmedOnPage(await readEsplora(path))) found.set(transaction.txid, transaction);
  };

  // Pages start with the newest, so a missing page would hide the oldest
  // payments and give a wrong time. The count shows that none is missing. It is
  // read after the first page, so that a new block in between shows too.
  await readPage(`/address/${address}/txs`);
  const { confirmed: total } = await countTransactions(address);
  let before = 0;
  while (found.size < total && found.size > before) {
    before = found.size;
    const last = [...found.keys()].at(-1);
    await readPage(`/address/${address}/txs/chain/${last}`);
  }
  if (found.size !== total) throw new Error('esplora did not list every transaction');
  return [...found.values()].sort((a, b) => a.status.block_height! - b.status.block_height!);
}

function confirmedOnPage(page: unknown): Transaction[] {
  if (!Array.isArray(page)) throw unexpected();
  const confirmed = (page as Transaction[]).filter((transaction) => transaction?.status?.confirmed === true);
  for (const { txid, vout, status } of confirmed) {
    const readable =
      typeof txid === 'string' &&
      Number.isSafeInteger(status.block_height) &&
      Number.isSafeInteger(status.block_time) &&
      Array.isArray(vout) &&
      vout.every((output) => Number.isSafeInteger(output?.value));
    if (!readable) throw unexpected();
  }
  return confirmed;
}

async function countTransactions(address: string): Promise<{ confirmed: number; unconfirmed: number }> {
  const answer = (await readEsplora(`/address/${address}`)) as {
    chain_stats?: { tx_count?: unknown };
    mempool_stats?: { tx_count?: unknown };
  } | null;
  const confirmed = answer?.chain_stats?.tx_count;
  const unconfirmed = answer?.mempool_stats?.tx_count;
  if (typeof confirmed !== 'number' || typeof unconfirmed !== 'number') throw unexpected();
  return { confirmed, unconfirmed };
}

/** Undefined when esplora answers 404. */
async function readUnlessMissing(path: string): Promise<unknown> {
  try {
    return await readEsplora(path);
  } catch (error) {
    if (error instanceof HttpStatusError && error.status === 404) return undefined;
    throw error;
  }
}

function unexpected(): Error {
  return new Error('esplora gave an answer that this app cannot read');
}
