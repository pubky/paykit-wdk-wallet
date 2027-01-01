import { HomeserverError, type WalletHomeserver } from '@synonymdev/react-native-paykit';
import { base64 } from '@scure/base';

import { isNotFound, isSessionRejected, toReadError, toWriteError } from './homeserverErrors';
import type { PubkyClient } from './pubkyClient';
import { inSessionQueue } from './sessionQueue';
import { identityToPubky } from './z32';

/** Paykit stops waiting for a call after this long. */
const PAYKIT_WAIT_MS = 10_000;

export const DEFAULT_MAX_READ_BYTES = 5 * 1024 * 1024;

export type HomeserverSession = {
  /** The grant secret from signing in. */
  secret: string;
  /** Public key of the homeserver that the session is for. */
  homeserver: string;
};

export type WalletHomeserverOptions = {
  client: PubkyClient;
  /** The saved session of this pubky, if there is one. */
  session: (pubky: string) => Promise<HomeserverSession | undefined>;
  /** Whether `pubky` still names `homeserver` as its own, looked up past every cache. */
  sessionIsCurrent: (pubky: string, homeserver: string) => Promise<boolean>;
  /**
   * Called when the homeserver no longer accepts the session, or the user has
   * moved to another one. Sign in again later, not inside this call.
   */
  onSessionRejected: (pubky: string) => void;
  maxReadBytes?: number;
};

/** The requests that one callback makes with the session. */
type SessionRequests = {
  /** Sends a request, unless Paykit has already stopped waiting. */
  send: <T>(request: (secret: string) => Promise<T>) => Promise<T>;
  /** Like `send`, but answers undefined when nothing is at `path`. */
  sendUnlessAbsent: <T>(path: string, request: (secret: string) => Promise<T>) => Promise<T | undefined>;
};

/**
 * Paykit's access to homeservers, on top of react-native-pubky.
 *
 * Every method answers only when its request is over, and throws nothing but
 * `HomeserverError`. Paykit relies on both to keep writes in order.
 */
export function createWalletHomeserver({
  client,
  session,
  sessionIsCurrent,
  onSessionRejected,
  maxReadBytes = DEFAULT_MAX_READ_BYTES,
}: WalletHomeserverOptions): WalletHomeserver {
  async function requireSession(pubky: string): Promise<HomeserverSession> {
    const saved = await session(pubky).catch(() => undefined);
    if (!saved) throw new HomeserverError.Unavailable();
    return saved;
  }

  function reportIfRejected(pubky: string, error: unknown) {
    if (isSessionRejected(error)) onSessionRejected(pubky);
  }

  /** Waits for this call's turn, then runs `call` with the identity's session. */
  async function withSession<T>(
    identity: ArrayBuffer,
    limitMs: number,
    call: (requests: SessionRequests) => Promise<T>,
  ): Promise<T> {
    const deadline = Date.now() + limitMs;
    const pubky = identityToPubky(identity);

    return inSessionQueue(async () => {
      const { secret } = await requireSession(pubky);

      const send: SessionRequests['send'] = async (request) => {
        if (Date.now() >= deadline) throw new HomeserverError.Timeout();
        return request(secret);
      };

      // A 404 can also mean that the homeserver does not know our grant. Only
      // a session that works gets a plain "no" from sessionExists.
      const isAbsent = async (path: string) => {
        try {
          return !(await send(() => client.sessionExists(path, secret)));
        } catch (error) {
          reportIfRejected(pubky, error);
          return false;
        }
      };

      const sendUnlessAbsent: SessionRequests['sendUnlessAbsent'] = async (path, request) => {
        try {
          return await send(request);
        } catch (error) {
          if (!isNotFound(error)) throw error;
          if (await isAbsent(path)) return undefined;
          throw new HomeserverError.Unavailable();
        }
      };

      try {
        return await call({ send, sendUnlessAbsent });
      } catch (error) {
        reportIfRejected(pubky, error);
        throw error;
      }
    });
  }

  function decodeFile(content: string): ArrayBuffer {
    const padding = content.endsWith('==') ? 2 : content.endsWith('=') ? 1 : 0;
    const size = (content.length / 4) * 3 - padding;
    if (size > maxReadBytes) throw new HomeserverError.TooLarge({ limit: BigInt(maxReadBytes) });
    return base64.decode(content).buffer as ArrayBuffer;
  }

  /** Needs no session, so it does not wait in the queue and works after a sign-out. */
  async function readPublicFile(identity: ArrayBuffer, path: string): Promise<ArrayBuffer | undefined> {
    try {
      return decodeFile(await client.publicGetBytes(`pubky://${identityToPubky(identity)}${path}`));
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  async function readPrivateFile(
    identity: ArrayBuffer,
    path: string,
    limitMs: number,
  ): Promise<ArrayBuffer | undefined> {
    const content = await withSession(identity, limitMs, ({ sendUnlessAbsent }) =>
      sendUnlessAbsent(path, (secret) => client.sessionGetBytes(path, secret)),
    );
    return content === undefined ? undefined : decodeFile(content);
  }

  /** The names of the files in `folder`, without those in its subfolders. */
  function listFiles(identity: ArrayBuffer, folder: string): Promise<string[]> {
    return withSession(identity, PAYKIT_WAIT_MS, async ({ sendUnlessAbsent }) => {
      const names: string[] = [];
      let cursor: string | undefined;
      // `nextCursor` is the last entry of every page, the final one too. Only
      // an empty page marks the end.
      for (;;) {
        const page = await sendUnlessAbsent(folder, (secret) =>
          client.sessionList(folder, secret, { shallow: true, cursor }),
        );
        if (!page && cursor === undefined) return [];
        if (page?.entries.length === 0) return names;
        // Never answer with a part of the list: Paykit could pay something twice.
        if (!page?.nextCursor || page.nextCursor === cursor) throw new HomeserverError.Unavailable();

        const files = page.entries.filter((entry) => !entry.endsWith('/'));
        names.push(...files.map((entry) => entry.slice(entry.lastIndexOf('/') + 1)));
        cursor = page.nextCursor;
      }
    });
  }

  return {
    async get(identity, path, limitMs) {
      try {
        return path.startsWith('/pub/')
          ? await readPublicFile(identity, path)
          : await readPrivateFile(identity, path, Number(limitMs));
      } catch (error) {
        throw toReadError(error);
      }
    },

    async list(identity, folder) {
      try {
        return await listFiles(identity, folder);
      } catch (error) {
        throw toReadError(error);
      }
    },

    async put(identity, path, bytes) {
      try {
        const content = base64.encode(new Uint8Array(bytes));
        await withSession(identity, PAYKIT_WAIT_MS, ({ send }) =>
          send((secret) => client.sessionPutBytes(path, content, secret)),
        );
      } catch (error) {
        throw toWriteError(error);
      }
    },

    async delete_(identity, path) {
      try {
        await withSession(identity, PAYKIT_WAIT_MS, ({ sendUnlessAbsent }) =>
          sendUnlessAbsent(path, (secret) => client.sessionDelete(path, secret)),
        );
      } catch (error) {
        throw toWriteError(error);
      }
    },

    async sessionIsCurrent(identity) {
      try {
        const pubky = identityToPubky(identity);
        const { homeserver } = await requireSession(pubky);
        const isCurrent = await sessionIsCurrent(pubky, homeserver);
        if (!isCurrent) onSessionRejected(pubky);
        return isCurrent;
      } catch (error) {
        throw toReadError(error);
      }
    },
  };
}
