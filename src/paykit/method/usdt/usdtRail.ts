// Pays and checks USD₮ on this build's EVM chain.
//
// The payer signs its proof only after the transfer is in a block, because the
// proof names the transfer's place in the receipt.
//
// A payment counts as soon as its block is on the chain that the node reports.
// A reorganization can still take it back; waiting for `finalized` would rule
// that out, but takes about 15 minutes. That is fine for test money.
import { EVM_CHAIN } from '../../../config/evmChain';
import { EVM_NETWORK } from '../../../config/wdk';
import { parseUnits } from '../../../wallet/amounts';
import { ASSETS } from '../../../wallet/assets';
import { HttpStatusError } from '../../../wallet/http';
import { notSubmitted } from '../notSubmitted';
import type { Payment, PaymentRail, Progress, ProofToCheck, SignedTransaction } from '../rail';
import { withTimeLimit } from '../timeLimit';
import { addressAt, signEvmContractCall, signPaymentProof } from '../wdkAccounts';
import { readAddress } from './address';
import { EvmRpc, RpcError, type Block, type Receipt } from './evmRpc';
import { createProof, erc20PaymentSigner, readProof, settlementIdOf, transferStatement } from './proof';
import { nonceOf, transactionHash, transferCallData } from './transaction';
import { erc20TransferFromLog, findErc20TransferLog, type Erc20Transfer, type EvmLog } from './transferLog';

/** Paykit's amounts have at most this many. */
const MAX_FRACTION_DIGITS = 18;

/** The most that one payment may cost in network fees: 0.01 ETH, in wei. */
const MAX_FEE = 10n ** 16n;

/** The least that a payment offers per gas, before the tip: 1 gwei, in wei. */
const MIN_BASE_FEE_LIMIT = 10n ** 9n;

const ADDRESS_LIMIT_MS = 2_000;

/** How often a transaction is sent while the node is too busy, and the pause in between. */
const BROADCAST_TRIES = 3;
const BROADCAST_PAUSE_MS = 1_000;

export class UsdtRail implements PaymentRail {
  readonly identifier = EVM_CHAIN.endpointId;
  readonly asset = 'usdt';
  readonly statesPayer = true;
  // If two open payments have the same nonce, only one can run, and a payment
  // counts only once it is in a block.
  readonly waitsForEarlier = false;

  private readonly rpc = new EvmRpc(EVM_CHAIN.rpc, EVM_CHAIN.chainId);

  readAddress(payload: string): string | undefined {
    return readAddress(payload);
  }

  async sign(payment: Payment, earlier: SignedTransaction[]): Promise<SignedTransaction> {
    const from = await ownAddress();
    const call = { to: EVM_CHAIN.usdtToken, data: transferCallData(payment.address, payment.amount) };
    const [nodeNonce, gas, latest, maxPriorityFeePerGas, balance] = await Promise.all([
      this.rpc.nextNonce(from),
      this.estimateGas({ from, ...call }),
      this.rpc.block('latest'),
      this.rpc.maxPriorityFeePerGas(),
      this.rpc.balance(from),
      this.rpc.requireOurChain(),
    ]);
    if (latest?.baseFeePerGas === undefined) throw new Error('The node gave no base fee');

    // The node may not list our last transactions yet. With the nonce of one of
    // them, only one of the two payments could run.
    const nonce = Math.max(nodeNonce, ...earlier.map(({ raw }) => nonceOf(raw) + 1));

    // The estimate is for this moment. What is not used is not paid.
    const gasLimit = (gas * 3n) / 2n;
    // Twice the base fee is still enough after five full blocks in a row. But a
    // tiny base fee can grow 500 times within minutes, as on Sepolia, and the
    // payment would be stuck. Here too, what is not used is not paid.
    const twiceBaseFee = latest.baseFeePerGas * 2n;
    const baseFeeLimit = twiceBaseFee > MIN_BASE_FEE_LIMIT ? twiceBaseFee : MIN_BASE_FEE_LIMIT;
    const maxFeePerGas = baseFeeLimit + maxPriorityFeePerGas;
    const maxFee = gasLimit * maxFeePerGas;
    if (maxFee > MAX_FEE) throw notSubmitted('the network fee is too high now');
    // The node would refuse the transaction, and the payment would stay pending.
    if (maxFee > balance) throw notSubmitted('there is not enough ETH for the network fee');

    const raw = await signEvmContractCall({ ...call, nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas });
    // With another nonce the transaction could wait for ever, or take the place of an earlier one.
    if (nonceOf(raw) !== nonce) throw new Error('WDK signed another nonce');
    return { id: transactionHash(raw), raw };
  }

