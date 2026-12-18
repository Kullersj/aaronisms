import 'server-only';

/**
 * Runs `task` and waits until at least `minimumMs` milliseconds have elapsed in total.
 * Flattens timing differences between fast no-op branches and slower remote calls so
 * response latency does not act as a side-channel oracle.
 */
export async function withMinimumDuration<T>(
  minimumMs: number,
  task: () => Promise<T>,
  now: () => number = () => performance.now(),
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
): Promise<T> {
  const startedAt = now();
  try {
    return await task();
  } finally {
    const remaining = minimumMs - (now() - startedAt);
    if (remaining > 0) await sleep(remaining);
  }
}
