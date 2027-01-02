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
  /** Resume interrupted GET streams with `Range: bytes=<offset>-` (enabled automatically for Hugging Face resolve URLs). */
  resumable?: boolean | undefined;
}

const pinnedWaybackPattern = /^https:\/\/web\.archive\.org\/web\/\d{14}id_\//;
const hexMd5Pattern = /^[a-fA-F0-9]{32}$/;
const hexSha256Pattern = /^[a-fA-F0-9]{64}$/;
const base64Md5Pattern = /^[A-Za-z0-9+/]{22}==$/;
const positiveIntPattern = /^\d+$/;
const contentRangePattern = /^bytes (\d+)-(\d+)\/(\d+)$/i;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const huggingFace = 'https://huggingface.co';
const hfResolvePathPattern = /^\/datasets\/[^/]+\/[^/]+\/resolve\/([0-9a-f]{40})\/.+$/u;
const hfCdnHostnamePattern = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.hf\.co$/u;

const hostChains = new Map<string, Promise<void>>();
const hostNextAllowedAt = new Map<string, number>();

/** Whether an item is a folder or direct URL on a publisher's site instead of an Internet Archive item. */
export const isPublisherItem = (item: string): boolean => item.startsWith('https://');

/** Whether a URL is a pinned raw Wayback Machine snapshot (`web.archive.org/web/<ts>id_/`). */
export function isPinnedWaybackUrl(url: string | URL): boolean {
  return pinnedWaybackPattern.test(typeof url === 'string' ? url : url.href);
}

/** Whether a URL is a commit-pinned Hugging Face Hub dataset resolve URL. */
export function isHuggingFaceResolveUrl(url: string | URL): boolean {
  const parsed = typeof url === 'string' ? URL.parse(url) : url;
  return parsed?.origin === huggingFace && hfResolvePathPattern.test(parsed.pathname);
}

function huggingFaceCommit(url: URL): string | undefined {
  return url.origin === huggingFace ? hfResolvePathPattern.exec(url.pathname)?.[1] : undefined;
}

/** Allowlisted HTTPS CDN hops for commit-pinned Hugging Face Hub resolve URLs. */
function huggingFaceDestination(from: URL, to: URL): boolean {
  if (from.origin !== huggingFace) return false;
  return (
    to.protocol === 'https:' &&
    !to.username &&
    !to.password &&
    !to.port &&
    (to.origin === huggingFace || hfCdnHostnamePattern.test(to.hostname))
  );
}

/** Parse a Hugging Face `X-Linked-ETag` header (optional surrounding quotes, 64-hex SHA-256). */
export function parseLinkedSha256(header: string | null): string | undefined {
  if (header === null) return undefined;
  const trimmed = header.trim();
  const unquoted =
    trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1).trim() : trimmed;
  return hexSha256Pattern.test(unquoted) ? unquoted.toLowerCase() : undefined;
}

