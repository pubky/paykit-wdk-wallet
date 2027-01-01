let previous: Promise<unknown> = Promise.resolve();

/**
 * Runs every call that uses a Pubky session, sign-out included, one at a time
 * and in order. A failed call does not stop the next.
 *
 * Each call exchanges the grant for a new session first, and the homeserver
 * then drops the grant's previous one. Two calls at once would break each
 * other.
 *
 * The app has the same queue in src/serialQueue.ts. This folder imports nothing
 * from outside, so that it can be copied.
 */
export function inSessionQueue<T>(task: () => Promise<T>): Promise<T> {
  const result = previous.then(() => task());
  // Without the result, or the queue would keep a whole file in memory.
  previous = result.then(
    () => {},
    () => {},
  );
  return result;
}
