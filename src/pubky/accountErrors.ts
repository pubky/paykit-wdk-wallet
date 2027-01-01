// Says why an account call failed. Signing up, signing in and looking up a
// homeserver fail with text only, so this file matches the exact words of
// react-native-pubky 0.16.0 (pubky-core-ffi/src/lib.rs and the errors of
// pubky 0.20.0). Check them again when you update the package.
//
// Never show or log that text: it can contain the invite code. In a dev build
// react-native-pubky itself prints it to the console.

export type AccountFailure =
  /** The homeserver wants an invite code, or this one is wrong or used. */
  | 'code-refused'
  /** The identity has an account: sign in instead. */
  | 'already-exists'
  /** The identity has no account: sign up first. */
  | 'no-account'
  | 'rate-limited'
  /** No answer from the homeserver or from the Pubky address lookup. */
  | 'unreachable'
  | 'unknown';

export class AccountError extends Error {
  constructor(readonly failure: AccountFailure) {
    super(`Pubky account: ${failure}`);
    this.name = 'AccountError';
  }
}

/** getHomeserver says this only when its lookup worked and found no homeserver. */
export function hasNoHomeserver(message: string): boolean {
  return message === 'No homeserver found for this public key';
}

/** The account was made and the invite code is used. Only the session is missing. */
export function signedUpWithoutSession(message: string): boolean {
  return message.startsWith('signup succeeded but sign in failed: ');
}

/** What each text means, without the name of the call in front. */
const FAILURES: [RegExp, AccountFailure][] = [
  [/^Request failed: Server responded with an error: 400 Bad Request - Token required$/, 'code-refused'],
  // A 401 can also be about the phone's clock, so the status is not enough.
  [/^Request failed: Server responded with an error: 401 Unauthorized - (Invalid token|Token already used)$/, 'code-refused'],
  [/^Request failed: Server responded with an error: 409 /, 'already-exists'],
  [/^Request failed: Server responded with an error: 429 /, 'rate-limited'],
  [/^Request failed: Invalid request\/URI: could not resolve homeserver for /, 'no-account'],
  [/^Request failed: HTTP transport error: /, 'unreachable'],
  [/^Pkarr operation failed: Failed to (publish record to|resolve) the DHT/, 'unreachable'],
];

const CALL_NAME = /^(signup failure|Failed to (sign in|get homeserver|republish homeserver)): /;

export function accountFailureFrom(message: string): AccountFailure {
  const call = CALL_NAME.exec(message)?.[0];
  if (!call) return 'unknown';
  const cause = message.slice(call.length);

  // The homeserver does not know this user. In a sign-up a 404 would mean something else.
  const isUnknownUser = cause.startsWith('Request failed: Server responded with an error: 404 ');
  if (call === 'Failed to sign in: ' && isUnknownUser) return 'no-account';

  return FAILURES.find(([text]) => text.test(cause))?.[1] ?? 'unknown';
}
