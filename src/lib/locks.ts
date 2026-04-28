/**
 * In-process per-key mutex via promise chaining.
 *
 * All operations that must serialize for a given key (deposit address, sui_address)
 * should run inside `withLock(key, fn)`. Single-process MVP — does not coordinate
 * across multiple service instances.
 */
const tails = new Map<string, Promise<void>>();

export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ours = prev.then(() => next);
  tails.set(key, ours);
  try {
    await prev;
    return await fn();
  } finally {
    release();
    // If our promise is still the tail, no one is queued behind us — drop the entry.
    if (tails.get(key) === ours) tails.delete(key);
  }
}
