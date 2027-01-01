// Paykit takes and gives bytes as ArrayBuffers. The app keeps them as hex.
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

export function toBuffer(hex: string): ArrayBuffer {
  return new Uint8Array(hexToBytes(hex)).buffer;
}

export function toHex(bytes: ArrayBuffer): string {
  return bytesToHex(new Uint8Array(bytes));
}
