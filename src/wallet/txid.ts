// Bitcoin transaction ids: 64 hex characters.
//
// Pure: no native imports, unit tested.
const TXID = /^[0-9a-f]{64}$/i;

/** A txid in either letter case. */
export function isTxid(value: unknown): value is string {
  return typeof value === 'string' && TXID.test(value);
}
