/**
 * @fileoverview Pinned downloads, metadata validation, CSV projection and resumable batches.
 * @module services/mirror/archive-ingest
 */
import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { SyncGenerator, SyncPage } from '@cyanheads/mcp-ts-core/mirror';
import { parse } from 'csv-parse';
import { z } from 'zod';
import { layoutSignatures, type MirrorFile } from './mirror-sources.js';
import { allowedColumns, nameTokens, projectRow } from './project-row.js';

/** Fatal change to the identity or layout of reviewed source data. */
export class ArchiveIdentityError extends Error {}

class TransientArchiveError extends Error {
  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }

  readonly retryAfterMs: number | undefined;
}

const archiveMetadata = z.object({
  metadata: z.object({ identifier: z.string(), publicdate: z.string(), licenseurl: z.string() }),
  files: z.array(
    z.object({ name: z.string(), size: z.string().optional(), md5: z.string().optional() }),
  ),
  d1: z.string().optional(),
  d2: z.string().optional(),
  dir: z.string().optional(),
});

const storageHost = /^(?:ia|dn)\d{6}\.(?:(?:us|ca|eu)\.)?archive\.org$/;
const routesByFile = new WeakMap<MirrorFile, URL[]>();

function retryDelay(value: string | null): number | undefined {
  if (value === null) return undefined;
  const waitMs = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(waitMs) ? Math.max(0, Math.min(60_000, waitMs)) : undefined;
}

async function archiveFetch(path: string, signal: AbortSignal, direct?: URL): Promise<Response> {
  const canonical = new URL(path, 'https://archive.org');
  let url = direct ?? canonical;
  const requestedPath = decodeURIComponent(canonical.pathname);
  for (let redirect = 0; redirect <= 5; redirect++) {
    let response: Response;
    const headersTimeout = new AbortController();
    const timeout = setTimeout(() => headersTimeout.abort(), 25_000);
    try {
      response = await fetch(url, {
        signal: AbortSignal.any([signal, headersTimeout.signal]),
        headers: {
          'User-Agent': 'genealogy-mcp-server (https://github.com/cyanheads/genealogy-mcp-server)',
        },
        redirect: 'manual',
      });
    } catch {
      signal.throwIfAborted();
      throw new TransientArchiveError('Internet Archive connection failed.');
    } finally {
      clearTimeout(timeout);
    }
    if (response.status === 200) return response;
    await response.body?.cancel();
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location)
        throw new ArchiveIdentityError('Internet Archive redirect has no destination.');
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
        throw new ArchiveIdentityError(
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
        throw new ArchiveIdentityError(
          'Internet Archive redirected to an unexpected item or file.',
        );
      }
      continue;
    }
    const message = `Internet Archive returned HTTP ${response.status}.`;
    if ([408, 429, 500, 502, 503, 504].includes(response.status)) {
      throw new TransientArchiveError(message, retryDelay(response.headers.get('retry-after')));
    }
    throw new Error(message);
  }
  throw new ArchiveIdentityError('Internet Archive exceeded the redirect limit.');
}

function isTransient(err: unknown): boolean {
  return (
    err instanceof TransientArchiveError ||
    (err instanceof Error &&
      (err.name === 'TimeoutError' || (err.name === 'TypeError' && err.message === 'terminated')))
  );
}

async function retryPause(err: unknown, attempt: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (attempt >= 2 || !isTransient(err)) throw err;
  const delayMs = err instanceof TransientArchiveError ? err.retryAfterMs : undefined;
  await delay(delayMs ?? 1000 * 2 ** attempt, undefined, { signal });
}

