// Pays and checks payments in bitcoin, to P2WPKH addresses of the build's
// network (BTC_CHAIN).
import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
import { MethodError } from '@synonymdev/react-native-paykit';

import { BTC_CHAIN } from '../../../config/btcChain';
import { fromPaykitDecimal } from '../../../wallet/amounts';
import { fetchBtcFeeRate } from '../../../wallet/esplora';
import type { Payment, PaymentRail, Progress, ProofToCheck, SignedTransaction } from '../rail';
import { sendBitcoinTransaction, signBitcoinTransaction } from '../wdkAccounts';
import { isSpentByAnother, isTransactionKnown, timeReceived, type Outpoint } from './bitcoinChain';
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

export function createBitcoinRail(wasGivenInList: WasGivenInList): PaymentRail {
  return {
    identifier: BTC_CHAIN.endpointId,
    asset: 'btc',
    fractionDigits: 8,
    statesPayer: false,
    readAddress: (payload) => (scriptOfAddress(payload) === undefined ? undefined : payload.toLowerCase()),
    sign,
    broadcast: ({ raw }) => sendBitcoinTransaction(raw),
    progress,
    verify: (proof) => verify(proof, wasGivenInList),
    async paidBy() {
      // Paykit does not ask, because of `statesPayer`. "False" would say that somebody else paid.
      throw new Error('A Bitcoin payment does not show who paid');
    },
    settlementId: settlementIdOf,
  };
}

async function sign({ address, amount }: Payment): Promise<SignedTransaction> {
  // Without a rate, WDK asks its Electrum server for one.
  const feeRate = await fetchBtcFeeRate().catch(() => undefined);
  if (feeRate !== undefined && feeRate > MAX_FEE_RATE) throw notSubmitted('the network fee is too high');

  const raw = await signBitcoinTransaction({ to: address, value: amount, feeRate });
  const transaction = readTransaction(raw);
  // WDK takes a missing fee out of the payment when there is no change, and the payee could not credit that.
  if (!paysExactly(transaction, address, amount)) throw notSubmitted('the transaction would not pay the exact amount');
  return { id: transaction.id, raw };
}

async function progress({ address }: Payment, { id, raw }: SignedTransaction): Promise<Progress> {
  if (await isTransactionKnown(id)) return { state: 'paid', proof: bitcoinProof(scriptOf(address), id) };
  const conflicts = await Promise.all(inputsOf(readTransaction(raw)).map((input) => isSpentByAnother(input, id)));
  return { state: conflicts.includes(true) ? 'failed' : 'waiting' };
}

/** The checks of the profile, in its order. */
async function verify(
  { payer, payload, asset, amount, proof }: ProofToCheck,
  wasGivenInList: WasGivenInList,
): Promise<number | undefined> {
  const script = scriptOfProof(proof);
  if (script === undefined) return undefined;

  const wasForThisPayment = payload === undefined ? wasGivenInList(payer, script) : scriptOfAddress(payload) === script;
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

function inputsOf(transaction: Transaction): Outpoint[] {
  return Array.from({ length: transaction.inputsLength }, (_, position) => {
    const { txid, index } = transaction.getInput(position);
    if (txid === undefined || index === undefined) throw new Error('The transaction has an input without an outpoint');
    return { txid: hex.encode(txid), vout: index };
  });
}

function notSubmitted(reason: string): MethodError {
  return new MethodError.NotSubmitted({ reason });
}
