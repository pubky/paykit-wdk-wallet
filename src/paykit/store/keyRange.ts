// Byte order of keys, as SQLite compares BLOBs: unsigned, and a shorter key
// before a longer one that starts with it.

/**
 * The first key after every key that starts with `prefix`. Undefined when
 * there is none: an empty prefix, or one of only 0xff bytes.
 */
export function firstKeyAfterPrefix(prefix: Uint8Array): Uint8Array | undefined {
  for (let last = prefix.length - 1; last >= 0; last--) {
    if (prefix[last] < 0xff) {
      const end = prefix.slice(0, last + 1);
      end[last] += 1;
      return end;
    }
  }
  return undefined;
}

/** True when `key` sorts before `other`. */
export function isBefore(key: Uint8Array, other: Uint8Array): boolean {
  const length = Math.min(key.length, other.length);
  for (let i = 0; i < length; i++) {
    if (key[i] !== other[i]) return key[i] < other[i];
  }
  return key.length < other.length;
}
