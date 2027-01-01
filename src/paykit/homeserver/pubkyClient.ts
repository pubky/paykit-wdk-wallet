import * as pubky from '@synonymdev/react-native-pubky';

/**
 * The calls we need from react-native-pubky. File contents are base64. A
 * failed call throws a `PubkyError`.
 */
export type PubkyClient = {
  publicGetBytes(address: string): Promise<string>;
  sessionGetBytes(path: string, secret: string): Promise<string>;
  sessionExists(path: string, secret: string): Promise<boolean>;
  sessionList(
    folder: string,
    secret: string,
    options: { shallow: boolean; cursor?: string },
  ): Promise<{ entries: string[]; nextCursor?: string }>;
  sessionPutBytes(path: string, content: string, secret: string): Promise<void>;
  sessionDelete(path: string, secret: string): Promise<void>;
};

export const pubkyClient: PubkyClient = {
  publicGetBytes: async (address) => unwrap(await pubky.publicGetBytes(address)),
  sessionGetBytes: async (path, secret) => unwrap(await pubky.sessionGetBytes(path, secret)),
  sessionExists: async (path, secret) => unwrap(await pubky.sessionExists(path, secret)),
  sessionList: async (folder, secret, options) => unwrap(await pubky.sessionList(folder, secret, options)),
  sessionPutBytes: async (path, content, secret) => unwrap(await pubky.sessionPutBytes(path, content, secret)),
  sessionDelete: async (path, secret) => unwrap(await pubky.sessionDelete(path, secret)),
};

function unwrap<T>(result: { value: T } | { error: Error }): T {
  if ('error' in result) throw result.error;
  return result.value;
}
