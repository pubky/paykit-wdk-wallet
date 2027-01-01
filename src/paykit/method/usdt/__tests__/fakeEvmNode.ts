// An EVM node that answers fetch. Tests change its chain, or one answer.
type Hex = string;
export type FakeReceipt = {
  transactionHash: Hex;
  status: string;
  blockNumber: Hex;
  blockHash: Hex;
  logs: { address: string; topics: string[]; data: string }[];
};
/** The shape of the spec's `chains` vectors. */
export type FakeChain = {
  chain_id: Hex;
  blocks: Record<Hex, { hash: Hex; timestamp: Hex } | undefined>;
  receipts: Record<Hex, FakeReceipt | undefined>;
};
type Answer = (params: unknown[]) => unknown;

export class FakeEvmNode {
  chain: FakeChain = { chain_id: '0xa4b1', blocks: {}, receipts: {} };
  nonce = 0;
  /** The height of the `finalized` block. */
  finalized = 0;
  baseFee = 10n ** 9n;
  /** 1 ETH. */
  balance = 10n ** 18n;
  /** What each method answers instead of the default. Throw an rpcError to answer with one. */
  readonly answers: Record<string, Answer | undefined> = {};
  /** Every request, in order. */
  readonly calls: { method: string; params: unknown[] }[] = [];

  install(): void {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
      this.calls.push({ method, params });
      try {
        const result = this.answers[method] ? this.answers[method](params) : this.answer(method, params);
        return Response.json({ jsonrpc: '2.0', id: 1, result });
      } catch (error) {
        if (!(error instanceof FakeRpcError)) throw error;
        return Response.json({ jsonrpc: '2.0', id: 1, error: error.body });
      }
    });
  }

  paramsOf(method: string): unknown[][] {
    return this.calls.filter((call) => call.method === method).map((call) => call.params);
  }

  private answer(method: string, params: unknown[]): unknown {
    const first = String(params[0]);
    switch (method) {
      case 'eth_chainId':
        return this.chain.chain_id;
      case 'eth_getTransactionReceipt':
        return this.chain.receipts[first] ?? null;
      case 'eth_getBlockByNumber':
        if (first === 'latest') return { hash: `0x${'e'.repeat(64)}`, timestamp: '0x1', baseFeePerGas: hex(this.baseFee) };
        if (first === 'finalized') return { number: hex(this.finalized) };
        return this.chain.blocks[first] ?? null;
      case 'eth_getTransactionCount':
        return hex(this.nonce);
      case 'eth_getBalance':
        return hex(this.balance);
      case 'eth_estimateGas':
        return hex(60_000);
      case 'eth_maxPriorityFeePerGas':
        return hex(7);
      case 'eth_sendRawTransaction':
        return `0x${'0'.repeat(64)}`;
      default:
        throw new Error(`The fake node does not know ${method}`);
    }
  }
}

class FakeRpcError extends Error {
  constructor(readonly body: { code: number; message: string }) {
    super(body.message);
  }
}

export function rpcError(message: string, code = -32000): Error {
  return new FakeRpcError({ code, message });
}

const hex = (value: bigint | number) => `0x${value.toString(16)}`;
