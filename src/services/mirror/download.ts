/**
 * @fileoverview Bounded HTTPS requests for reviewed source files, with the errors and retries they share.
 * @module services/mirror/download
 */
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

/** Fatal change to the identity or layout of reviewed source data. */
export class SourceIdentityError extends Error {}

export class TransientSourceError extends Error {
  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }

  readonly retryAfterMs: number | undefined;
}

function retryDelay(value: string | null): number | undefined {
  if (value === null) return undefined;
  const waitMs = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(waitMs) ? Math.max(0, Math.min(60_000, waitMs)) : undefined;
}

/** One request that returns any status, leaving redirects to the caller. `host` names the source in errors. */
export async function request(
  url: URL,
  signal: AbortSignal,
  { host, method = 'GET' }: { host: string; method?: 'GET' | 'HEAD' },
): Promise<Response> {
  const headersTimeout = new AbortController();
  const timeout = setTimeout(() => headersTimeout.abort(), 25_000);
  try {
    return await fetch(url, {
      method,
      signal: AbortSignal.any([signal, headersTimeout.signal]),
      headers: {
        'User-Agent': 'genealogy-mcp-server (https://github.com/cyanheads/genealogy-mcp-server)',
      },
      redirect: 'manual',
    });
  } catch {
    signal.throwIfAborted();
    throw new TransientSourceError(`${host} connection failed.`);
  } finally {
    clearTimeout(timeout);
  }
}

/** The error for a response whose status isn't usable. Transient statuses can be retried. */
export function statusError(response: Response, host: string): Error {
  const message = `${host} returned HTTP ${response.status}.`;
  return [408, 429, 500, 502, 503, 504].includes(response.status)
    ? new TransientSourceError(message, retryDelay(response.headers.get('retry-after')))
    : new Error(message);
}

/**
 * Read a response body. After 45 seconds without data it aborts `idle`, which the request must have
 * been given, so a stalled download fails instead of looking complete.
 */
export async function* bodyChunks(
  response: Response,
  name: string,
  signal: AbortSignal,
  idle: AbortController,
): AsyncGenerator<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) throw new TransientSourceError(`Missing download stream for ${name}.`);
  let done = false;
  try {
    for (;;) {
      let read: Awaited<ReturnType<typeof reader.read>>;
      const timeout = setTimeout(() => idle.abort(), 45_000);
      try {
        read = await reader.read();
      } catch {
        signal.throwIfAborted();
        throw new TransientSourceError(`Download interrupted for ${name}.`);
      } finally {
        clearTimeout(timeout);
      }
      if (read.done) {
        done = true;
        return;
      }
      yield read.value;
    }
  } finally {
    if (!done) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function isTransient(err: unknown): boolean {
  return (
    err instanceof TransientSourceError ||
    (err instanceof Error &&
      (err.name === 'TimeoutError' || (err.name === 'TypeError' && err.message === 'terminated')))
  );
}

/** Wait before the next of three attempts, or rethrow an error that a retry can't fix. */
export async function retryPause(
  err: unknown,
  attempt: number,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  if (attempt >= 2 || !isTransient(err)) throw err;
  const delayMs = err instanceof TransientSourceError ? err.retryAfterMs : undefined;
  await delay(delayMs ?? 1000 * 2 ** attempt, undefined, { signal });
}

/**
 * Collect a byte stream into a single pre-allocated `Buffer.allocUnsafe(expectedBytes)` while
 * computing its MD5 hex digest incrementally. Throws `SourceIdentityError` if total bytes exceed or
 * fall short of `expectedBytes`, avoiding the 2x peak memory overhead of `Buffer.concat`.
 */
export async function readExactBuffer(
  chunks: AsyncIterable<Uint8Array>,
  expectedBytes: number,
  name: string,
  signal?: AbortSignal,
): Promise<{ buffer: Buffer; md5: string }> {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0) {
    throw new SourceIdentityError(`Invalid expected size for ${name}.`);
  }
  const buffer = Buffer.allocUnsafe(expectedBytes);
  const hash = createHash('md5');
  let offset = 0;
  for await (const chunk of chunks) {
    signal?.throwIfAborted();
    if (chunk.byteLength === 0) continue;
    if (offset + chunk.byteLength > expectedBytes) {
      throw new SourceIdentityError(`Download exceeds reviewed size for ${name}.`);
    }
    buffer.set(chunk, offset);
    hash.update(chunk);
    offset += chunk.byteLength;
  }
  signal?.throwIfAborted();
  if (offset !== expectedBytes) {
    throw new SourceIdentityError(`Download size did not match reviewed size for ${name}.`);
  }
  return { buffer, md5: hash.digest('hex') };
}
