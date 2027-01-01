// Reads the Transfer event from a receipt's logs: the payer for its proof, and
// the payee to check one.

/** keccak256("Transfer(address,address,uint256)"): topic 0 of every ERC-20 Transfer log. */
export const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/** One log of a transaction receipt. */
export type EvmLog = { address: string; topics: string[]; data: string };

/** An ERC-20 Transfer event read from one log. Addresses lowercase. */
export type Erc20Transfer = { token: string; from: string; to: string; amount: bigint };

const TOPIC_ADDRESS = /^0x0{24}([0-9a-fA-F]{40})$/;
/** Exactly one 32-byte word. */
const AMOUNT = /^0x[0-9a-fA-F]{64}$/;

/** The Transfer event in `log`, or undefined if the log is anything else. */
export function erc20TransferFromLog(log: EvmLog | undefined): Erc20Transfer | undefined {
  if (!log || log.topics.length !== 3 || log.topics[0]?.toLowerCase() !== ERC20_TRANSFER_TOPIC) return undefined;
  const from = TOPIC_ADDRESS.exec(log.topics[1] ?? '')?.[1];
  const to = TOPIC_ADDRESS.exec(log.topics[2] ?? '')?.[1];
  if (!from || !to || !AMOUNT.test(log.data)) return undefined;
  return { token: log.address.toLowerCase(), from: `0x${from.toLowerCase()}`, to: `0x${to.toLowerCase()}`, amount: BigInt(log.data) };
}

/**
 * The position in `logs` of the Transfer that is `expected`, for the proof's
 * `receipt_log_index`. Undefined if there is none.
 */
export function findErc20TransferLog(logs: EvmLog[], expected: Erc20Transfer): number | undefined {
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
