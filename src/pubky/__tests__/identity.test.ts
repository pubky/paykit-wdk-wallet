import { ed25519 } from '@noble/curves/ed25519';
import { bytesToHex } from '@noble/hashes/utils';
import { mnemonicToSeedSync } from '@scure/bip39';
import { mnemonicPhraseToKeypair } from '@synonymdev/react-native-pubky';

import { identityToPubky } from '../../paykit/homeserver';
import { withIdentitySecret } from '../identity';

jest.mock('@synonymdev/react-native-pubky', () => ({ mnemonicPhraseToKeypair: jest.fn() }));

const { ok, err } = jest.requireActual('@synonymdev/result');

// The public BIP-39 test phrase, and its published seed with an empty passphrase.
const PHRASE = `${'abandon '.repeat(11)}about`;
const SECRET = '5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc1';
const PUBKY = 'aihfhgdfshrj8nz9ofo7khayc1mgcqa4wrrdjahs5tmgo4pna3iy';

const readPhrase = async () => PHRASE;

beforeEach(() => {
  jest
    .mocked(mnemonicPhraseToKeypair)
    .mockResolvedValue(ok({ secret_key: SECRET, public_key: PUBKY, uri: `pubky://${PUBKY}` }));
});

it('the identity is the first 32 bytes of the BIP-39 seed, with an empty passphrase', () => {
  const secret = mnemonicToSeedSync(PHRASE).slice(0, 32);
  expect(bytesToHex(secret)).toBe(SECRET);
  expect(identityToPubky(ed25519.getPublicKey(secret).slice().buffer as ArrayBuffer)).toBe(PUBKY);
});

describe('withIdentitySecret', () => {
  it('passes the identity, and clears the secret only when the action is done', async () => {
    let secret: Uint8Array | undefined;
    const result = await withIdentitySecret(readPhrase, async (identity) => {
      secret = identity.secret;
      await Promise.resolve();
      expect(bytesToHex(identity.secret)).toBe(SECRET);
      return identity.publicKey;
    });

    expect(mnemonicPhraseToKeypair).toHaveBeenCalledWith(PHRASE);
    expect(result).toBe(PUBKY);
    expect(secret).toEqual(new Uint8Array(32));
  });

  it('clears the secret when the action fails', async () => {
    let secret: Uint8Array | undefined;
    const failing = withIdentitySecret(readPhrase, async (identity) => {
      secret = identity.secret;
      throw new Error('stop');
    });

    await expect(failing).rejects.toThrow('stop');
    expect(secret).toEqual(new Uint8Array(32));
  });

  it('does not run the action for a phrase that gives no key', async () => {
    jest.mocked(mnemonicPhraseToKeypair).mockResolvedValue(err('Invalid mnemonic phrase'));
    const action = jest.fn();
    await expect(withIdentitySecret(readPhrase, action)).rejects.toThrow('no Pubky identity');
    expect(action).not.toHaveBeenCalled();
  });
});
