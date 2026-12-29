/**
 * @fileoverview Bounded HTTPS requests for reviewed source files, with the errors and retries they share.
 * @module services/mirror/download
 */
import { createHash } from 'node:crypto';

const mirrorUserAgent = 'genealogy-mcp-server (https://github.com/cyanheads/genealogy-mcp-server)';

/** Fatal change to the identity or layout of reviewed source data. */
export class SourceIdentityError extends Error {}

export class TransientSourceError extends Error {
  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }

  readonly retryAfterMs: number | undefined;
}

/** Sleep for `ms` milliseconds unless `signal` aborts first. */
export function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Whether a response omits `Content-Encoding` or declares only `identity` (uncompressed stored bytes). */
export function hasIdentityEncoding(headers: Headers): boolean {
  const encoding = headers.get('content-encoding')?.trim().toLowerCase();
  return !encoding || encoding === 'identity';
}

function retryDelay(value: string | null): number | undefined {
  if (value === null) return undefined;
  const waitMs = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(waitMs) ? Math.max(0, Math.min(60_000, waitMs)) : undefined;
}

/** Options for a single mirror HTTP request. */
export interface MirrorRequestOptions {
  /** Optional filename included in timeout and transport errors. */
  fileName?: string | undefined;
  /** Optional extra headers such as `Range`; `User-Agent` and `Accept-Encoding: identity` are always preserved. */
  headers?: Readonly<Record<string, string>> | undefined;
  /** Resolved source hostname named in errors. */
  host: string;
  method?: 'GET' | 'HEAD' | undefined;
}

/** One request that returns any status, leaving redirects to the caller. `host` names the source in errors. */
export async function request(
  url: URL,
  signal: AbortSignal,
  { fileName, headers, host, method = 'GET' }: MirrorRequestOptions,
): Promise<Response> {
  const headersTimeout = new AbortController();
  const timeout = setTimeout(() => headersTimeout.abort(), 25_000);
  const requestHeaders = new Headers(headers);
  requestHeaders.set('Accept-Encoding', 'identity');
  requestHeaders.set('User-Agent', mirrorUserAgent);
  try {
    return await fetch(url, {
      method,
      signal: AbortSignal.any([signal, headersTimeout.signal]),
      headers: requestHeaders,
      redirect: 'manual',
    });
  } catch {
    signal.throwIfAborted();
    const target = fileName ? ` for ${fileName}` : '';
    if (headersTimeout.signal.aborted) {
      throw new TransientSourceError(`${host} timed out waiting for headers${target}.`);
    }
    throw new TransientSourceError(`${host} connection failed${target}.`);
  } finally {
    clearTimeout(timeout);
  }
}

/** The error for a response whose status isn't usable. Transient statuses can be retried. */
export function statusError(response: Response, host: string, fileName?: string): Error {
  const target = fileName ? ` for ${fileName}` : '';
  const message = `${host} returned HTTP ${response.status}${target}.`;
  return [408, 429, 500, 502, 503, 504].includes(response.status)
    ? new TransientSourceError(message, retryDelay(response.headers.get('retry-after')))
    : new Error(message);
}

const idleTimeoutMs = 45_000;
const maxConsecutiveEmptyChunks = 1024;

function readNextChunk<T>(
  reader: { read(): Promise<T> },
  signal: AbortSignal,
  idle: AbortController,
  timeoutMs: number,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      idle.signal.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => finish(() => reject(undefined));
    signal.addEventListener('abort', onAbort, { once: true });
    idle.signal.addEventListener('abort', onAbort, { once: true });
    const timeout = setTimeout(() => idle.abort(), timeoutMs);
    try {
      reader.read().then(
        (result) => finish(() => resolve(result)),
        (err: unknown) => finish(() => reject(err)),
      );
    } catch (err) {
      finish(() => reject(err));
    }
  });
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
  host?: string,
): AsyncGenerator<Uint8Array> {
  const fromHost = host ? ` from ${host}` : '';
  const reader = response.body?.getReader();
  if (!reader) throw new TransientSourceError(`Missing download stream for ${name}${fromHost}.`);
  const stallMessage = `Download stalled for ${name}${fromHost}.`;
  const throwIfStopped = () => {
    signal.throwIfAborted();
    if (idle.signal.aborted) throw new TransientSourceError(stallMessage);
  };
  let done = false;
  let remainingIdleMs = idleTimeoutMs;
  let consecutiveEmptyChunks = 0;
  try {
    for (;;) {
      throwIfStopped();
      const startedAt = Date.now();
      let read: Awaited<ReturnType<typeof reader.read>>;
      try {
        read = await readNextChunk(reader, signal, idle, remainingIdleMs);
      } catch {
        throwIfStopped();
        throw new TransientSourceError(`Download interrupted for ${name}${fromHost}.`);
      }
      throwIfStopped();
      if (read.done) {
        done = true;
        return;
      }
      if (read.value.byteLength === 0) {
        remainingIdleMs = Math.max(0, remainingIdleMs - Math.max(0, Date.now() - startedAt));
        consecutiveEmptyChunks++;
        if (remainingIdleMs === 0 || consecutiveEmptyChunks >= maxConsecutiveEmptyChunks) {
          idle.abort();
          throw new TransientSourceError(stallMessage);
        }
        continue;
      }
      remainingIdleMs = idleTimeoutMs;
      consecutiveEmptyChunks = 0;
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
  await abortableDelay(delayMs ?? 1000 * 2 ** attempt, signal);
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
