// A Bitcoin address and its output script, which is how the chain and the
// payment proofs name it. P2WPKH only: the one kind of address this app pays
// and gives out.
import { hex } from '@scure/base';
import { Address, OutScript, TEST_NETWORK } from '@scure/btc-signer';

import { BTC_CHAIN } from '../../../config/btcChain';

/** A witness version 0 and a 20-byte hash, in lowercase hex. */
const P2WPKH_SCRIPT = /^0014[0-9a-f]{40}$/;

export function isP2wpkhScript(value: unknown): value is string {
  return typeof value === 'string' && P2WPKH_SCRIPT.test(value);
}

/**
 * The script of an address, as lowercase hex. Undefined for an address of
 * another kind or network, and for anything that is not just an address.
 * `bech32Prefix` is as in BtcChainProfile: "tb1".
 */
export function scriptOfAddress(address: string, bech32Prefix: string = BTC_CHAIN.bech32Prefix): string | undefined {
  try {
    const output = coder(bech32Prefix).decode(address);
    return output.type === 'wpkh' ? hex.encode(OutScript.encode(output)) : undefined;
  } catch {
    return undefined;
  }
}

/** The same for an address that is known to be good: one that `readAddress` or WDK gave. */
export function scriptOf(address: string): string {
  const script = scriptOfAddress(address);
  if (script === undefined) throw new Error('This is not a P2WPKH address of this network');
  return script;
}

/** The lowercase address of a script for which `isP2wpkhScript` holds. */
export function addressOfScript(script: string, bech32Prefix: string = BTC_CHAIN.bech32Prefix): string {
  if (!isP2wpkhScript(script)) throw new Error('This is not a P2WPKH script');
  return coder(bech32Prefix).encode({ type: 'wpkh', hash: hex.decode(script.slice(4)) });
}

/** Only the Bech32 prefix matters here: P2WPKH addresses have no other network byte. */
function coder(bech32Prefix: string) {
  return Address({ ...TEST_NETWORK, bech32: bech32Prefix.slice(0, -1) });
}
