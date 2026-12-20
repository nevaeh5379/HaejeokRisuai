const DEFAULT_BULK_READ_PREFETCH = 4;
const MAX_BULK_READ_PREFETCH = 8;

interface PrefetchValue<T> {
  item: T;
  value: unknown;
}

interface PrefetchError<T> {
  item: T;
  error: unknown;
}

type PrefetchResult<T> = PrefetchValue<T> | PrefetchError<T>;

function normalizePrefetchConcurrency(value?: unknown): number {
  if (value === undefined || value === null || value === "") {
    return DEFAULT_BULK_READ_PREFETCH;
  }

  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_BULK_READ_PREFETCH;
  return Math.min(MAX_BULK_READ_PREFETCH, Math.max(1, parsed));
}

async function* prefetchInOrder<T>(
  items: Iterable<T>,
  load: (item: T) => Promise<unknown>,
  concurrency?: unknown,
): AsyncGenerator<PrefetchResult<T>> {
  const values = Array.from(items);
  const limit = normalizePrefetchConcurrency(concurrency);
  const pending = new Map<number, Promise<PrefetchResult<T>>>();
  let nextToStart = 0;

  const start = (index: number): void => {
    const item = values[index];
    const result = Promise.resolve()
      .then(() => load(item))
      .then(
        (value: unknown) => ({ item, value }),
        (error: unknown) => ({ item, error }),
      );
    pending.set(index, result);
  };

  while (nextToStart < values.length && pending.size < limit) {
    start(nextToStart);
    nextToStart += 1;
  }

  for (let index = 0; index < values.length; index += 1) {
    const result = await pending.get(index);
    pending.delete(index);
    if (result === undefined) continue;

    if (nextToStart < values.length) {
      start(nextToStart);
      nextToStart += 1;
    }

    yield result;
  }
}

export { normalizePrefetchConcurrency, prefetchInOrder };