function parsePositiveInt(header: string | null): number | undefined {
  if (header === null) return undefined;
  const trimmed = header.trim();
  if (!positiveIntPattern.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function parseContentRange(
  header: string | null,
): { end: number; start: number; total: number } | undefined {
  if (header === null) return undefined;
  const match = contentRangePattern.exec(header.trim());
  if (!match?.[1] || !match[2] || !match[3]) return undefined;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total)) {
    return undefined;
  }
  return { start, end, total };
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
  headers?: Readonly<Record<string, string>>,
): Promise<{ host: string; response: Response }> {
  let url = initialUrl;
  const exporting = exportHosts.has(initialUrl.origin);
  const hfResolve = isHuggingFaceResolveUrl(initialUrl);
  const maxRedirects = exporting || hfResolve || options?.acceptRedirects ? 5 : 0;
  let redirects = 0;
  let polls = 0;
  for (;;) {
    signal.throwIfAborted();
    await paceHost(url.hostname, options?.minGapMs, signal);
    const response = await request(url, signal, {
      fileName,
      host: url.hostname,
      ...(method && { method }),
      ...(headers && { headers }),
    });
    if (response.status === 200 || (headers?.Range !== undefined && response.status === 206)) {
      return { host: url.hostname, response };
    }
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
    if (!maxRedirects || !redirectStatuses.has(response.status)) {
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
    const allowedDestination = exporting
      ? nextUrl !== null && exportDestination(url, nextUrl)
      : hfResolve
        ? nextUrl !== null && huggingFaceDestination(url, nextUrl)
        : nextUrl?.origin === initialUrl.origin;
    if (
      nextUrl?.protocol !== 'https:' ||
      !allowedDestination ||
      nextUrl.username ||
      nextUrl.password
    ) {
      throw new SourceIdentityError(`${url.hostname} redirected outside the reviewed origin.`);
    }
    url = nextUrl;
    redirects++;
  }
}

interface OpenPublisherSegment {
  expectedSegmentBytes: number;
  host: string;
  idle: AbortController;
  response: Response;
}

async function openPublisherSegment(
  url: URL,
  file: MirrorFile,
  offset: number,
  signal: AbortSignal,
  options?: PublisherRequestOptions,
): Promise<OpenPublisherSegment> {
  const idle = new AbortController();
  const requestSignal = AbortSignal.any([signal, idle.signal]);
  const { host, response } = await open(
    url,
    file.name,
    requestSignal,
    options,
    undefined,
    offset > 0 ? { Range: `bytes=${offset}-` } : undefined,
  );
  const fail = async (err: Error): Promise<never> => {
    idle.abort();
    await response.body?.cancel().catch(() => {});
    throw err;
  };
  if (offset > 0 && response.status === 200) {
    return fail(
      new TransientSourceError(`${host} ignored Range request (HTTP 200) for ${file.name}.`),
    );
  }
  if (!hasIdentityEncoding(response.headers)) {
    return fail(
      new SourceIdentityError(`${host} returned non-identity Content-Encoding for ${file.name}.`),
    );
  }
  let expectedSegmentBytes = file.bytes;
  if (offset > 0) {
    const range = parseContentRange(response.headers.get('content-range'));
    if (
      !range ||
      range.start !== offset ||
      range.end < offset ||
      range.end >= file.bytes ||
      range.total !== file.bytes
    ) {
      return fail(
        new SourceIdentityError(`${host} returned invalid Content-Range for ${file.name}.`),
      );
    }
    expectedSegmentBytes = range.end - offset + 1;
  }
  const rawLength = response.headers.get('content-length');
  if (rawLength !== null && parsePositiveInt(rawLength) !== expectedSegmentBytes) {
    return fail(
      new SourceIdentityError(`${host} returned mismatched Content-Length for ${file.name}.`),
    );
  }
  if (!response.body) {
    return fail(new TransientSourceError(`Missing download stream for ${file.name} from ${host}.`));
  }
  return { expectedSegmentBytes, host, idle, response };
}

/** Open a file's bytes, resuming mid-stream drops via `Range` for Hugging Face and opt-in resumable hosts. */
export async function openPublisherFile(
  file: MirrorFile,
  signal: AbortSignal,
  options?: PublisherRequestOptions,
): Promise<AsyncIterable<Uint8Array>> {
  const url = publisherFileUrl(file);
  if (!options?.resumable && !isHuggingFaceResolveUrl(url)) {
    const idle = new AbortController();
    const { response } = await open(
      url,
      file.name,
      AbortSignal.any([signal, idle.signal]),
      options,
    );
    return bodyChunks(response, file.name, signal, idle, url.hostname);
  }

  let noProgressFailures = 0;
  const pauseBeforeRetry = async (err: unknown, madeProgress: boolean): Promise<void> => {
    await retryPause(err, madeProgress ? 0 : noProgressFailures++, signal);
  };
  const openNextSegment = async (offset: number): Promise<OpenPublisherSegment> => {
    for (;;) {
      signal.throwIfAborted();
      try {
        return await openPublisherSegment(url, file, offset, signal, options);
      } catch (err) {
        await pauseBeforeRetry(err, false);
      }
    }
  };
  const initialSegment = await openNextSegment(0);

  return (async function* () {
    let segment: OpenPublisherSegment | undefined = initialSegment;
    let offset = 0;
    try {
      while (offset < file.bytes) {
        const current = segment ?? (await openNextSegment(offset));
        segment = undefined;
        let segmentBytes = 0;
        let completedNormally = false;
        let streamError: unknown;
        try {
          for await (const chunk of bodyChunks(
            current.response,
            file.name,
            signal,
            current.idle,
            current.host,
          )) {
            if (chunk.byteLength === 0) continue;
            if (
              segmentBytes + chunk.byteLength > current.expectedSegmentBytes ||
              offset + chunk.byteLength > file.bytes
            ) {
              throw new SourceIdentityError(`Download exceeds reviewed size for ${file.name}.`);
            }
            segmentBytes += chunk.byteLength;
            offset += chunk.byteLength;
            noProgressFailures = 0;
            yield chunk;
          }
          completedNormally = true;
        } catch (err) {
          streamError = err;
        } finally {
          if (!completedNormally) current.idle.abort();
        }
        if (streamError !== undefined) {
          await pauseBeforeRetry(streamError, segmentBytes > 0);
          continue;
        }
        if (offset >= file.bytes) return;
        if (segmentBytes === current.expectedSegmentBytes && segmentBytes > 0) continue;
        await pauseBeforeRetry(
          new TransientSourceError(
            `${current.host} closed download early at byte ${offset} of ${file.bytes} for ${file.name}.`,
          ),
          segmentBytes > 0,
        );
      }
    } finally {
      if (segment) {
        segment.idle.abort();
        await segment.response.body?.cancel().catch(() => {});
      }
    }
  })();
}

async function measureDownload(chunks: AsyncIterable<Uint8Array>) {
  const md5Hash = createHash('md5');
  const sha256Hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.length;
    md5Hash.update(chunk);
    sha256Hash.update(chunk);
  }
  return { bytes, md5: md5Hash.digest('hex'), sha256: sha256Hash.digest('hex') };
}

