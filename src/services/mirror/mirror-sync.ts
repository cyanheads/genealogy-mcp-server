/**
 * @fileoverview Verify a source's reviewed files and import their rows in resumable batches.
 * @module services/mirror/mirror-sync
 */
import { createHash } from 'node:crypto';
import type {
  MirrorRow,
  MirrorStore,
  SyncGenerator,
  SyncPage,
} from '@cyanheads/mcp-ts-core/mirror';
import { z } from 'zod';
import { csvRows } from './csv-rows.js';
import { retryPause, SourceIdentityError } from './download.js';
import { openArchiveFile, verifyArchiveItem } from './internet-archive.js';
import type { FileRowsProducer } from './mirror-snapshot.js';
import type { MirrorFile } from './mirror-sources.js';
import { nameTokens } from './name-tokens.js';
import { allowedColumns, type ProjectedRow, projectRow } from './project-row.js';
import {
  isPinnedWaybackUrl,
  isPublisherItem,
  openPublisherFile,
  verifyPublisherFile,
} from './publisher-files.js';
import { RO_WAYBACK_MIN_GAP_MS } from './romania/manifest.js';
import { zipMember } from './zip-member.js';

/**
 * Resolve the current size, date and digest of every selected file. An Internet Archive item is a fixed
 * release, so changed bytes fail unless `acceptUpdatedBytes` is set. A publisher replaces its own files in
 * place, so those are read as they are now.
 */
export async function verifySourceFiles(
  files: readonly MirrorFile[],
  signal: AbortSignal,
  acceptUpdatedBytes = false,
): Promise<MirrorFile[]> {
  const resolved = new Map<MirrorFile, MirrorFile>();
  for (const [item, group] of Map.groupBy(files, (file) => file.item)) {
    if (isPublisherItem(item)) {
      const options = isPinnedWaybackUrl(item)
        ? { allowMissingContentLength: true, minGapMs: RO_WAYBACK_MIN_GAP_MS }
        : undefined;
      // Several layouts or sources can share one archive URL, which is checked once.
      for (const same of Map.groupBy(group, (file) => file.name).values()) {
        const [first] = same;
        if (!first) continue;
        const { bytes, date, md5, sha256 } = await verifyPublisherFile(first, signal, options);
        for (const file of same) {
          resolved.set(file, {
            ...file,
            bytes,
            date,
            ...(md5 !== undefined && { md5 }),
            ...(sha256 !== undefined && { sha256 }),
          });
        }
      }
      continue;
    }
    const uniqueByName = [...Map.groupBy(group, (file) => file.name).values()];
    const representative = uniqueByName.map((same) => same[0]).filter((f): f is MirrorFile => !!f);
    const verified = await verifyArchiveItem(item, representative, signal, acceptUpdatedBytes);
    for (const [index, same] of uniqueByName.entries()) {
      const current = verified[index];
      if (!current) continue;
      for (const file of same)
        resolved.set(file, { ...file, bytes: current.bytes, md5: current.md5 });
    }
  }
  return files.map((file) => {
    const verified = resolved.get(file);
    if (!verified) throw new SourceIdentityError('Selected source file has no verified metadata.');
    return verified;
  });
}

export interface SyncCursor {
  accepted: number;
  file: number;
  ordinal: number;
}

const cursorSchema = z.object({
  file: z.number().int().min(0),
  ordinal: z.number().int().min(0),
  accepted: z.number().int().min(0),
});

/** Parse and validate a mirror sync cursor JSON string. */
export function parseSyncCursor(raw: string): SyncCursor {
  return cursorSchema.parse(JSON.parse(raw));
}

/** Validate and return the initial sync resume cursor and verified per-file stats. */
export function initSyncResume(
  cursor: string | undefined,
  checkpoint: string | undefined,
  fileCount: number,
): { earlier: FileStats[]; resume: SyncCursor } {
  const resume: SyncCursor =
    cursor === undefined ? { file: 0, ordinal: 0, accepted: 0 } : parseSyncCursor(cursor);
  const earlier = verifiedFileStats(checkpoint);
  if (
    resume.file !== earlier.length ||
    resume.file > fileCount ||
    resume.accepted > resume.ordinal ||
    (resume.file === fileCount && resume.ordinal !== 0)
  ) {
    throw new SourceIdentityError('Mirror resume position exceeds the reviewed source files.');
  }
  return { earlier, resume };
}

const fileStatsSchema = z.object({
  input: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
});
export type FileStats = z.infer<typeof fileStatsSchema>;

