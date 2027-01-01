export type SerialQueue = <T>(task: () => Promise<T>) => Promise<T>;

/** Runs tasks one at a time, in order. A failed task does not stop the next. */
export function createSerialQueue(): SerialQueue {
  let previous: Promise<unknown> = Promise.resolve();
  return (task) => {
    const result = previous.then(() => task());
    // Without the result, or the queue would keep a whole file in memory.
    previous = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}

/**
 * The queue for every call that uses a Pubky session, sign-out included.
 *
 * Each call exchanges the grant for a new session first, and the homeserver
 * then drops the grant's previous one. Two calls at once would break each
 * other.
 */
export const inSessionQueue = createSerialQueue();
