// Turns a failure of the Pubky client into the answer Paykit expects. Only
// the error's kind and status count, never its text.
import { HomeserverError } from '@synonymdev/react-native-paykit';
import type { PubkyError, PubkyErrorKind } from '@synonymdev/react-native-pubky';

/**
 * A write that fails with one of these was not stored. pubky 0.20.0 raises
 * them while it opens the session and builds the request, or after the
 * homeserver refused the write with a 401.
 */
const NOT_WRITTEN: (PubkyErrorKind | undefined)[] = [
  'validation',
  'parse',
  'build',
  'pkarr',
  'authentication',
  'credentialRefresh',
];

/**
 * react-native-pubky 0.16.0 does not say whether a request timed out or never
 * connected. Both are `Unavailable`, and Paykit asks again later.
 */
export function toReadError(error: unknown): HomeserverError {
  if (HomeserverError.instanceOf(error)) return error;
  const { kind, status, limit } = asPubkyError(error);
  if (kind === 'server' && status === 403) return new HomeserverError.Refused();
  if (kind === 'oversized') return new HomeserverError.TooLarge({ limit: BigInt(limit ?? 0) });
  return new HomeserverError.Unavailable();
}

/**
 * For a write, `Unavailable` tells Paykit that nothing was written. When the
 * write may have landed, the answer is `Timeout`: the outcome is unknown.
 */
export function toWriteError(error: unknown): HomeserverError {
  if (HomeserverError.instanceOf(error)) return error;
  const { kind, status = 0 } = asPubkyError(error);
  if (kind === 'server') {
    if (status === 403) return new HomeserverError.Refused();
    const isRefusal = (status >= 400 && status < 500 && status !== 408) || status === 507;
    return isRefusal ? new HomeserverError.Unavailable() : new HomeserverError.Timeout();
  }
  return NOT_WRITTEN.includes(kind) ? new HomeserverError.Unavailable() : new HomeserverError.Timeout();
}

export function isNotFound(error: unknown): boolean {
  const { kind, status } = asPubkyError(error);
  return kind === 'server' && status === 404;
}

/**
 * Whether only a new sign-in can help. The homeserver answers 401 for a
 * revoked or expired grant and 404 for one it does not know, so first rule
 * out that the 404 is about a file.
 */
export function isSessionRejected(error: unknown): boolean {
  const { kind, status } = asPubkyError(error);
  return kind === 'authentication' || status === 401 || status === 404;
}

/** Any other error has none of these fields, so it gets the most careful answer. */
function asPubkyError(error: unknown): Partial<PubkyError> {
  return error as Partial<PubkyError>;
}