/** Counts are durable only when the complete file's source digest has passed. */
export function verifiedFileStats(checkpoint?: string): FileStats[] {
  if (checkpoint === undefined) return [];
  const slash = checkpoint.indexOf('/');
  if (slash <= 0) throw new SourceIdentityError('Malformed mirror file checkpoint.');
  return z.array(fileStatsSchema).parse(JSON.parse(checkpoint.slice(slash + 1)));
}

/** Encode per-file input/accepted counts into the monotonic checkpoint format expected by `buildMirror`. */
export function formatFileCheckpoint(stats: readonly FileStats[]): string {
  return `${String(stats.length).padStart(2, '0')}/${JSON.stringify(stats)}`;
}

/** Stable primary key preserving archive file and row order across replays. */
export function formatRowId(fileIndex: number, ordinal: number): string {
  return `${fileIndex}:${String(ordinal).padStart(12, '0')}`;
}

/** Convert one projected row into the column record written to the standard `records` table. */
export function toRecordRow(
  fileIndex: number,
  ordinal: number,
  projected: ProjectedRow,
  multiParty = false,
): MirrorRow {
  const parties = projected.parties;
  const first =
    projected.first ||
    (parties?.length
      ? [...new Set(parties.flatMap((party) => party.first.split(' ')).filter(Boolean))].join(' ')
      : '');
  const last =
    projected.last ||
    (parties?.length
      ? [...new Set(parties.flatMap((party) => party.last.split(' ')).filter(Boolean))].join(' ')
      : '');
  const partyList =
    parties && parties.length > 0 ? parties : first || last ? [{ first, last }] : [];
  return {
    id: formatRowId(fileIndex, ordinal),
    file_index: fileIndex,
    ordinal,
    first_name: first,
    last_name: last,
    place: projected.place ?? nameTokens(projected.record.event_place ?? '').join(' '),
    year: projected.record.event_date?.year ?? null,
    body: JSON.stringify(projected.record),
    candidate: projected.candidate ?? null,
    ...(multiParty
      ? {
          parties:
            partyList.length > 0
              ? JSON.stringify(partyList.map(({ first: f, last: l }) => [f, l]))
              : null,
        }
      : {}),
  };
}

const mismatch = (file: MirrorFile) =>
  new SourceIdentityError(
    `Download size, digest or resume position did not match for ${file.name}.`,
  );

/** Open a reviewed source file from either a publisher origin or Internet Archive storage. */
export function openSourceFile(
  file: MirrorFile,
  signal: AbortSignal,
  attempt = 0,
): Promise<AsyncIterable<Uint8Array>> {
  return isPublisherItem(file.item)
    ? openPublisherFile(file, signal)
    : openArchiveFile(file, signal, attempt);
}

/** Pass a download through, failing at its end unless the size and digest(s) are the verified ones. */
export async function* checkedBytes(
  file: MirrorFile,
  chunks: AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  const wantMd5 = file.md5?.toLowerCase();
  const wantSha256 = file.sha256?.toLowerCase();
  if (!wantMd5 && !wantSha256) {
    throw new SourceIdentityError(`Mirror file ${file.name} declares no digest.`);
  }
  const md5Hash = wantMd5 ? createHash('md5') : undefined;
  const sha256Hash = wantSha256 ? createHash('sha256') : undefined;
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.length;
    if (bytes > file.bytes)
      throw new SourceIdentityError(`Download exceeds reviewed size for ${file.name}.`);
    md5Hash?.update(chunk);
    sha256Hash?.update(chunk);
    yield chunk;
  }
  if (
    bytes !== file.bytes ||
    (wantMd5 !== undefined && md5Hash?.digest('hex') !== wantMd5) ||
    (wantSha256 !== undefined && sha256Hash?.digest('hex') !== wantSha256)
  ) {
    throw mismatch(file);
  }
}

/**
 * Buffer a verified file into a single pre-allocated `Buffer.allocUnsafe(file.bytes)` (halving peak
 * RAM vs `Buffer.concat` on large downloads) while enforcing exact size and declared digest(s).
 */
export async function bufferCheckedFile(
  file: MirrorFile,
  chunks: AsyncIterable<Uint8Array>,
): Promise<Buffer> {
  const archive = Buffer.allocUnsafe(file.bytes);
  let offset = 0;
  for await (const chunk of checkedBytes(file, chunks)) {
    archive.set(chunk, offset);
    offset += chunk.length;
  }
  if (offset !== file.bytes) throw mismatch(file);
  return archive;
}

