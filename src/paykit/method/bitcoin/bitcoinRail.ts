// Pays and checks payments in bitcoin, to P2WPKH addresses of the build's
// network (BTC_CHAIN).
import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';

import { BTC_CHAIN } from '../../../config/btcChain';
import { fromPaykitDecimal } from '../../../wallet/amounts';
import { retryIfElectrumDropped } from '../../../wallet/electrumRetry';
import { fetchBtcFeeRate, fetchBtcTransactionStatus } from '../../../wallet/esplora';
import { notSubmitted } from '../notSubmitted';
import type { Payment, PaymentRail, Progress, ProofToCheck, SignedTransaction } from '../rail';
import { sendBitcoinTransaction, signBitcoinTransaction } from '../wdkAccounts';
import { isTransactionKnown, spentByAnother, timeReceived, type Outpoint } from './bitcoinChain';
import { bitcoinProof, scriptOfProof, settlementIdOf } from './proof';
import { addressOfScript, scriptOf, scriptOfAddress } from './script';

/** In sats per vbyte. A higher rate is more likely a broken fee API than a busy network. */
const MAX_FEE_RATE = 500n;

/**
 * Whether this wallet gave the address with this script to `payer` in a Private
 * Payment List. An address that went out in a request does not count: Paykit
 * then hands over the request's payload. Throws when the record cannot be read.
 */
export type WasGivenInList = (payer: string, script: string) => boolean;

export class BitcoinRail implements PaymentRail {
  readonly identifier = BTC_CHAIN.endpointId;
  readonly asset = 'btc';
  readonly statesPayer = false;
  // An old transaction that pays a higher fee could replace a newer one that
  // spends the same coins, after that one was reported as paid.
  readonly waitsForEarlier = true;

  constructor(private readonly wasGivenInList: WasGivenInList) {}

  readAddress(payload: string): string | undefined {
    return scriptOfAddress(payload) === undefined ? undefined : payload.toLowerCase();
  }

  async sign({ address, amount }: Payment): Promise<SignedTransaction> {
    // Without a rate, WDK would choose one itself, with no limit.
    const feeRate = await fetchBtcFeeRate().catch(() => undefined);
    if (feeRate === undefined) throw notSubmitted('the network fee is not known now');
    if (feeRate > MAX_FEE_RATE) throw notSubmitted('the network fee is too high');

    // The connection is often dead just after the app returns to the front. Signing sends nothing, so it can be repeated.
    const raw = await retryIfElectrumDropped(() => signBitcoinTransaction({ to: address, value: amount, feeRate }));
    const transaction = readTransaction(raw);
    // WDK takes a missing fee out of the payment when there is no change, and the payee could not credit that.
    if (!paysExactly(transaction, address, amount)) throw notSubmitted('the transaction would not pay the exact amount');
    await requireConfirmedCoins(transaction);
    return { id: transaction.id, raw };
  }

  broadcast({ raw }: SignedTransaction): Promise<void> {
    return sendBitcoinTransaction(raw);
  }

  async progress({ address }: Payment, { id, raw }: SignedTransaction): Promise<Progress> {
    if (await isTransactionKnown(id)) return { state: 'paid', proof: bitcoinProof(scriptOf(address), id) };
    const spent = await Promise.all(inputsOf(readTransaction(raw)).map((input) => spentByAnother(input, id)));
    if (spent.includes('for good')) return { state: 'failed' };
    return { state: 'waiting', sendAgain: !spent.includes('for now') };
  }

  /** The checks of the profile, in its order. */
  async verify({ payer, payload, asset, amount, proof }: ProofToCheck): Promise<number | undefined> {
    const script = scriptOfProof(proof);
    if (script === undefined) return undefined;

    const wasForThisPayment =
      payload === undefined ? this.wasGivenInList(payer, script) : scriptOfAddress(payload) === script;
    if (!wasForThisPayment) return undefined;

    if (asset !== 'btc') return undefined;
    const expected = fromPaykitDecimal(amount, 'btc');
    if (!expected.ok || expected.value === 0n) return undefined;

    // BTC_CHAIN names both the endpoint and the esplora server, so they are on the same network.
    const paidAtMs = await timeReceived(addressOfScript(script), script, expected.value);
    // Not a refusal: the rest may still arrive or confirm.
    if (paidAtMs === undefined) throw new Error('The address has not received the whole amount yet');
    return paidAtMs;
  }

  async paidBy(): Promise<boolean> {
    // Paykit does not ask, because of `statesPayer`. "False" would say that somebody else paid.
    throw new Error('A Bitcoin payment does not show who paid');
  }

  settlementId(proof: unknown): Uint8Array | undefined {
    return settlementIdOf(proof);
  }
}

function readTransaction(raw: string): Transaction {
  return Transaction.fromRaw(hex.decode(raw));
}

function paysExactly(transaction: Transaction, address: string, amount: bigint): boolean {
  const script = scriptOf(address);
  const payments = Array.from({ length: transaction.outputsLength }, (_, index) => transaction.getOutput(index)).filter(
    (output) => output.script !== undefined && hex.encode(output.script) === script,
  );
  return payments.length === 1 && payments[0]?.amount === amount;
}

/** An unconfirmed coin can vanish. The payment would then stay open for ever, and block all later ones. */
async function requireConfirmedCoins(transaction: Transaction): Promise<void> {
  const statuses = await Promise.all(inputsOf(transaction).map(({ txid }) => fetchBtcTransactionStatus(txid))).catch(() => [undefined]);
  if (statuses.includes(undefined)) throw notSubmitted('the coins of this wallet cannot be checked now');
  if (statuses.some((status) => !status?.confirmed)) throw notSubmitted('wait until your last transaction is confirmed');
}

function inputsOf(transaction: Transaction): Outpoint[] {
  return Array.from({ length: transaction.inputsLength }, (_, position) => {
    const { txid, index } = transaction.getInput(position);
    if (txid === undefined || index === undefined) throw new Error('The transaction has an input without an outpoint');
    return { txid: hex.encode(txid), vout: index };
  });
}
