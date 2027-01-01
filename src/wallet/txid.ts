// Bitcoin transaction ids: 64 hex characters. EVM 32-byte hashes
// (transaction and block hashes): 0x and 64 hex characters.
//
// EVM hashes have two rules, on purpose. One that a node answers may be in
// either letter case. A payment proof must carry it in lowercase, so that one
// transfer has one spelling when it is claimed.
//
// Pure: no native imports, unit tested.
const TXID = /^[0-9a-f]{64}$/i;
const EVM_HASH_32 = /^0x[0-9a-fA-F]{64}$/;
const LOWERCASE_EVM_HASH_32 = /^0x[0-9a-f]{64}$/;

/** A txid in either letter case. */
export function isTxid(value: unknown): value is string {
  return typeof value === 'string' && TXID.test(value);
}

/** An EVM 32-byte hash: a lowercase 0x, then 64 hex characters in either letter case. */
export function isEvmHash32(value: unknown): value is string {
  return typeof value === 'string' && EVM_HASH_32.test(value);
}

/** An EVM 32-byte hash in lowercase only: 0x, then 64 lowercase hex characters. */
export function isLowercaseEvmHash32(value: unknown): value is string {
  return typeof value === 'string' && LOWERCASE_EVM_HASH_32.test(value);
}