/** The CSV documents in a file: the file itself, or each reviewed member of a zip archive in turn. */
async function* documents(file: MirrorFile, chunks: AsyncIterable<Uint8Array>) {
  if (!file.members) {
    yield checkedBytes(file, chunks);
    return;
  }
  const archive = await bufferCheckedFile(file, chunks);
  for (const member of file.members) yield zipMember(archive, member);
}

export interface MirrorSyncOptions {
  auxiliaryFiles?: readonly MirrorFile[] | undefined;
  multiParty?: boolean | undefined;
  prepare?: ((signal: AbortSignal) => Promise<void>) | undefined;
  readFileRows?: FileRowsProducer | undefined;
  store?: MirrorStore | undefined;
}

async function* filePages(
  file: MirrorFile,
  fileIndex: number,
  kind: string,
  resume: SyncCursor,
  earlier: FileStats[],
  signal: AbortSignal,
  attempt: number,
  cutoff: number | undefined,
  options?: MirrorSyncOptions,
): AsyncGenerator<SyncPage> {
  const chunks = await openSourceFile(file, signal, attempt);
  const multiParty = options?.multiParty ?? false;
  let ordinal = 0;
  let accepted = resume.accepted;
  let batch: SyncPage['records'] = [];

  if (options?.readFileRows) {
    if (!options.store) throw new Error(`readFileRows requires store for ${file.source}.`);
    for await (const projected of options.readFileRows(file, chunks, {
      auxiliaryFiles: options.auxiliaryFiles ?? [],
      cutoff,
      fileIndex,
      kind,
      signal,
      store: options.store,
    })) {
      ordinal++;
      if (ordinal <= resume.ordinal) continue;
      if (projected) {
        accepted++;
        batch.push(toRecordRow(fileIndex, ordinal, projected, multiParty));
      }
      if (batch.length >= 1000 || ordinal % 10_000 === 0) {
        yield { records: batch, cursor: JSON.stringify({ file: fileIndex, ordinal, accepted }) };
        batch = [];
      }
    }
  } else {
    const allowed = allowedColumns(file.layout);
    for await (const document of documents(file, chunks)) {
      for await (const read of csvRows(document, file, allowed, signal)) {
        ordinal++;
        if (ordinal <= resume.ordinal) continue;
        const projected = projectRow(file.layout, kind, read(), cutoff);
        if (projected) {
          accepted++;
          batch.push(toRecordRow(fileIndex, ordinal, projected, multiParty));
        }
        if (batch.length >= 1000 || ordinal % 10_000 === 0) {
          yield { records: batch, cursor: JSON.stringify({ file: fileIndex, ordinal, accepted }) };
          batch = [];
        }
      }
    }
  }
  if (ordinal < resume.ordinal) throw mismatch(file);
  yield {
    records: batch,
    cursor: JSON.stringify({ file: fileIndex + 1, ordinal: 0, accepted: 0 }),
    checkpoint: formatFileCheckpoint([...earlier, { input: ordinal, accepted }]),
  };
}

/** Stream a source's reviewed files and resume by validated file and row ordinal. */
export function mirrorSync(
  files: readonly MirrorFile[],
  kind: string,
  cutoff?: number,
  options?: MirrorSyncOptions,
): SyncGenerator {
  return async function* ({ cursor, checkpoint, signal }) {
    let { resume, earlier } = initSyncResume(cursor, checkpoint, files.length);
    if (resume.file < files.length && options?.prepare) {
      await options.prepare(signal);
    }
    for (const [index, file] of files.entries()) {
      if (index < resume.file) continue;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_800_000)]);
      const publisher = isPublisherItem(file.item);
      for (let attempt = 0; ; attempt++) {
        try {
          const attemptSignal = publisher
            ? AbortSignal.any([deadline, AbortSignal.timeout(3_600_000)])
            : deadline;
          for await (const page of filePages(
            file,
            index,
            kind,
            resume,
            earlier,
            attemptSignal,
            attempt,
            cutoff,
            options,
          )) {
            yield page;
            if (page.cursor) resume = parseSyncCursor(page.cursor);
            if (page.checkpoint) earlier = verifiedFileStats(page.checkpoint);
          }
          break;
        } catch (err) {
          // Internet Archive files handle segment retries and Range resume inside openArchiveFile.
          if (!publisher) throw err;
          await retryPause(err, attempt, deadline);
        }
      }
    }
  };
}
