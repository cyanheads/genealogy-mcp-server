/**
 * @fileoverview Reviewed Internet Archive items: metadata trust, storage redirects, and resumable downloads.
 * @module services/mirror/internet-archive
 */
import { z } from 'zod';
import {
  bodyChunks,
  hasIdentityEncoding,
  request,
  retryPause,
  SourceIdentityError,
  statusError,
  TransientSourceError,
} from './download.js';
import type { MirrorFile } from './mirror-sources.js';

const publicDomainMarkUrl = /^https?:\/\/creativecommons\.org\/publicdomain\/mark\/1\.0\/?$/;

interface ReviewedPublicDomainItem {
  /** Recorded legal basis for allowing an omitted or `null` `licenseurl` on this specific item. */
  readonly basis: string;
  /** Reviewed Internet Archive `metadata.publicdate` (YYYY-MM-DD), separate from dataset `as_of` in `file.date`. */
  readonly publicDate: string;
}

/**
 * Explicit per-item exemptions for reviewed Internet Archive public-domain items whose IA metadata
 * omits `licenseurl` or sets it to `null`. All other items strictly require CC Public Domain Mark 1.0.
 */
const reviewedPublicDomainItems: ReadonlyMap<string, ReviewedPublicDomainItem> = new Map([
  [
    'DeathMasterFile',
    {
      publicDate: '2014-02-13',
      basis: 'U.S. federal government work (17 U.S.C. § 105); May 2013 SSA Death Master File',
    },
  ],
]);

const archiveMetadata = z.object({
  metadata: z.object({
    identifier: z.string(),
    publicdate: z.string(),
    licenseurl: z.string().nullable().optional(),
  }),
  files: z.array(
    z.object({
      name: z.string(),
      size: z.string().nullable().optional(),
      md5: z.string().nullable().optional(),
    }),
  ),
  d1: z.string().optional(),
  d2: z.string().optional(),
  dir: z.string().optional(),
});

const storageHost = /^(?:ia|dn)\d{6}\.(?:(?:us|ca|eu)\.)?archive\.org$/;
const contentRangePattern = /^bytes (\d+)-(\d+)\/(\d+)$/i;
const nonNegativeIntPattern = /^\d+$/;
const maxCachedRoutes = 512;

/** Verified `d1`/`d2` storage URLs keyed by `${item}\0${name}` so routes survive `MirrorFile` clones. */
const routesByFile = new Map<string, URL[]>();

const routeKey = (file: Pick<MirrorFile, 'item' | 'name'>): string => `${file.item}\0${file.name}`;

function setCachedRoutes(key: string, routes: URL[]): void {
  if (!routesByFile.delete(key) && routesByFile.size >= maxCachedRoutes) {
    const oldest = routesByFile.keys().next().value;
    if (oldest !== undefined) routesByFile.delete(oldest);
  }
  routesByFile.set(key, routes);
}

