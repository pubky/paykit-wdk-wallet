// Signs the wallet's identity up, in and out on a Pubky homeserver. Every
// function but signOut throws an AccountError when the homeserver or the
// lookup says no.
//
// Signing in grants this app full access to the user's homeserver. It needs
// that because it also signs for the identity in Paykit.
import { bytesToHex } from '@noble/hashes/utils';
import * as pubky from '@synonymdev/react-native-pubky';

import { PUBKY_CLIENT_ID, STAGING_HOMESERVER } from '../config/paykit';
import { inSessionQueue } from '../paykit/homeserver';
import { AccountError, accountFailureFrom, hasNoHomeserver, signedUpWithoutSession } from './accountErrors';
import { configurePubkyClient } from './client';
import { withIdentitySecret, type PubkyIdentity } from './identity';
import { deleteSession, loadSession, saveSession, type PubkySession } from './sessionStorage';

/**
 * Makes an account with an invite code, and signs in. An identity that has a
 * homeserver already fails with `already-exists` and keeps the code unused.
 *
 * After a lost connection, call this again with the same code. It finds out
 * whether the account was made, so it never needs a second code.
 */
export async function signUp(readPhrase: () => Promise<string>, code: string): Promise<PubkySession> {
  await configurePubkyClient();
  return withIdentitySecret(readPhrase, async ({ publicKey, secret }) => {
    if (await hasHomeserver(publicKey)) throw new AccountError('already-exists');

    const secretKey = bytesToHex(secret);
    const result = await pubky.signUp(secretKey, STAGING_HOMESERVER, code, PUBKY_CLIENT_ID);
    if (result.isOk()) return keepSession(publicKey, result.value);

    const { message } = result.error;
    if (!signedUpWithoutSession(message)) {
      const failure = accountFailureFrom(message);
      if (failure !== 'already-exists') throw new AccountError(failure);
      // An earlier sign-up made the account but stopped before it published
      // where the account is. Signing in needs that record.
      await publishHomeserver(secretKey);
    }
    return signInAs({ publicKey, secret });
  });
}

/**
 * Signs in to the account that the identity has. Never sign up because this
 * failed: that would use an invite code for what may be a lost connection.
 */
export async function signIn(readPhrase: () => Promise<string>): Promise<PubkySession> {
  await configurePubkyClient();
  return withIdentitySecret(readPhrase, signInAs);
}

/** `signIn` for code that has the identity already. Configure the client first. */
export async function signInAs({ publicKey, secret }: PubkyIdentity): Promise<PubkySession> {
  const result = await pubky.signIn(bytesToHex(secret), PUBKY_CLIENT_ID);
  if (result.isErr()) throw new AccountError(accountFailureFrom(result.error.message));
  return keepSession(publicKey, result.value);
}

/**
 * Ends the session of `publicKey` and forgets it. Works offline too: then the
 * homeserver keeps the grant until it expires, but this phone has no copy.
 */
export async function signOut(publicKey: string): Promise<void> {
  try {
    await configurePubkyClient();
    await inSessionQueue(async () => {
      const session = await loadSession(publicKey);
      if (session) await pubky.signOut(session.grantSecret);
    });
  } finally {
    await deleteSession();
  }
}

async function hasHomeserver(publicKey: string): Promise<boolean> {
  const result = await pubky.getHomeserver(publicKey);
  if (result.isOk()) return true;
  if (hasNoHomeserver(result.error.message)) return false;
  throw new AccountError(accountFailureFrom(result.error.message));
}

async function publishHomeserver(secretKey: string): Promise<void> {
  const result = await pubky.republishHomeserver(secretKey, STAGING_HOMESERVER);
  if (result.isErr()) throw new AccountError(accountFailureFrom(result.error.message));
}

async function keepSession(publicKey: string, info: pubky.SessionInfo): Promise<PubkySession> {
  const session = { publicKey, homeserver: info.homeserver, grantSecret: info.grant_secret };
  await saveSession(session);
  return session;
}
