/**
 * Runs `work`, but stops waiting after `ms`. The work itself goes on: nothing
 * can cancel a call to WDK. Without any time left, `work` does not start.
 */
export async function withTimeLimit<T>(ms: number, work: () => Promise<T>): Promise<T> {
  if (ms <= 0) throw new Error('No time left');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Took too long')), ms);
  });
  try {
    return await Promise.race([work(), limit]);
  } finally {
    clearTimeout(timer);
  }
}
