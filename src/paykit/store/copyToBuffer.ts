/** The bytes in a buffer of their own, because `bytes` can be a view into a larger one. */
export function copyToBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}
