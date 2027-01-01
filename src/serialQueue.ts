export type SerialQueue = <T>(task: () => Promise<T>) => Promise<T>;

/** Runs tasks one at a time, in order. A failed task does not stop the next. */
export function createSerialQueue(): SerialQueue {
  let previous: Promise<unknown> = Promise.resolve();
  return (task) => {
    const result = previous.then(() => task());
    // Without the result, or the queue would keep it in memory.
    previous = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
