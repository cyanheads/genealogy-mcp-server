/**
 * @fileoverview Files a publisher serves from its own site and replaces in place, read over HTTPS.
 * @module services/mirror/publisher-files
 */
import { createHash } from 'node:crypto';
import {
  bodyChunks,
  request,
  retryPause,
  SourceIdentityError,
  statusError,
  TransientSourceError,
} from './download.js';
import type { MirrorFile } from './mirror-sources.js';

/** Optional transport controls for publisher endpoints with non-standard headers or rate limits. */
export interface PublisherRequestOptions {
  /** Follow up to five same-origin HTTPS redirects instead of failing on 3xx responses. */
  acceptRedirects?: boolean | undefined;
  /**
   * Permit HTTP 200 responses that omit `Content-Length` (for example pinned Wayback Machine
   * captures of chunked upstream responses). Defaults to `true` for pinned Wayback URLs and
   * `false` for all other publishers.
   */
  allowMissingContentLength?: boolean | undefined;
  /** Minimum delay in milliseconds between sequential request starts to the same hostname. */
  minGapMs?: number | undefined;
}

const pinnedWaybackPattern = /^https:\/\/web\.archive\.org\/web\/\d{14}id_\//;
const hexMd5Pattern = /^[a-fA-F0-9]{32}$/;
const base64Md5Pattern = /^[A-Za-z0-9+/]{22}==$/;

const hostChains = new Map<string, Promise<void>>();
const hostNextAllowedAt = new Map<string, number>();

/** Whether an item is a folder or direct URL on a publisher's site instead of an Internet Archive item. */
export const isPublisherItem = (item: string): boolean => item.startsWith('https://');

/** Whether a URL is a pinned raw Wayback Machine snapshot (`web.archive.org/web/<ts>id_/`). */
export function isPinnedWaybackUrl(url: string | URL): boolean {
  return pinnedWaybackPattern.test(typeof url === 'string' ? url : url.href);
}

/**
 * Resolve a publisher file's download URL. Folder URLs ending in `/` append the encoded filename;
 * direct file URLs (including full pinned Wayback URLs) are used as-is without mangling path bytes.
 */
export function publisherFileUrl({ item, name }: Pick<MirrorFile, 'item' | 'name'>): URL {
  if (item.endsWith('/')) return new URL(encodeURIComponent(name), item);
  const encoded = encodeURIComponent(name);
  if (item.endsWith(`/${encoded}`) || item.endsWith(`/${name}`) || isPinnedWaybackUrl(item)) {
    return new URL(item);
  }
  return new URL(encoded, item);
}

/**
 * Parse an HTTP `Content-MD5` header (RFC 1864 base64 16-byte digest or 32-char hex digest) into a
 * 32-character lowercase hex string. Returns `undefined` when absent or malformed.
 */
export function parseContentMd5(header: string | null): string | undefined {
  if (header === null) return undefined;
  const trimmed = header.trim();
  if (hexMd5Pattern.test(trimmed)) return trimmed.toLowerCase();
  if (!base64Md5Pattern.test(trimmed)) return undefined;
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.length !== 16 || decoded.toString('base64') !== trimmed) return undefined;
  return decoded.toString('hex');
}

function waitForTurn(previous: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    previous.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
    );
  });
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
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

async function paceHost(
  host: string,
  minGapMs: number | undefined,
  signal: AbortSignal,
): Promise<void> {
  if (!minGapMs || minGapMs <= 0) return;
  signal.throwIfAborted();
  const previous = hostChains.get(host) ?? Promise.resolve();
  const { promise: next, resolve: release } = Promise.withResolvers<void>();
  hostChains.set(host, next);
  try {
    await waitForTurn(previous, signal);
    signal.throwIfAborted();
    const waitMs = (hostNextAllowedAt.get(host) ?? 0) - Date.now();
    if (waitMs > 0) await abortableDelay(waitMs, signal);
    hostNextAllowedAt.set(host, Date.now() + minGapMs);
  } finally {
    release();
    if (hostChains.get(host) === next) hostChains.delete(host);
  }
}

