import { configureClient } from '@synonymdev/react-native-pubky';

/**
 * Paykit waits 10 seconds for a homeserver call, and one call with a session
 * makes at least two HTTP requests. The limit does not cover looking up the
 * homeserver's address, so a call can still take longer than two of these.
 */
const REQUEST_TIMEOUT_MS = 4000;

let configured: Promise<void> | undefined;

/**
 * Sets up the Pubky client. Await this before any other Pubky call. Only the
 * first call does something: each configuration replaces the client of the
 * whole process, with its caches and open connections.
 */
export function configurePubkyClient(): Promise<void> {
  configured ??= configure().catch((error) => {
    configured = undefined;
    throw error;
  });
  return configured;
}

async function configure(): Promise<void> {
  const result = await configureClient({ requestTimeoutMs: REQUEST_TIMEOUT_MS });
  if (result.isErr()) throw result.error;
}
