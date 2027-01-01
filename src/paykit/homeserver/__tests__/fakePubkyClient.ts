import type { PubkyErrorDetails } from '@synonymdev/react-native-pubky';
import { base64 } from '@scure/base';

import type { PubkyClient } from '../pubkyClient';

/** An error with the fields of a `PubkyError`, whose class needs the native module. */
export function pubkyError(details: PubkyErrorDetails): Error {
  return Object.assign(new Error('test'), details);
}

export const serverError = (status: number) => pubkyError({ kind: 'server', status });

/**
 * One user's homeserver, kept in memory. It answers as the real one does: a
 * grant it does not know gives the same 404 as a missing file, and a HEAD on
 * a folder is always "no".
 */
export class FakePubkyClient implements PubkyClient {
  readonly files = new Map<string, string>();
  /** Every request, such as `sessionExists /priv/a`. */
  readonly requests: string[] = [];
  knowsGrant = true;
  pageSize = 2;

  private readonly failures = new Map<keyof PubkyClient, unknown[]>();

  constructor(private readonly pubky: string) {}

  /** The next calls of `method` fail with these errors, one each. */
  fail(method: keyof PubkyClient, ...errors: unknown[]) {
    this.failures.set(method, errors);
  }

  async publicGetBytes(address: string) {
    this.start('publicGetBytes', address);
    return this.read(address.replace(`pubky://${this.pubky}`, ''));
  }

  async sessionGetBytes(path: string) {
    this.startWithGrant('sessionGetBytes', path);
    return this.read(path);
  }

  async sessionExists(path: string) {
    this.startWithGrant('sessionExists', path);
    return this.files.has(path);
  }

  async sessionList(folder: string, _secret: string, options: { shallow: boolean; cursor?: string }) {
    this.startWithGrant('sessionList', folder);
    const inFolder = [...this.files.keys()].filter((path) => path.startsWith(folder));
    if (inFolder.length === 0) throw serverError(404);

    const children = inFolder.map((path) => {
      const end = path.indexOf('/', folder.length);
      return options.shallow && end >= 0 ? path.slice(0, end + 1) : path;
    });
    const entries = [...new Set(children)]
      .sort()
      .map((path) => `pubky://${this.pubky}${path}`)
      .filter((entry) => options.cursor === undefined || entry > options.cursor)
      .slice(0, this.pageSize);
    return { entries, nextCursor: entries.at(-1) };
  }

  async sessionPutBytes(path: string, content: string, _secret: string) {
    this.startWithGrant('sessionPutBytes', path);
    this.files.set(path, content);
  }

  async sessionDelete(path: string) {
    this.startWithGrant('sessionDelete', path);
    if (!this.files.delete(path)) throw serverError(404);
  }

  addFile(path: string, ...bytes: number[]) {
    this.files.set(path, base64.encode(new Uint8Array(bytes)));
  }

  private read(path: string): string {
    const content = this.files.get(path);
    if (content === undefined) throw serverError(404);
    return content;
  }

  private start(method: keyof PubkyClient, target: string) {
    this.requests.push(`${method} ${target}`);
    const failures = this.failures.get(method);
    if (failures?.length) throw failures.shift();
  }

  private startWithGrant(method: keyof PubkyClient, target: string) {
    this.start(method, target);
    if (!this.knowsGrant) throw serverError(404);
  }
}
