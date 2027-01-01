// Transaction and block hashes: 0x and 64 hex digits.
//
// There are two rules, on purpose. A hash that a node answers may be in either
// letter case. A payment proof must carry it in lowercase, so that one transfer
// has one spelling when it is claimed.
const HASH = /^0x[0-9a-fA-F]{64}$/;
const LOWERCASE_HASH = /^0x[0-9a-f]{64}$/;

export function isEvmHash32(value: unknown): value is string {
  return typeof value === 'string' && HASH.test(value);
}

export function isLowercaseEvmHash32(value: unknown): value is string {
  return typeof value === 'string' && LOWERCASE_HASH.test(value);
}