  /** Public nodes limit requests, and `sign` has just made several. So a busy node is asked again. */
  async broadcast(signed: SignedTransaction): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.rpc.sendRawTransaction(signed.raw);
      } catch (error) {
        if (isAlreadyKnown(error)) return;
        if (!isTooBusy(error) || attempt === BROADCAST_TRIES) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, BROADCAST_PAUSE_MS));
    }
  }

  async progress(payment: Payment, signed: SignedTransaction): Promise<Progress> {
    const receipt = await this.receiptOnOurChain(signed.id);
    // No receipt proves nothing: nodes drop old ones, also of a payment that succeeded.
    if (!receipt) return this.waiting(signed);
    if (!receipt.succeeded) return (await this.isFinal(receipt)) ? { state: 'failed' } : this.waiting(signed);
    const block = await this.currentBlockOf(receipt);
    if (!block) return this.waiting(signed);
    return { state: 'paid', proof: await this.prove(payment, signed.id, receipt.logs), paidAtMs: block.timeMs };
  }

  /** The checks and their order are the spec's, "The payee's checks". */
  async verify(check: ProofToCheck): Promise<number | undefined> {
    const proof = readProof(check.proof, EVM_CHAIN.chainId);
    if (!proof) return undefined;
    const signer = erc20PaymentSigner(transferStatement(EVM_CHAIN, check, proof), proof.signature);
    if (!signer) return undefined;

    const receipt = await this.receiptOnOurChain(proof.transaction_hash);
    if (!receipt) throw new Error('The transaction is not in a block yet');
    const block = await this.currentBlockOf(receipt);
    if (!block) throw new Error("The transaction's block is not on the current chain");
    if (!receipt.succeeded) return undefined;

    const transfer = usdtTransferIn(receipt.logs[Number(proof.receipt_log_index)]);
    if (!transfer) return undefined;
    // A payload decides alone. Without one, the payer used our public address,
    // and this wallet has only ever offered one.
    const recipient = check.payload === undefined ? await ownAddress() : readAddress(check.payload);
    if (transfer.to !== recipient) return undefined;
    if (transfer.from !== signer) return undefined;
    return paysExpectedAmount(transfer.amount, check) ? block.timeMs : undefined;
  }

  /** A proof that `verify` confirms is signed by the account that paid, for this payer. */
  async paidBy(check: ProofToCheck): Promise<boolean> {
    return (await this.verify(check)) !== undefined;
  }

  settlementId(proof: unknown): Uint8Array | undefined {
    const read = readProof(proof, EVM_CHAIN.chainId);
    return read && settlementIdOf(read);
  }

  /** Once the node counts our nonce as used, it has this transaction, or another one took the nonce. */
  private async waiting({ raw }: SignedTransaction): Promise<Progress> {
    return { state: 'waiting', sendAgain: (await this.rpc.nextNonce(await ownAddress())) <= nonceOf(raw) };
  }

  private async estimateGas(call: { from: string; to: string; data: string }): Promise<bigint> {
    try {
      return await this.rpc.estimateGas(call);
    } catch (error) {
      if (isRevert(error)) throw notSubmitted('the token refuses this transfer, for example because the balance is too low');
      throw error;
    }
  }

  private async receiptOnOurChain(hash: string): Promise<Receipt | undefined> {
    const [receipt] = await Promise.all([this.rpc.receipt(hash), this.rpc.requireOurChain()]);
    return receipt;
  }

  /** Undefined when a reorganization has removed the receipt's block. */
  private async currentBlockOf(receipt: Receipt): Promise<Block | undefined> {
    const block = await this.rpc.block(receipt.blockNumber);
    return block?.hash === receipt.blockHash ? block : undefined;
  }

  /** Before that, a reorganization could run the transaction again, and then it might succeed. */
  private async isFinal(receipt: Receipt): Promise<boolean> {
    if (BigInt(receipt.blockNumber) > (await this.rpc.finalizedHeight())) return false;
    return (await this.currentBlockOf(receipt)) !== undefined;
  }

  private async prove(payment: Payment, hash: string, logs: EvmLog[]): Promise<Record<string, string>> {
    const from = await ownAddress();
    const index = findErc20TransferLog(logs, {
      token: EVM_CHAIN.usdtToken,
      from,
      to: payment.address,
      amount: payment.amount,
    });
    if (index === undefined) throw new Error('The transaction made no such transfer');
    const transfer = { transaction_hash: hash, receipt_log_index: String(index) };
    const statement = transferStatement(EVM_CHAIN, payment, transfer);
    const signature = await signPaymentProof(statement);
    // Paykit never asks for a second proof, so a bad one would lose the payment.
    if (erc20PaymentSigner(statement, signature) !== from) throw new Error('The proof does not check out');
    return createProof(EVM_CHAIN.chainId, transfer, signature);
  }
}

/** The account that pays, and the only address where this wallet takes USD₮. Lower case. */
async function ownAddress(): Promise<string> {
  return (await withTimeLimit(ADDRESS_LIMIT_MS, () => addressAt(EVM_NETWORK, 0))).toLowerCase();
}

function usdtTransferIn(log: EvmLog | undefined): Erc20Transfer | undefined {
  const transfer = erc20TransferFromLog(log);
  return transfer?.token === EVM_CHAIN.usdtToken.toLowerCase() ? transfer : undefined;
}

/** A request takes its amount or more. Without one, the payer states exactly what it paid. */
function paysExpectedAmount(received: bigint, { asset, amount, requested }: ProofToCheck): boolean {
  if (asset !== 'usdt') return false;
  // Compared at Paykit's precision, so that no digit is cut off.
  const expected = parseUnits(amount, MAX_FRACTION_DIGITS);
  if (!expected.ok || expected.value <= 0n) return false;
  const paid = received * 10n ** BigInt(MAX_FRACTION_DIGITS - ASSETS.usdt.decimals);
  return requested ? paid >= expected.value : paid === expected.value;
}

/** Code 3 is a revert. Some nodes give it another code. */
function isRevert(error: unknown): boolean {
  return error instanceof RpcError && (error.code === 3 || /revert/i.test(error.message));
}

function isTooBusy(error: unknown): boolean {
  return error instanceof HttpStatusError && error.status === 429;
}

/** The node has these bytes already. Each kind of node says it in its own words. */
function isAlreadyKnown(error: unknown): boolean {
  return error instanceof RpcError && /already ?(known|imported)/i.test(error.message);
}
