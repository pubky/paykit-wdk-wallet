// The endpoint payload: a bare EVM address, and nothing around it.
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;

/**
 * The address in lower case, or undefined if the payload is not one that
 * Paykit accepts. Letters of both cases are a checksum, so they must match it:
 * a wrong one means a typo.
 */
export function readAddress(payload: string): string | undefined {
  if (!ADDRESS.test(payload)) return undefined;
  const address = payload.toLowerCase();
  if (address === ZERO_ADDRESS) return undefined;
  const digits = payload.slice(2);
  const oneCase = digits === digits.toLowerCase() || digits === digits.toUpperCase();
  return oneCase || payload === withChecksum(address) ? address : undefined;
}

/** The form to publish: the letters' case is the EIP-55 checksum. */
export function withChecksum(address: string): string {
  const digits = address.slice(2).toLowerCase();
  const hash = bytesToHex(keccak_256(digits));
  return `0x${Array.from(digits, (digit, i) => (parseInt(hash.charAt(i), 16) >= 8 ? digit.toUpperCase() : digit)).join('')}`;
}