/** Resolve selected file identities against the reviewed Archive item and publication terms. */
export async function verifyArchiveMetadata(
  files: readonly MirrorFile[],
  callerSignal: AbortSignal,
  acceptUpdatedBytes = false,
): Promise<MirrorFile[]> {
  const byItem = Map.groupBy(files, (file) => file.item);
  const resolved = new Map<MirrorFile, MirrorFile>();
  for (const [item, expected] of byItem) {
    const deadline = AbortSignal.any([callerSignal, AbortSignal.timeout(240_000)]);
    for (let attempt = 0; ; attempt++) {
      try {
        const signal = AbortSignal.any([deadline, AbortSignal.timeout(60_000)]);
        const response = await archiveFetch(`/metadata/${encodeURIComponent(item)}`, signal);
        const parsed = archiveMetadata.safeParse(await response.json());
        if (!parsed.success)
          throw new ArchiveIdentityError(`Unexpected Internet Archive metadata for ${item}.`);
        const { metadata, files: actual, d1, d2, dir } = parsed.data;
        if (
          metadata.identifier !== item ||
          !/^https?:\/\/creativecommons\.org\/publicdomain\/mark\/1\.0\/?$/.test(
            metadata.licenseurl,
          )
        ) {
          throw new ArchiveIdentityError(
            `Internet Archive item identity or publication terms changed for ${item}.`,
          );
        }
        for (const file of expected) {
          const matches = actual.filter((candidate) => candidate.name === file.name);
          const candidate = matches[0];
          const bytes = Number(candidate?.size);
          const md5 = candidate?.md5;
          if (
            metadata.publicdate.slice(0, 10) !== file.date ||
            matches.length !== 1 ||
            !Number.isSafeInteger(bytes) ||
            bytes <= 0 ||
            !md5 ||
            !/^[a-f0-9]{32}$/.test(md5) ||
            (!acceptUpdatedBytes && (bytes !== file.bytes || md5 !== file.md5))
          ) {
            throw new ArchiveIdentityError(
              `Internet Archive file metadata changed for ${file.name}.`,
            );
          }
          const verified = { ...file, bytes, md5 };
          if (dir && /^\/\d+\/items\//.test(dir) && dir.replace(/^\/\d+\/items\//, '') === item) {
            const routes = [...new Set([d1, d2])].flatMap((host) =>
              host && storageHost.test(host)
                ? [new URL(`https://${host}${dir}/${encodeURIComponent(file.name)}`)]
                : [],
            );
            routesByFile.set(verified, routes);
          }
          resolved.set(file, verified);
        }
        break;
      } catch (err) {
        await retryPause(err, attempt, deadline);
      }
    }
  }
  return files.map((file) => {
    const verified = resolved.get(file);
    if (!verified)
      throw new ArchiveIdentityError('Selected Archive file has no verified metadata.');
    return verified;
  });
}

const cursorSchema = z.object({
  file: z.number().int().min(0),
  ordinal: z.number().int().min(0),
  accepted: z.number().int().min(0),
});

const fileStatsSchema = z.object({
  input: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
});
type FileStats = z.infer<typeof fileStatsSchema>;

/** Counts are durable only when the complete file's source digest has passed. */
export function verifiedFileStats(checkpoint?: string): FileStats[] {
  if (checkpoint === undefined) return [];
  return z.array(fileStatsSchema).parse(JSON.parse(checkpoint.slice(3)));
}

