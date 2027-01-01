// The Pubky identity comes from the wallet's recovery phrase: its secret is
// the first 32 bytes of the BIP-39 seed, with an empty passphrase. Nothing
// stores the secret. It is derived again each time it is needed.
import { hexToBytes } from '@noble/hashes/utils';
import { mnemonicPhraseToKeypair } from '@synonymdev/react-native-pubky';

export type PubkyIdentity = {
  /** The pubky: 52 z-base-32 characters, without a prefix. */
  publicKey: string;
  /** 32 bytes, cleared when the action is done. Never store or log them. */
  secret: Uint8Array;
};

/** Runs `action` with the identity of the phrase, and clears the secret when `action` is done. */
export async function withIdentitySecret<T>(
  readPhrase: () => Promise<string>,
  action: (identity: PubkyIdentity) => Promise<T>,
): Promise<T> {
  const keypair = await mnemonicPhraseToKeypair(await readPhrase());
  if (keypair.isErr()) throw new Error('The recovery phrase gives no Pubky identity.');

  // JavaScript cannot clear strings, so the phrase and the hex text stay in
  // memory until they are garbage collected. Our own bytes we can clear.
  const secret = hexToBytes(keypair.value.secret_key);
  try {
    return await action({ publicKey: keypair.value.public_key, secret });
  } finally {
    secret.fill(0);
  }
}
