/**
 * @fileoverview Verify a source's reviewed files and import their rows in resumable batches.
 * @module services/mirror/mirror-sync
 */
import { createHash } from 'node:crypto';
import type { SyncGenerator, SyncPage } from '@cyanheads/mcp-ts-core/mirror';
import { z } from 'zod';
import { csvRows } from './csv-rows.js';
import { retryPause, SourceIdentityError } from './download.js';
import { openArchiveFile, verifyArchiveItem } from './internet-archive.js';
import { isPublisherItem, type MirrorFile } from './mirror-sources.js';
import { nameTokens } from './name-tokens.js';
import { allowedColumns, projectRow } from './project-row.js';
import { openPublisherFile, verifyPublisherFile } from './publisher-files.js';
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
      // Several layouts can come from members of the same zip archive, which is checked once.
      for (const same of Map.groupBy(group, (file) => file.name).values()) {
        const [first] = same;
        if (!first) continue;
        const { bytes, date, md5 } = await verifyPublisherFile(first, signal);
        for (const file of same) resolved.set(file, { ...file, bytes, date, md5 });
      }
      continue;
    }
    const verified = await verifyArchiveItem(item, group, signal, acceptUpdatedBytes);
    for (const [index, file] of group.entries()) {
      const current = verified[index];
      if (current) resolved.set(file, current);
    }
  }
  return files.map((file) => {
    const verified = resolved.get(file);
    if (!verified) throw new SourceIdentityError('Selected source file has no verified metadata.');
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

const mismatch = (file: MirrorFile) =>
  new SourceIdentityError(
    `Download size, digest or resume position did not match for ${file.name}.`,
  );

/** Pass a download through, failing at its end unless the size and digest are the verified ones. */
async function* checkedBytes(file: MirrorFile, chunks: AsyncIterable<Uint8Array>) {
  const hash = createHash('md5');
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.length;
    if (bytes > file.bytes)
      throw new SourceIdentityError(`Download exceeds reviewed size for ${file.name}.`);
    hash.update(chunk);
    yield chunk;
  }
  if (bytes !== file.bytes || hash.digest('hex') !== file.md5) throw mismatch(file);
}

/** The CSV documents in a file: the file itself, or each reviewed member of a zip archive in turn. */
async function* documents(file: MirrorFile, chunks: AsyncIterable<Uint8Array>) {
  const checked = checkedBytes(file, chunks);
  if (!file.members) {
    yield checked;
    return;
  }
  const parts: Uint8Array[] = [];
  for await (const chunk of checked) parts.push(chunk);
  const archive = Buffer.concat(parts);
  for (const member of file.members) yield zipMember(archive, member);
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
  const chunks = isPublisherItem(file.item)
    ? await openPublisherFile(file, signal)
    : await openArchiveFile(file, signal, attempt);
  const allowed = allowedColumns(file.layout);
  let ordinal = 0;
  let accepted = resume.accepted;
  let batch: SyncPage['records'] = [];
  for await (const document of documents(file, chunks)) {
    for await (const read of csvRows(document, file, allowed, signal)) {
      ordinal++;
      if (ordinal <= resume.ordinal) continue;
      const projected = projectRow(file.layout, kind, read(), cutoff);
      if (projected) {
        accepted++;
        batch.push({
          id: `${fileIndex}:${String(ordinal).padStart(12, '0')}`,
          file_index: fileIndex,
          ordinal,
          first_name: projected.first,
          last_name: projected.last,
          place: projected.place ?? nameTokens(projected.record.event_place ?? '').join(' '),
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
  }
  if (ordinal < resume.ordinal) throw mismatch(file);
  yield {
    records: batch,
    cursor: JSON.stringify({ file: fileIndex + 1, ordinal: 0, accepted: 0 }),
    checkpoint: `${String(fileIndex + 1).padStart(2, '0')}/${JSON.stringify([...earlier, { input: ordinal, accepted }])}`,
  };
}

/** Stream a source's reviewed files and resume by validated file and row ordinal. */
export function mirrorSync(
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
      throw new SourceIdentityError('Mirror resume position exceeds the reviewed source files.');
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
