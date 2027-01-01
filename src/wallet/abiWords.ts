// The two kinds of ABI argument that the app's contract calls use. Each is one
// 32-byte word, so an ABI library would only hide what is going on.
import { isEvmAddress } from './addressFormat';

/** 64 hex digits, without 0x. */
export function encodeAddressWord(address: string): string {
  if (!isEvmAddress(address)) throw new Error('Not an EVM address');
  return address.slice(2).toLowerCase().padStart(64, '0');
}

/** 64 hex digits, without 0x. */
export function encodeUintWord(value: bigint): string {
  if (value < 0n) throw new Error('uint256 cannot be negative');
  const hex = value.toString(16);
  if (hex.length > 64) throw new Error('Value does not fit in uint256');
  return hex.padStart(64, '0');
}
