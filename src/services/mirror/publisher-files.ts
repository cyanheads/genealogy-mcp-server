/**
 * @fileoverview Files a publisher serves from its own site and replaces in place, read over HTTPS.
 * @module services/mirror/publisher-files
 */
import { createHash } from 'node:crypto';
import {
  abortableDelay,
  bodyChunks,
  hasIdentityEncoding,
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
  const url = new URL(item);
  return !url.search && url.pathname.endsWith('/') ? new URL(encodeURIComponent(name), url) : url;
}

const figshare = 'https://ndownloader.figshare.com';
const dataWA = 'https://catalogue.data.wa.gov.au';
const galway = 'https://opendata-galwaycoco.hub.arcgis.com';
const replicas = 'https://services1.arcgis.com';
const exportHosts = new Set([figshare, dataWA, galway]);

/** These publishers issue short-lived GET links. Check each hop against the requested resource. */
function exportDestination(from: URL, to: URL): boolean {
  switch (from.origin) {
    case figshare: {
      const id = /^\/files\/(\d+)$/u.exec(from.pathname)?.[1];
      return (
        !!id &&
        to.origin === 'https://s3-eu-west-1.amazonaws.com' &&
        to.pathname.startsWith(`/pstorage-sheffield-5641355/${id}/`)
      );
    }
    case dataWA: {
      const resource = /\/resource\/([\da-f-]+)\/download\/([^/]+)$/u.exec(from.pathname);
      return (
        !!resource &&
        to.origin === 'https://datawa-prod-storage.s3.ap-southeast-2.amazonaws.com' &&
        to.pathname === `/resources/${resource[1]}/${resource[2]}`
      );
    }
    case galway:
      return (
        to.origin === replicas &&
        /^\/mJI7JYqAOKXPG7Hh\/arcgis\/rest\/services\/GCC_Burial_Download_View\/FeatureServer\/replicafilescache\/GCC_Burial_Download_View_-?\d+\.csv$/u.test(
          to.pathname,
        )
      );
    case replicas:
      return (
        to.origin === 'https://stg-arcgisazurecdataprod1.az.arcgis.com' &&
        /^\/exportfiles-[\d-]+\//u.test(to.pathname) &&
        to.pathname.split('/').at(-1) === from.pathname.split('/').at(-1)
      );
    default:
      return false;
  }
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
  fileName: string,
  signal: AbortSignal,
  options?: PublisherRequestOptions,
  method?: 'HEAD',
): Promise<Response> {
  let url = initialUrl;
  const exporting = exportHosts.has(initialUrl.origin);
  const maxRedirects = exporting || options?.acceptRedirects ? 5 : 0;
  let redirects = 0;
  let polls = 0;
  for (;;) {
    signal.throwIfAborted();
    await paceHost(url.hostname, options?.minGapMs, signal);
    const response = await request(url, signal, {
      fileName,
      host: url.hostname,
      ...(method && { method }),
    });
    if (response.status === 200) return response;
    await response.body?.cancel().catch(() => {});
    if (
      response.status === 429 &&
      url === initialUrl &&
      url.href === 'https://zenodo.org/api/records/3611322/files/warsampo.zip/content'
    ) {
      await retryPause(statusError(response, url.hostname, fileName), 0, signal);
      url = new URL('https://zenodo.org/records/3611322/files/warsampo.zip');
      continue;
    }
    if (response.status === 202 && url.origin === galway) {
      if (polls === 5) throw new TransientSourceError('Galway export is still pending.');
      await abortableDelay(1000 * 2 ** polls, signal);
      polls++;
      continue;
    }
    if (!maxRedirects || ![301, 302, 303, 307, 308].includes(response.status)) {
      throw statusError(response, url.hostname, fileName);
    }
    if (redirects === maxRedirects) {
      throw new SourceIdentityError(`${initialUrl.hostname} exceeded the redirect limit.`);
    }
    const location = response.headers.get('location');
    if (!location) {
      throw new SourceIdentityError(`${url.hostname} redirect has no destination.`);
    }
    const nextUrl = URL.parse(location, url);
    if (
      nextUrl?.protocol !== 'https:' ||
      (exporting ? !exportDestination(url, nextUrl) : nextUrl.origin !== initialUrl.origin) ||
      nextUrl.username ||
      nextUrl.password
    ) {
      throw new SourceIdentityError(`${url.hostname} redirected outside the reviewed origin.`);
    }
    url = nextUrl;
    redirects++;
  }
}

/** Open a file's bytes. */
export async function openPublisherFile(
  file: MirrorFile,
  signal: AbortSignal,
  options?: PublisherRequestOptions,
): Promise<AsyncIterable<Uint8Array>> {
  const url = publisherFileUrl(file);
  const idle = new AbortController();
  const response = await open(url, file.name, AbortSignal.any([signal, idle.signal]), options);
  return bodyChunks(response, file.name, signal, idle, url.hostname);
}

async function measureDownload(chunks: AsyncIterable<Uint8Array>) {
  const hash = createHash('md5');
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { bytes, md5: hash.digest('hex') };
}

async function readIdentity(
  file: MirrorFile,
  signal: AbortSignal,
  options?: PublisherRequestOptions,
): Promise<MirrorFile> {
  const url = publisherFileUrl(file);
  const pinnedWayback = isPinnedWaybackUrl(url);
  if (exportHosts.has(url.origin)) {
    // A signed GET cannot be replayed as HEAD, and generated exports may have no timestamp.
    const idle = new AbortController();
    const response = await open(url, file.name, AbortSignal.any([signal, idle.signal]), options);
    const { bytes, md5 } = await measureDownload(
      bodyChunks(response, file.name, signal, idle, url.hostname),
    );
    if (!bytes) throw new TransientSourceError(`Empty export for ${file.name}.`);
    if (url.origin !== galway && (bytes !== file.bytes || md5 !== file.md5))
      throw new SourceIdentityError(`Reviewed download changed for ${file.name}.`);
    const modified = new Date(response.headers.get('last-modified') ?? Number.NaN);
    const date = modified.getUTCFullYear() > 1970 ? modified.toISOString().slice(0, 10) : file.date;
    return { ...file, bytes, md5, date };
  }
  const allowMissingLength = options?.allowMissingContentLength ?? pinnedWayback;
  const response = await open(url, file.name, signal, options, 'HEAD');
  const { headers } = response;
  if (!hasIdentityEncoding(headers)) {
    await response.body?.cancel().catch(() => {});
    throw new SourceIdentityError(
      `${url.hostname} returned non-identity Content-Encoding for ${file.name}.`,
    );
  }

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
    const measured = await measureDownload(await openPublisherFile(file, signal, options));
    if (measured.bytes !== bytes)
      throw new TransientSourceError(`Download incomplete for ${file.name}.`);
    return { ...file, bytes, date, md5: measured.md5 };
  }

  // HEAD returned 200 without Content-Length and allowMissingLength is enabled.
  if (contentMd5 !== undefined && contentMd5 === file.md5 && file.bytes > 0) {
    return date === file.date ? file : { ...file, date };
  }
  if (pinnedWayback && file.bytes > 0 && hexMd5Pattern.test(file.md5)) {
    // Pinned Wayback capture: exact bytes and MD5 are enforced while streaming the GET body.
    return date === file.date ? file : { ...file, date };
  }

  const measured = await measureDownload(await openPublisherFile(file, signal, options));
  if (!measured.bytes) {
    throw new SourceIdentityError(`${url.hostname} stated no size for ${file.name}.`);
  }
  return { ...file, bytes: measured.bytes, date, md5: measured.md5 };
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
