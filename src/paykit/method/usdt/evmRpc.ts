// The JSON-RPC calls that the USD₮ rail needs. Each has its own time limit.
//
// A malformed answer throws: it says nothing about a payment, so it must not
// look like "failed" or "refused". Do not log these errors: a node may repeat
// an address or an amount in its message.
import { fetchJsonWithTimeout } from '../../../wallet/http';
import { isEvmHash32 } from './evmHash';
import type { EvmLog } from './transferLog';

/** Paykit waits 10 seconds for a lookup, and checking a proof takes two requests in a row. */
const REQUEST_LIMIT_MS = 3_000;

const QUANTITY = /^0x[0-9a-fA-F]+$/;

export type Receipt = {
  succeeded: boolean;
  /** As the node wrote it, in hex. */
  blockNumber: string;
  blockHash: string;
  logs: EvmLog[];
};

export type Block = {
  hash: string;
  timeMs: number;
  /** Undefined on a chain without EIP-1559. */
  baseFeePerGas: bigint | undefined;
};

/** The node took the request and answered with an error. */
export class RpcError extends Error {
  constructor(
    readonly code: unknown,
    message: string,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

export class EvmRpc {
  constructor(
    private readonly url: string,
    private readonly chainId: number,
  ) {}

  /** Throws when the node is on another chain: nothing it says is about our payments. */
  async requireOurChain(): Promise<void> {
    if ((await this.quantity('eth_chainId')) !== BigInt(this.chainId)) throw new Error('The node is on another chain');
  }

  /** Undefined when the node has none. It may have dropped an old one, so that does not mean "never mined". */
  async receipt(transactionHash: string): Promise<Receipt | undefined> {
    const result = await this.call('eth_getTransactionReceipt', [transactionHash]);
    return result === null ? undefined : readReceipt(result, transactionHash);
  }

  /** The block at this height of the node's current chain. */
  async block(numberOrTag: string): Promise<Block | undefined> {
    const result = await this.call('eth_getBlockByNumber', [numberOrTag, false]);
    return result === null ? undefined : readBlock(result);
  }

  /** The height of the newest block that no reorganization can remove. */
  async finalizedHeight(): Promise<bigint> {
    const block = (await this.call('eth_getBlockByNumber', ['finalized', false])) as { number?: unknown } | null;
    return readQuantity(block?.number);
  }

  /** The nonce of the account's next transaction, after those that the node has pending. */
  async nextNonce(address: string): Promise<number> {
    return Number(await this.quantity('eth_getTransactionCount', [address, 'pending']));
  }

  /** In wei. */
  balance(address: string): Promise<bigint> {
    return this.quantity('eth_getBalance', [address, 'latest']);
  }

  /** Runs the call without sending it. Throws RpcError when the contract refuses. */
  estimateGas(call: { from: string; to: string; data: string }): Promise<bigint> {
    return this.quantity('eth_estimateGas', [call]);
  }

  maxPriorityFeePerGas(): Promise<bigint> {
    return this.quantity('eth_maxPriorityFeePerGas');
  }

  async sendRawTransaction(raw: string): Promise<void> {
    await this.call('eth_sendRawTransaction', [raw]);
  }

  private async quantity(method: string, params: unknown[] = []): Promise<bigint> {
    return readQuantity(await this.call(method, params));
  }

  private async call(method: string, params: unknown[]): Promise<unknown> {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    const answer = (await fetchJsonWithTimeout(this.url, 'EVM RPC', {
      init: { method: 'POST', body },
      timeoutMs: REQUEST_LIMIT_MS,
    })) as { result?: unknown; error?: { code?: unknown; message?: unknown } } | null;
    if (answer?.error) throw new RpcError(answer.error.code, String(answer.error.message));
    if (answer?.result === undefined) throw malformed();
    return answer.result;
  }
}

function readReceipt(result: unknown, transactionHash: string): Receipt {
  const receipt = result as Record<'transactionHash' | 'status' | 'blockNumber' | 'blockHash' | 'logs', unknown>;
  const { status, blockNumber, blockHash, logs } = receipt;
  const isAboutIt = isEvmHash32(receipt.transactionHash) && receipt.transactionHash.toLowerCase() === transactionHash;
  if (!isAboutIt || !isQuantity(blockNumber) || !isEvmHash32(blockHash) || !Array.isArray(logs)) throw malformed();
  if (status !== '0x1' && status !== '0x0') throw malformed();
  return { succeeded: status === '0x1', blockNumber, blockHash: blockHash.toLowerCase(), logs: logs.map(readLog) };
}

function readLog(log: unknown): EvmLog {
  const { address, topics, data } = (log ?? {}) as Record<keyof EvmLog, unknown>;
  const topicsAreText = Array.isArray(topics) && topics.every((topic) => typeof topic === 'string');
  if (typeof address !== 'string' || !topicsAreText || typeof data !== 'string') throw malformed();
  return { address, topics, data };
}

function readBlock(result: unknown): Block {
  const { hash, timestamp, baseFeePerGas } = result as Record<'hash' | 'timestamp' | 'baseFeePerGas', unknown>;
  if (!isEvmHash32(hash)) throw malformed();
  const timeMs = Number(readQuantity(timestamp)) * 1000;
  if (!Number.isSafeInteger(timeMs)) throw malformed();
  return {
    hash: hash.toLowerCase(),
    timeMs,
    baseFeePerGas: baseFeePerGas === undefined ? undefined : readQuantity(baseFeePerGas),
  };
}

function isQuantity(value: unknown): value is string {
  return typeof value === 'string' && QUANTITY.test(value);
}

function readQuantity(value: unknown): bigint {
  if (!isQuantity(value)) throw malformed();
  return BigInt(value);
}

function malformed(): Error {
  return new Error('The EVM RPC gave an answer that cannot be read');
}