function parseNonNegativeInt(header: string): number | undefined {
  const trimmed = header.trim();
  if (!nonNegativeIntPattern.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : undefined;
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

interface ArchiveFetchOptions {
  direct?: URL | undefined;
  fileName?: string | undefined;
  headers?: Readonly<Record<string, string>> | undefined;
}

/** Follow redirects only to the same item and file on the Archive's own storage hosts, returning the resolved host. */
async function archiveFetch(
  path: string,
  signal: AbortSignal,
  options?: ArchiveFetchOptions,
): Promise<{ host: string; response: Response }> {
  const canonical = new URL(path, 'https://archive.org');
  let url = options?.direct ?? canonical;
  const requestedPath = decodeURIComponent(canonical.pathname);
  const target = options?.fileName ? ` for ${options.fileName}` : '';
  for (let redirect = 0; redirect <= 5; redirect++) {
    const response = await request(url, signal, {
      fileName: options?.fileName,
      headers: options?.headers,
      host: url.hostname,
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      return { host: url.hostname, response };
    }
    await response.body?.cancel().catch(() => {});
    const location = response.headers.get('location');
    if (!location) {
      throw new SourceIdentityError(`${url.hostname} redirect has no destination${target}.`);
    }
    const previousHost = url.hostname;
    url = new URL(location, url);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      (url.hostname !== 'archive.org' && !storageHost.test(url.hostname))
    ) {
      throw new SourceIdentityError(
        `${previousHost} redirected outside the reviewed download hosts${target}.`,
      );
    }
    const destination = decodeURIComponent(url.pathname);
    if (
      url.hostname === 'archive.org'
        ? destination !== requestedPath
        : destination.replace(/^\/\d+\/items\//, '/download/') !== requestedPath ||
          !destination.match(/^\/\d+\/items\//)
    ) {
      throw new SourceIdentityError(
        `${previousHost} redirected to an unexpected item or file${target}.`,
      );
    }
  }
  throw new SourceIdentityError(`${url.hostname} exceeded the redirect limit${target}.`);
}

function hasAcceptableLicense(
  licenseUrl: string | null | undefined,
  exemption: ReviewedPublicDomainItem | undefined,
): boolean {
  if (typeof licenseUrl === 'string') return publicDomainMarkUrl.test(licenseUrl);
  return exemption !== undefined;
}

async function readItem(
  item: string,
  expected: readonly MirrorFile[],
  signal: AbortSignal,
  acceptUpdatedBytes: boolean,
): Promise<MirrorFile[]> {
  const { host: resolvedHost, response } = await archiveFetch(
    `/metadata/${encodeURIComponent(item)}`,
    signal,
    { fileName: item },
  );
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    throw statusError(response, resolvedHost, item);
  }
  const parsed = archiveMetadata.safeParse(await response.json());
  if (!parsed.success)
    throw new SourceIdentityError(`Unexpected Internet Archive metadata for ${item}.`);
  const { metadata, files: actual, d1, d2, dir } = parsed.data;
  const exemption = reviewedPublicDomainItems.get(item);
  if (metadata.identifier !== item || !hasAcceptableLicense(metadata.licenseurl, exemption)) {
    throw new SourceIdentityError(
      `Internet Archive item identity or publication terms changed for ${item}.`,
    );
  }
  const actualPublicDate = metadata.publicdate.slice(0, 10);
  const hasValidDir =
    dir !== undefined && /^\/\d+\/items\//.test(dir) && dir.replace(/^\/\d+\/items\//, '') === item;
  const storageServers = hasValidDir
    ? [...new Set([d1, d2])].filter(
        (server): server is string => server !== undefined && storageHost.test(server),
      )
    : [];
  return expected.map((file) => {
    const matches = actual.filter((candidate) => candidate.name === file.name);
    const candidate = matches[0];
    const bytes = typeof candidate?.size === 'string' ? Number(candidate.size) : Number.NaN;
    const md5 = candidate?.md5;
    const expectedPublicDate = exemption ? exemption.publicDate : file.date;
    if (
      actualPublicDate !== expectedPublicDate ||
      matches.length !== 1 ||
      !Number.isSafeInteger(bytes) ||
      bytes <= 0 ||
      !md5 ||
      !/^[a-f0-9]{32}$/.test(md5) ||
      (!acceptUpdatedBytes && (bytes !== file.bytes || md5 !== file.md5))
    ) {
      throw new SourceIdentityError(`Internet Archive file metadata changed for ${file.name}.`);
    }
    const verified = { ...file, bytes, md5 };
    const key = routeKey(verified);
    if (storageServers.length > 0 && dir) {
      setCachedRoutes(
        key,
        storageServers.map(
          (server) => new URL(`https://${server}${dir}/${encodeURIComponent(file.name)}`),
        ),
      );
    } else {
      routesByFile.delete(key);
    }
    return verified;
  });
}

/** Resolve one item's selected files against its reviewed identity and publication terms. */
export async function verifyArchiveItem(
  item: string,
  files: readonly MirrorFile[],
  callerSignal: AbortSignal,
  acceptUpdatedBytes: boolean,
): Promise<MirrorFile[]> {
  const deadline = AbortSignal.any([callerSignal, AbortSignal.timeout(240_000)]);
  for (let attempt = 0; ; attempt++) {
    try {
      const signal = AbortSignal.any([deadline, AbortSignal.timeout(60_000)]);
      return await readItem(item, files, signal, acceptUpdatedBytes);
    } catch (err) {
      await retryPause(err, attempt, deadline);
    }
  }
}

interface OpenSegment {
  expectedSegmentBytes: number;
  host: string;
  idle: AbortController;
  response: Response;
}

async function openSegment(
  file: MirrorFile,
  path: string,
  routes: readonly URL[] | undefined,
  routeIndex: number,
  offset: number,
  signal: AbortSignal,
): Promise<OpenSegment> {
  const direct = routes?.length ? routes[routeIndex % routes.length] : undefined;
  const idle = new AbortController();
  const requestSignal = AbortSignal.any([signal, idle.signal]);
  const { host: resolvedHost, response } = await archiveFetch(path, requestSignal, {
    direct,
    fileName: file.name,
    headers: offset > 0 ? { Range: `bytes=${offset}-` } : undefined,
  });
  const fail = async (err: Error): Promise<never> => {
    idle.abort();
    await response.body?.cancel().catch(() => {});
    throw err;
  };

  if (offset === 0) {
    if (response.status !== 200) {
      return fail(statusError(response, resolvedHost, file.name));
    }
  } else if (response.status === 200) {
    return fail(
      new TransientSourceError(
        `${resolvedHost} ignored Range request (HTTP 200) for ${file.name}.`,
      ),
    );
  } else if (response.status === 416) {
    return fail(
      new SourceIdentityError(
        `${resolvedHost} rejected Range request (HTTP 416) for ${file.name}.`,
      ),
    );
  } else if (response.status !== 206) {
    return fail(statusError(response, resolvedHost, file.name));
  }

  if (!hasIdentityEncoding(response.headers)) {
    return fail(
      new SourceIdentityError(
        `${resolvedHost} returned non-identity Content-Encoding for ${file.name}.`,
      ),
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
        new SourceIdentityError(`${resolvedHost} returned invalid Content-Range for ${file.name}.`),
      );
    }
    expectedSegmentBytes = range.end - offset + 1;
  }

  const rawLength = response.headers.get('content-length');
  if (rawLength !== null && parseNonNegativeInt(rawLength) !== expectedSegmentBytes) {
    return fail(
      new SourceIdentityError(
        offset === 0
          ? `${resolvedHost} stated Content-Length mismatch for ${file.name}.`
          : `${resolvedHost} returned mismatched Content-Length for ${file.name}.`,
      ),
    );
  }
  if (!response.body) {
    throw new TransientSourceError(
      `Missing download stream for ${file.name} from ${resolvedHost}.`,
    );
  }
  return { expectedSegmentBytes, host: resolvedHost, idle, response };
}

/**
 * Open a reviewed archive file's byte stream, alternating across verified `d1`/`d2` storage hosts
 * and resuming mid-stream drops via `Range: bytes=<offset>-` without restarting callers' parsers.
 * Opens the initial segment before returning so fatal redirect/identity errors reject immediately.
 */
export async function openArchiveFile(
  file: MirrorFile,
  signal: AbortSignal,
  attempt = 0,
): Promise<AsyncIterable<Uint8Array>> {
  const path = `/download/${encodeURIComponent(file.item)}/${encodeURIComponent(file.name)}`;
  const routes = routesByFile.get(routeKey(file));
  let routeIndex = Number.isFinite(attempt) ? Math.max(0, Math.trunc(attempt)) : 0;
  let noProgressFailures = 0;

  const pauseBeforeRetry = async (err: unknown, madeProgress: boolean): Promise<void> => {
    routeIndex++;
    await retryPause(err, madeProgress ? 0 : noProgressFailures++, signal);
  };

  const openNextSegment = async (offset: number): Promise<OpenSegment> => {
    for (;;) {
      signal.throwIfAborted();
      try {
        return await openSegment(file, path, routes, routeIndex, offset, signal);
      } catch (err) {
        await pauseBeforeRetry(err, false);
      }
    }
  };

  const initialSegment = await openNextSegment(0);

  return (async function* () {
    let segment: OpenSegment | undefined = initialSegment;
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

        if (segmentBytes === current.expectedSegmentBytes && segmentBytes > 0) {
          // Valid partial 206 slice finished cleanly: request the next byte range immediately.
          routeIndex++;
          continue;
        }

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
