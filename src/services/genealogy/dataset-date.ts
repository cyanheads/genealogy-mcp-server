/**
 * @fileoverview Read the date a dataset was last updated without slowing the search beside it.
 * @module services/genealogy/dataset-date
 */

const ttlMs = 86_400_000;
const timeoutMs = 3_000;
const cache = new Map<string, { fetched: number; date: string }>();
const inFlight = new Map<string, Promise<string | undefined>>();

/** Resolve when the shared read does, or reject as soon as this caller's own signal aborts. */
function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * The `YYYY-MM-DD` update date that `read` finds in a dataset's JSON metadata, cached for a day per
 * URL. It runs outside the search pacer with its own three-second timeout and no retry, and concurrent
 * callers share one read. An outage gives the last known date or undefined, and is never cached.
 */
export async function datasetDate(
  url: string,
  read: (body: unknown) => string | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  signal.throwIfAborted();
  const cached = cache.get(url);
  if (cached && Date.now() - cached.fetched < ttlMs) return cached.date;
  let pending = inFlight.get(url);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await fetch(new URL(url), {
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'manual',
          headers: {
            Accept: 'application/json',
            'User-Agent':
              'genealogy-mcp-server (https://github.com/cyanheads/genealogy-mcp-server)',
          },
        });
        if (!res.ok) {
          await res.body?.cancel();
          return cached?.date;
        }
        const date = read(await res.json());
        if (date !== undefined) cache.set(url, { fetched: Date.now(), date });
        return date ?? cached?.date;
      } catch {
        return cached?.date;
      } finally {
        inFlight.delete(url);
      }
    })();
    inFlight.set(url, pending);
  }
  return await untilAborted(pending, signal);
}