function withMeasuredDigests(
  file: MirrorFile,
  measured: { bytes: number; md5: string; sha256: string },
  date: string,
): MirrorFile {
  const updated: MirrorFile = { ...file, bytes: measured.bytes, date };
  if (file.sha256 !== undefined) updated.sha256 = measured.sha256;
  if (file.md5 !== undefined || file.sha256 === undefined) updated.md5 = measured.md5;
  return updated;
}

async function verifyHuggingFaceResolve(
  file: MirrorFile,
  url: URL,
  signal: AbortSignal,
  options?: PublisherRequestOptions,
): Promise<MirrorFile> {
  const expectedSha256 = file.sha256?.toLowerCase();
  if (!expectedSha256 || !hexSha256Pattern.test(expectedSha256)) {
    throw new SourceIdentityError(
      `Hugging Face file ${file.name} must declare a 64-character SHA-256 digest.`,
    );
  }
  await paceHost(url.hostname, options?.minGapMs, signal);
  const response = await request(url, signal, {
    fileName: file.name,
    host: url.hostname,
    method: 'HEAD',
  });
  await response.body?.cancel().catch(() => {});
  const expectedCommit = huggingFaceCommit(url);
  const actualCommit = response.headers.get('x-repo-commit')?.trim();
  if (expectedCommit && actualCommit && actualCommit !== expectedCommit) {
    throw new SourceIdentityError(
      `${url.hostname} returned commit ${actualCommit} instead of ${expectedCommit} for ${file.name}.`,
    );
  }
  if (redirectStatuses.has(response.status)) {
    const location = response.headers.get('location');
    const nextUrl = location ? URL.parse(location, url) : null;
    if (!nextUrl || !huggingFaceDestination(url, nextUrl)) {
      throw new SourceIdentityError(`${url.hostname} redirected outside the reviewed origin.`);
    }
    const linkedBytes = parsePositiveInt(response.headers.get('x-linked-size'));
    const linkedSha256 = parseLinkedSha256(response.headers.get('x-linked-etag'));
    if (linkedBytes === undefined || linkedSha256 === undefined) {
      throw new SourceIdentityError(
        `${url.hostname} omitted X-Linked-Size or X-Linked-ETag SHA-256 for ${file.name}.`,
      );
    }
    if (linkedBytes !== file.bytes || linkedSha256 !== expectedSha256) {
      throw new SourceIdentityError(`Reviewed Hugging Face file changed for ${file.name}.`);
    }
    return file;
  }
  if (response.status === 200) {
    if (!hasIdentityEncoding(response.headers)) {
      throw new SourceIdentityError(
        `${url.hostname} returned non-identity Content-Encoding for ${file.name}.`,
      );
    }
    const linkedBytes = parsePositiveInt(
      response.headers.get('x-linked-size') ?? response.headers.get('content-length'),
    );
    const linkedSha256 = parseLinkedSha256(
      response.headers.get('x-linked-etag') ?? response.headers.get('etag'),
    );
    if (linkedBytes === undefined || linkedSha256 === undefined) {
      throw new SourceIdentityError(
        `${url.hostname} omitted size or SHA-256 digest for ${file.name}.`,
      );
    }
    if (linkedBytes !== file.bytes || linkedSha256 !== expectedSha256) {
      throw new SourceIdentityError(`Reviewed Hugging Face file changed for ${file.name}.`);
    }
    return file;
  }
  throw statusError(response, url.hostname, file.name);
}

async function readIdentity(
  file: MirrorFile,
  signal: AbortSignal,
  options?: PublisherRequestOptions,
): Promise<MirrorFile> {
  const url = publisherFileUrl(file);
  if (isHuggingFaceResolveUrl(url)) {
    return verifyHuggingFaceResolve(file, url, signal, options);
  }
  const pinnedWayback = isPinnedWaybackUrl(url);
  if (exportHosts.has(url.origin)) {
    // A signed GET cannot be replayed as HEAD, and generated exports may have no timestamp.
    const idle = new AbortController();
    const { response } = await open(
      url,
      file.name,
      AbortSignal.any([signal, idle.signal]),
      options,
    );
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
  const { response } = await open(url, file.name, signal, options, 'HEAD');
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
    return withMeasuredDigests(file, measured, date);
  }

  // HEAD returned 200 without Content-Length and allowMissingLength is enabled.
  if (contentMd5 !== undefined && contentMd5 === file.md5 && file.bytes > 0) {
    return date === file.date ? file : { ...file, date };
  }
  if (pinnedWayback && file.bytes > 0 && file.md5 !== undefined && hexMd5Pattern.test(file.md5)) {
    // Pinned Wayback capture: exact bytes and MD5 are enforced while streaming the GET body.
    return date === file.date ? file : { ...file, date };
  }

  const measured = await measureDownload(await openPublisherFile(file, signal, options));
  if (!measured.bytes) {
    throw new SourceIdentityError(`${url.hostname} stated no size for ${file.name}.`);
  }
  return withMeasuredDigests(file, measured, date);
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