async function open(
  initialUrl: URL,
  signal: AbortSignal,
  options?: PublisherRequestOptions,
  method?: 'HEAD',
): Promise<Response> {
  let url = initialUrl;
  const maxRedirects = options?.acceptRedirects ? 5 : 0;
  for (let redirect = 0; redirect <= maxRedirects; redirect++) {
    await paceHost(url.hostname, options?.minGapMs, signal);
    const response = await request(url, signal, { host: url.hostname, ...(method && { method }) });
    if (response.status === 200) return response;
    await response.body?.cancel();
    if (!options?.acceptRedirects || ![301, 302, 303, 307, 308].includes(response.status)) {
      throw statusError(response, url.hostname);
    }
    const location = response.headers.get('location');
    if (!location) {
      throw new SourceIdentityError(`${url.hostname} redirect has no destination.`);
    }
    const nextUrl = new URL(location, url);
    if (
      nextUrl.protocol !== 'https:' ||
      nextUrl.origin !== initialUrl.origin ||
      nextUrl.username ||
      nextUrl.password
    ) {
      throw new SourceIdentityError(`${url.hostname} redirected outside the reviewed origin.`);
    }
    url = nextUrl;
  }
  throw new SourceIdentityError(`${initialUrl.hostname} exceeded the redirect limit.`);
}

/** Open a file's bytes. */
export async function openPublisherFile(
  file: MirrorFile,
  signal: AbortSignal,
  options?: PublisherRequestOptions,
): Promise<AsyncIterable<Uint8Array>> {
  const idle = new AbortController();
  const response = await open(
    publisherFileUrl(file),
    AbortSignal.any([signal, idle.signal]),
    options,
  );
  return bodyChunks(response, file.name, signal, idle);
}

async function readIdentity(
  file: MirrorFile,
  signal: AbortSignal,
  options?: PublisherRequestOptions,
): Promise<MirrorFile> {
  const url = publisherFileUrl(file);
  const pinnedWayback = isPinnedWaybackUrl(url);
  const allowMissingLength = options?.allowMissingContentLength ?? pinnedWayback;
  const { headers } = await open(url, signal, options, 'HEAD');

  const rawLength = headers.get('content-length');
  const bytes = rawLength !== null && rawLength.trim() !== '' ? Number(rawLength) : Number.NaN;
  const hasLength = Number.isSafeInteger(bytes) && bytes > 0;
  if (!hasLength && !allowMissingLength) {
    throw new SourceIdentityError(`${url.hostname} stated no size for ${file.name}.`);
  }

  const modifiedHeader =
    headers.get('last-modified') ??
    (pinnedWayback ? headers.get('x-archive-orig-last-modified') : null);
  const modified = new Date(modifiedHeader ?? Number.NaN);
  // Some publishers send the Unix epoch when they have no date.
  const date = modified.getUTCFullYear() > 1970 ? modified.toISOString().slice(0, 10) : file.date;
  const contentMd5 = parseContentMd5(headers.get('content-md5'));

  if (hasLength) {
    if (contentMd5 !== undefined) {
      if (bytes === file.bytes && contentMd5 === file.md5) {
        return date === file.date ? file : { ...file, date };
      }
      return { ...file, bytes, date, md5: contentMd5 };
    }
    if (bytes === file.bytes && date === file.date) return file;
    const hash = createHash('md5');
    let received = 0;
    for await (const chunk of await openPublisherFile(file, signal, options)) {
      received += chunk.length;
      hash.update(chunk);
    }
    if (received !== bytes) throw new TransientSourceError(`Download incomplete for ${file.name}.`);
    return { ...file, bytes, date, md5: hash.digest('hex') };
  }

  // HEAD returned 200 without Content-Length and allowMissingLength is enabled.
  if (contentMd5 !== undefined && contentMd5 === file.md5 && file.bytes > 0) {
    return date === file.date ? file : { ...file, date };
  }
  if (pinnedWayback && file.bytes > 0 && hexMd5Pattern.test(file.md5)) {
    // Pinned Wayback capture: exact bytes and MD5 are enforced while streaming the GET body.
    return date === file.date ? file : { ...file, date };
  }

  const hash = createHash('md5');
  let received = 0;
  for await (const chunk of await openPublisherFile(file, signal, options)) {
    received += chunk.length;
    hash.update(chunk);
  }
  if (received <= 0) {
    throw new SourceIdentityError(`${url.hostname} stated no size for ${file.name}.`);
  }
  return { ...file, bytes: received, date, md5: hash.digest('hex') };
}

/**
 * Resolve a file's current size, date and digest. Uses `Content-MD5` on `HEAD` when published;
 * otherwise downloads once to hash whenever size or modification date changed. Pinned Wayback
 * captures that omit `Content-Length` verify exact bytes and digest during the import stream.
 */
export async function verifyPublisherFile(
  file: MirrorFile,
  callerSignal: AbortSignal,
  options?: PublisherRequestOptions,
): Promise<MirrorFile> {
  const deadline = AbortSignal.any([callerSignal, AbortSignal.timeout(1_800_000)]);
  for (let attempt = 0; ; attempt++) {
    try {
      return await readIdentity(
        file,
        AbortSignal.any([deadline, AbortSignal.timeout(600_000)]),
        options,
      );
    } catch (err) {
      await retryPause(err, attempt, deadline);
    }
  }
}
