/**
 * @fileoverview Reviewed Internet Archive items: metadata trust, storage redirects and downloads.
 * @module services/mirror/internet-archive
 */
import { z } from 'zod';
import {
  bodyChunks,
  request,
  retryPause,
  SourceIdentityError,
  statusError,
  TransientSourceError,
} from './download.js';
import type { MirrorFile } from './mirror-sources.js';

const host = 'Internet Archive';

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
const routesByFile = new WeakMap<MirrorFile, URL[]>();

/** Follow redirects only to the same item and file on the Archive's own storage hosts. */
async function archiveFetch(path: string, signal: AbortSignal, direct?: URL): Promise<Response> {
  const canonical = new URL(path, 'https://archive.org');
  let url = direct ?? canonical;
  const requestedPath = decodeURIComponent(canonical.pathname);
  for (let redirect = 0; redirect <= 5; redirect++) {
    const response = await request(url, signal, { host });
    if (response.status === 200) return response;
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status)) throw statusError(response, host);
    const location = response.headers.get('location');
    if (!location) throw new SourceIdentityError('Internet Archive redirect has no destination.');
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
        'Internet Archive redirected outside the reviewed download hosts.',
      );
    }
    const destination = decodeURIComponent(url.pathname);
    if (
      url.hostname === 'archive.org'
        ? destination !== requestedPath
        : destination.replace(/^\/\d+\/items\//, '/download/') !== requestedPath ||
          !destination.match(/^\/\d+\/items\//)
    ) {
      throw new SourceIdentityError('Internet Archive redirected to an unexpected item or file.');
    }
  }
  throw new SourceIdentityError('Internet Archive exceeded the redirect limit.');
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
  const response = await archiveFetch(`/metadata/${encodeURIComponent(item)}`, signal);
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
    if (dir && /^\/\d+\/items\//.test(dir) && dir.replace(/^\/\d+\/items\//, '') === item) {
      const routes = [...new Set([d1, d2])].flatMap((server) =>
        server && storageHost.test(server)
          ? [new URL(`https://${server}${dir}/${encodeURIComponent(file.name)}`)]
          : [],
      );
      routesByFile.set(verified, routes);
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

/** Open a file's bytes, preferring a different storage host on each attempt. */
export async function openArchiveFile(
  file: MirrorFile,
  signal: AbortSignal,
  attempt: number,
): Promise<AsyncIterable<Uint8Array>> {
  const idle = new AbortController();
  const response = await archiveFetch(
    `/download/${encodeURIComponent(file.item)}/${encodeURIComponent(file.name)}`,
    AbortSignal.any([signal, idle.signal]),
    routesByFile.get(file)?.[attempt],
  );
  if (!response.body) throw new TransientSourceError(`Missing download stream for ${file.name}.`);
  return bodyChunks(response, file.name, signal, idle);
}
