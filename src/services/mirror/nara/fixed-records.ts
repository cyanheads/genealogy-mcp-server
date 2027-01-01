/**
 * @fileoverview Fixed-width NARA ASCII records on tape and inside single-member ZIPs.
 * @module services/mirror/nara/fixed-records
 */
import { SourceIdentityError } from '../download.js';
import type { MirrorFile } from '../mirror-sources.js';
import { readFixedLines, streamSingleZipMember } from '../zip-member.js';

/** Verify the archive as it streams, including the CR in each CRLF terminator. */
export async function* fixedRecords(
  file: MirrorFile,
  chunks: AsyncIterable<Uint8Array>,
  width: number,
  signal: AbortSignal,
) {
  const name = file.members?.[0];
  if (!name || file.members?.length !== 1)
    throw new SourceIdentityError(`Expected a single member in ${file.name}.`);
  const bytes = streamSingleZipMember(chunks, {
    name,
    archiveName: file.name,
    bytes: file.bytes,
    md5: file.md5,
    signal,
  });
  yield* rawCards(bytes, width, name, signal);
}

/** Raw NARA text files and decompressed card streams use the same byte framing. */
export async function* rawCards(
  bytes: AsyncIterable<Uint8Array>,
  width: number,
  name: string,
  signal: AbortSignal,
) {
  for await (const line of readFixedLines(bytes, width + 1, { name, signal })) {
    if (line[width] !== 13) throw new SourceIdentityError(`Expected CRLF records in ${name}.`);
    yield line.toString('latin1', 0, width);
  }
}
