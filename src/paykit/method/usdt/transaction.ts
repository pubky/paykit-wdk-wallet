// The parts of an EVM transaction that WDK does not give us.
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

import { encodeAddressWord, encodeUintWord } from '../../../wallet/abiWords';

/** The first 4 bytes of keccak256("transfer(address,uint256)"). */
const TRANSFER_SELECTOR = '0xa9059cbb';

/** The call data of the token's `transfer(to, amount)`. */
export function transferCallData(to: string, amount: bigint): string {
  if (amount <= 0n) throw new Error('The amount must be above zero');
  return TRANSFER_SELECTOR + encodeAddressWord(to) + encodeUintWord(amount);
}

/** The transaction hash, known before anything is sent. */
export function transactionHash(raw: string): string {
  return `0x${bytesToHex(keccak_256(bytesOf(raw)))}`;
}

/**
 * The nonce in a signed EIP-1559 transaction: the byte 02, then the RLP list
 * [chainId, nonce, …]. Read from the saved bytes, so it cannot differ from
 * what was sent.
 */
export function nonceOf(raw: string): number {
  const bytes = bytesOf(raw);
  const listPrefix = bytes[1];
  if (bytes[0] !== 2 || listPrefix === undefined || listPrefix < 0xc0) throw new Error('This is not an EIP-1559 transaction');
  // A prefix above f7 is followed by the list's length, in (prefix - f7) bytes.
  const chainId = readRlpNumber(bytes, 2 + Math.max(0, listPrefix - 0xf7));
  return readRlpNumber(bytes, chainId.end).value;
}

/** RLP writes a number below 80 as one byte, and any other as 80 + its length, then its bytes. */
function readRlpNumber(bytes: Uint8Array, start: number): { value: number; end: number } {
  const first = bytes[start];
  if (first === undefined) throw new Error('The transaction is cut off');
  if (first < 0x80) return { value: first, end: start + 1 };
  const end = start + 1 + (first - 0x80);
  const value = bytes.subarray(start + 1, end).reduce((sum, byte) => sum * 256 + byte, 0);
  return { value, end };
}

function bytesOf(raw: string): Uint8Array {
  if (!raw.startsWith('0x')) throw new Error('The transaction is not 0x hex');
  return hexToBytes(raw.slice(2));
}