async function* filePages(
  file: MirrorFile,
  fileIndex: number,
  kind: string,
  resume: z.infer<typeof cursorSchema>,
  earlier: FileStats[],
  signal: AbortSignal,
  attempt: number,
  cutoff?: number,
): AsyncGenerator<SyncPage> {
  const idle = new AbortController();
  const response = await archiveFetch(
    `/download/${encodeURIComponent(file.item)}/${encodeURIComponent(file.name)}`,
    AbortSignal.any([signal, idle.signal]),
    routesByFile.get(file)?.[attempt],
  );
  if (!response.body) throw new TransientArchiveError(`Missing download stream for ${file.name}.`);
  const hash = createHash('md5');
  let bytes = 0;
  let prefix: Buffer | undefined = Buffer.alloc(0);
  const monitor = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > file.bytes) {
        callback(new ArchiveIdentityError(`Download exceeds reviewed size for ${file.name}.`));
        return;
      }
      hash.update(chunk);
      // Strip a split BOM before CSV quote recognition while hashing the original bytes.
      if (prefix !== undefined) {
        const first = prefix.length ? Buffer.concat([prefix, chunk]) : chunk;
        if (first.length < 3) {
          prefix = first;
          callback();
          return;
        }
        prefix = undefined;
        callback(
          null,
          first[0] === 0xef && first[1] === 0xbb && first[2] === 0xbf ? first.subarray(3) : first,
        );
        return;
      }
      callback(null, chunk);
    },
  });
  // Latin-1 strings preserve the original bytes until selected fields are decoded.
  const parser = parse({
    encoding: 'latin1',
    max_record_size: 1024 * 1024,
    // The Vermont export is unquoted and contains literal quotes inside fields.
    quote: file.layout === 'vt' ? false : undefined,
    skip_empty_lines: true,
    relax_column_count: file.layout === 'vt',
  });
  const stream = Readable.from(
    (async function* () {
      const reader = response.body?.getReader();
      if (!reader) throw new TransientArchiveError('Download response body is unavailable.');
      let done = false;
      try {
        for (;;) {
          let read: Awaited<ReturnType<typeof reader.read>>;
          const timeout = setTimeout(() => idle.abort(), 45_000);
          try {
            read = await reader.read();
          } catch {
            signal.throwIfAborted();
            throw new TransientArchiveError(`Download interrupted for ${file.name}.`);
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
    })(),
  );
  // The pipeline's rejection is consumed immediately and inspected after iteration.
  const transfer = pipeline(stream, monitor, parser, { signal }).then(
    () => ({}),
    (error: unknown) => ({ error }),
  );
  let columns: Array<{ name: string; position: number }> | undefined;
  let width = 0;
  let ordinal = 0;
  let accepted = resume.accepted;
  let batch: SyncPage['records'] = [];
  const allowed = allowedColumns(file.layout);
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const windows1252 = new TextDecoder('windows-1252');
  function decode(field: string): string {
    if (!/[^\p{ASCII}]/u.test(field)) return field;
    const bytes = Buffer.from(field, 'latin1');
    // The Minnesota 2020 YTD release uses Windows-1252 throughout.
    if (file.layout === 'mn_modern') return windows1252.decode(bytes);
    try {
      return utf8.decode(bytes);
    } catch {
      if (file.layout.startsWith('hi_')) return windows1252.decode(bytes);
      throw new ArchiveIdentityError(`Invalid text encoding in ${file.name}.`);
    }
  }
  try {
    for await (const row of parser as AsyncIterable<string[]>) {
      signal.throwIfAborted();
      if (!columns) {
        const signature = createHash('sha256').update(JSON.stringify(row)).digest('hex');
        if (signature !== layoutSignatures[file.layout])
          throw new ArchiveIdentityError(`CSV header changed for ${file.name}.`);
        columns = row.flatMap((name, position) => (allowed.has(name) ? [{ name, position }] : []));
        width = row.length;
        continue;
      }
      if (
        row.length !== width &&
        !(file.layout === 'vt' && row.length === width + 1 && row[width] === '')
      ) {
        throw new ArchiveIdentityError(`Unexpected CSV column count for ${file.name}.`);
      }
      if (file.layout === 'vt' && row.some((field) => field.trimStart().startsWith('"'))) {
        throw new ArchiveIdentityError(`Unexpected quoted Vermont CSV field in ${file.name}.`);
      }
      ordinal++;
      if (ordinal <= resume.ordinal) continue;
      const values: Record<string, string> = Object.create(null);
      for (const { name, position } of columns) values[name] = decode(row[position] ?? '');
      const projected = projectRow(file.layout, kind, values, cutoff);
      if (projected) {
        accepted++;
        batch.push({
          id: `${fileIndex}:${String(ordinal).padStart(12, '0')}`,
          file_index: fileIndex,
          ordinal,
          first_name: projected.first,
          last_name: projected.last,
          place: nameTokens(projected.record.event_place ?? '').join(' '),
          year: projected.record.event_date?.year ?? null,
          body: JSON.stringify(projected.record),
          candidate: projected.candidate ?? null,
        });
      }
      if (batch.length >= 1000 || ordinal % 10_000 === 0) {
        yield { records: batch, cursor: JSON.stringify({ file: fileIndex, ordinal, accepted }) };
        batch = [];
      }
    }
    const outcome = await transfer;
    if ('error' in outcome) throw outcome.error;
    if (
      !columns ||
      bytes !== file.bytes ||
      hash.digest('hex') !== file.md5 ||
      ordinal < resume.ordinal
    ) {
      throw new ArchiveIdentityError(
        `Download size, digest or resume position did not match for ${file.name}.`,
      );
    }
    yield {
      records: batch,
      cursor: JSON.stringify({ file: fileIndex + 1, ordinal: 0, accepted: 0 }),
      checkpoint: `${String(fileIndex + 1).padStart(2, '0')}/${JSON.stringify([...earlier, { input: ordinal, accepted }])}`,
    };
  } catch (err) {
    signal.throwIfAborted();
    if (err instanceof ArchiveIdentityError || err instanceof TransientArchiveError) throw err;
    // CSV errors can contain a source field or record. Preserve neither message nor cause.
    throw new ArchiveIdentityError(`Could not decode reviewed CSV rows for ${file.name}.`);
  } finally {
    parser.destroy();
    stream.destroy();
    await transfer;
  }
}

/** Stream a source's reviewed files and resume by validated file and row ordinal. */
export function archiveSync(
  files: readonly MirrorFile[],
  kind: string,
  cutoff?: number,
): SyncGenerator {
  return async function* ({ cursor, checkpoint, signal }) {
    let resume =
      cursor === undefined
        ? { file: 0, ordinal: 0, accepted: 0 }
        : cursorSchema.parse(JSON.parse(cursor));
    let earlier = verifiedFileStats(checkpoint);
    if (
      resume.file !== earlier.length ||
      resume.file > files.length ||
      resume.accepted > resume.ordinal ||
      (resume.file === files.length && resume.ordinal !== 0)
    ) {
      throw new ArchiveIdentityError('Mirror resume position exceeds the reviewed source files.');
    }
    for (const [index, file] of files.entries()) {
      if (index < resume.file) continue;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_800_000)]);
      for (let attempt = 0; ; attempt++) {
        try {
          const attemptSignal = AbortSignal.any([deadline, AbortSignal.timeout(3_600_000)]);
          for await (const page of filePages(
            file,
            index,
            kind,
            resume,
            earlier,
            attemptSignal,
            attempt,
            cutoff,
          )) {
            yield page;
            if (page.cursor) resume = cursorSchema.parse(JSON.parse(page.cursor));
            if (page.checkpoint) earlier = verifiedFileStats(page.checkpoint);
          }
          break;
        } catch (err) {
          await retryPause(err, attempt, deadline);
        }
      }
    }
  };
}
