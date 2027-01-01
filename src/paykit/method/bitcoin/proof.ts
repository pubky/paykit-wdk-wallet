// The on-chain payment proof of Paykit's Bitcoin profile:
// https://github.com/pubky/paykit-rs/blob/v0.2.0-rc22/specs/bitcoin-payment-proofs.md
//
// It names the address that was paid, by its script. Everything that one
// address receives is one settlement, so an address is for one payment only.
import { hex } from '@scure/base';

import { isP2wpkhScript } from './script';

const TYPE = 'bitcoin-onchain-script';
const SETTLEMENT_ID_PREFIX = '01';

/** `txid` is only a hint for people. No check reads it. */
export function bitcoinProof(script: string, txid: string): Record<string, string> {
  return { type: TYPE, script, txid };
}

/** The script that a received proof names, or undefined if the proof is not spelled as the profile says. */
export function scriptOfProof(proof: unknown): string | undefined {
  if (typeof proof !== 'object' || proof === null) return undefined;
  const { type, script } = proof as { type?: unknown; script?: unknown };
  return type === TYPE && isP2wpkhScript(script) ? script : undefined;
}

export function settlementIdOf(proof: unknown): Uint8Array | undefined {
  const script = scriptOfProof(proof);
  return script === undefined ? undefined : hex.decode(SETTLEMENT_ID_PREFIX + script);
}
