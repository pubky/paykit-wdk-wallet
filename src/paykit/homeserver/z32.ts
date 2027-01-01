// A pubky is an Ed25519 public key written in z-base-32.
import { utils } from '@scure/base';

const Z_BASE_32 = 'ybndrfg8ejkmcpqxot1uwisza345h769';

export const z32 = utils.chain(utils.radix2(5), utils.alphabet(Z_BASE_32), utils.join(''));

/** Paykit names an identity by its key bytes, the Pubky client by this text. */
export function identityToPubky(identity: ArrayBuffer): string {
  return z32.encode(new Uint8Array(identity));
}

/** Throws if `pubky` is not z-base-32. */
export function pubkyToIdentity(pubky: string): ArrayBuffer {
  return new Uint8Array(z32.decode(pubky)).buffer;
}
