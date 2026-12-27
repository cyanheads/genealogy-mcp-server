/**
 * @fileoverview Read zip archive members in memory or via O(1)-memory single-member streaming, plus fixed-width line framing.
 * @module services/mirror/zip-member
 */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { crc32, createInflateRaw, type InflateRaw } from 'node:zlib';
import { SourceIdentityError } from './download.js';

const endOfDirectory = Buffer.from('PK\x05\x06', 'latin1');
const directoryEntry = 0x02014b50;
const localHeader = 0x04034b50;
const dataDescriptorSignature = 0x08074b50;
const zip64EocdSignature = 0x06064b50;
const zip64EocdLocatorSignature = 0x07064b50;
const eocdSignature = 0x06054b50;
const uint32Max = 0xffffffff;
const maxSingleMemberTrailerBytes = 256 * 1024;

/** The compressed bytes and method of a member, found through the archive's central directory. */
function findMember(archive: Buffer, name: string): { data: Buffer; method: number } | undefined {
  const end = archive.lastIndexOf(endOfDirectory);
  if (end < 0) return;
  let at = archive.readUInt32LE(end + 16);
  for (let left = archive.readUInt16LE(end + 10); left > 0; left--) {
    if (archive.readUInt32LE(at) !== directoryEntry) return;
    const nameLength = archive.readUInt16LE(at + 28);
    if (archive.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const header = archive.readUInt32LE(at + 42);
      if (archive.readUInt32LE(header) !== localHeader) return;
      // The local header has its own extra field, so its lengths can differ from the directory's.
      const start =
        header + 30 + archive.readUInt16LE(header + 26) + archive.readUInt16LE(header + 28);
      return {
        method: archive.readUInt16LE(at + 10),
        data: archive.subarray(start, start + archive.readUInt32LE(at + 20)),
      };
    }
    at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return;
}

/** Inflate a member as a stream. Throws when the archive doesn't hold it in a supported form. */
export function zipMember(archive: Buffer, name: string): AsyncIterable<Uint8Array> {
  let member: ReturnType<typeof findMember>;
  try {
    member = findMember(archive, name);
  } catch (err) {
    // An offset outside the archive means its directory is damaged.
    if (!(err instanceof RangeError)) throw err;
  }
  if (member?.method === 0) return Readable.from([member.data]);
  if (member?.method !== 8)
    throw new SourceIdentityError(`Zip archive has no readable member ${name}.`);
  return Readable.from([member.data]).pipe(createInflateRaw());
}

/** Verification constraints for `streamSingleZipMember`. */
export interface StreamSingleZipMemberOptions {
  /** Optional archive label for error messages (defaults to `name`). */
  archiveName?: string | undefined;
  /** Exact expected compressed archive length in bytes. */
  bytes?: number | undefined;
  /** Optional expected uncompressed IEEE CRC-32 (unsigned 32-bit integer). */
  crc32?: number | undefined;
  /** Exact expected archive MD5 digest (32-char lowercase hex). */
  md5?: string | undefined;
  /** Exact expected member name inside the single-member archive. */
  name: string;
  /** Optional cancellation signal. */
  signal?: AbortSignal | undefined;
}

function readSafeUInt64LE(buf: Buffer, offset: number, label: string): number {
  if (offset + 8 > buf.length) {
    throw new SourceIdentityError(`Truncated ZIP64 field in ${label}.`);
  }
  const value = buf.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new SourceIdentityError(`ZIP64 field exceeds safe integer range in ${label}.`);
  }
  return Number(value);
}

interface Zip64Values {
  compressedSize?: number;
  localHeaderOffset?: number;
  uncompressedSize?: number;
}

function parseZip64Extra(
  extra: Buffer,
  needUncompressed: boolean,
  needCompressed: boolean,
  needLocalHeaderOffset: boolean,
  label: string,
): Zip64Values {
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const id = extra.readUInt16LE(pos);
    const size = extra.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + size > extra.length) {
      throw new SourceIdentityError(`Malformed ZIP extra field in ${label}.`);
    }
    if (id === 0x0001) {
      const result: Zip64Values = {};
      let cur = pos;
      const end = pos + size;
      if (needUncompressed) {
        if (cur + 8 > end) throw new SourceIdentityError(`Truncated ZIP64 extra in ${label}.`);
        result.uncompressedSize = readSafeUInt64LE(extra, cur, label);
        cur += 8;
      }
      if (needCompressed) {
        if (cur + 8 > end) throw new SourceIdentityError(`Truncated ZIP64 extra in ${label}.`);
        result.compressedSize = readSafeUInt64LE(extra, cur, label);
        cur += 8;
      }
      if (needLocalHeaderOffset) {
        if (cur + 8 > end) throw new SourceIdentityError(`Truncated ZIP64 extra in ${label}.`);
        result.localHeaderOffset = readSafeUInt64LE(extra, cur, label);
      }
      return result;
    }
    pos += size;
  }
  throw new SourceIdentityError(`Missing ZIP64 extra field in ${label}.`);
}

interface DataDescriptorResult {
  cdOffsetInTrailer: number;
  compSize: number;
  crc: number;
  uncompSize: number;
}

function parseDataDescriptor(trailer: Buffer, label: string): DataDescriptorResult {
  if (trailer.length < 16) {
    throw new SourceIdentityError(`Truncated ZIP data descriptor in ${label}.`);
  }
  const hasSig = trailer.readUInt32LE(0) === dataDescriptorSignature;
  const start = hasSig ? 4 : 0;

  const tryVariant = (isZip64: boolean): DataDescriptorResult | undefined => {
    const cdAt = start + (isZip64 ? 20 : 12);
    if (cdAt + 4 > trailer.length) return undefined;
    const nextSig = trailer.readUInt32LE(cdAt);
    if (nextSig === localHeader) {
      throw new SourceIdentityError(`Zip archive contains more than one member in ${label}.`);
    }
    if (nextSig !== directoryEntry) return undefined;
    const crc = trailer.readUInt32LE(start);
    const compSize = isZip64
      ? readSafeUInt64LE(trailer, start + 4, label)
      : trailer.readUInt32LE(start + 4);
    const uncompSize = isZip64
      ? readSafeUInt64LE(trailer, start + 12, label)
      : trailer.readUInt32LE(start + 8);
    return { cdOffsetInTrailer: cdAt, crc, compSize, uncompSize };
  };

  const parsed = tryVariant(false) ?? tryVariant(true);
  if (!parsed) {
    throw new SourceIdentityError(`Invalid ZIP data descriptor in ${label}.`);
  }
  return parsed;
}

interface TrailerVerificationInput {
  actualCompBytes: number;
  computedCrc: number;
  expectedCrc32: number | undefined;
  expectedName: string;
  hasDataDescriptor: boolean;
  label: string;
  lfhCompSize: number;
  lfhCrc: number;
  lfhSize: number;
  lfhUncompSize: number;
  method: number;
  trailer: Buffer;
  uncompressedBytes: number;
}

function verifySingleMemberTrailer(input: TrailerVerificationInput): void {
  const {
    trailer,
    expectedName,
    label,
    method,
    hasDataDescriptor,
    lfhSize,
    lfhCrc,
    lfhCompSize,
    lfhUncompSize,
    actualCompBytes,
    uncompressedBytes,
    computedCrc,
    expectedCrc32,
  } = input;

  let cdAt = 0;
  if (hasDataDescriptor) {
    const dd = parseDataDescriptor(trailer, label);
    if (
      dd.crc !== computedCrc ||
      dd.compSize !== actualCompBytes ||
      dd.uncompSize !== uncompressedBytes
    ) {
      throw new SourceIdentityError(`ZIP data descriptor mismatch for ${label}.`);
    }
    cdAt = dd.cdOffsetInTrailer;
  } else if (
    lfhCrc !== computedCrc ||
    lfhCompSize !== actualCompBytes ||
    lfhUncompSize !== uncompressedBytes
  ) {
    throw new SourceIdentityError(`ZIP local header checksum or size mismatch for ${label}.`);
  }

  if (expectedCrc32 !== undefined && computedCrc !== expectedCrc32 >>> 0) {
    throw new SourceIdentityError(`ZIP CRC-32 did not match expected checksum for ${label}.`);
  }

  if (cdAt + 4 > trailer.length) {
    throw new SourceIdentityError(`Truncated ZIP central directory in ${label}.`);
  }
  const cdSig = trailer.readUInt32LE(cdAt);
  if (cdSig === localHeader) {
    throw new SourceIdentityError(`Zip archive contains more than one member in ${label}.`);
  }
  if (cdSig !== directoryEntry || cdAt + 46 > trailer.length) {
    throw new SourceIdentityError(`Invalid ZIP central directory header in ${label}.`);
  }

  const cdMethod = trailer.readUInt16LE(cdAt + 10);
  const cdCrc = trailer.readUInt32LE(cdAt + 16);
  let cdCompSize = trailer.readUInt32LE(cdAt + 20);
  let cdUncompSize = trailer.readUInt32LE(cdAt + 24);
  const cdNameLen = trailer.readUInt16LE(cdAt + 28);
  const cdExtraLen = trailer.readUInt16LE(cdAt + 30);
  const cdCommentLen = trailer.readUInt16LE(cdAt + 32);
  let cdLocalHeaderOffset = trailer.readUInt32LE(cdAt + 42);

  const cdEnd = cdAt + 46 + cdNameLen + cdExtraLen + cdCommentLen;
  if (cdEnd > trailer.length) {
    throw new SourceIdentityError(`Truncated ZIP central directory entry in ${label}.`);
  }

  const cdName = trailer.toString('utf8', cdAt + 46, cdAt + 46 + cdNameLen);
  if (cdName !== expectedName) {
    throw new SourceIdentityError(`Zip central directory member name mismatch for ${label}.`);
  }

  if (cdUncompSize === uint32Max || cdCompSize === uint32Max || cdLocalHeaderOffset === uint32Max) {
    const extraStart = cdAt + 46 + cdNameLen;
    const z64 = parseZip64Extra(
      trailer.subarray(extraStart, extraStart + cdExtraLen),
      cdUncompSize === uint32Max,
      cdCompSize === uint32Max,
      cdLocalHeaderOffset === uint32Max,
      label,
    );
    if (z64.uncompressedSize !== undefined) cdUncompSize = z64.uncompressedSize;
    if (z64.compressedSize !== undefined) cdCompSize = z64.compressedSize;
    if (z64.localHeaderOffset !== undefined) cdLocalHeaderOffset = z64.localHeaderOffset;
  }

  if (
    cdMethod !== method ||
    cdLocalHeaderOffset !== 0 ||
    cdCrc !== computedCrc ||
    cdCompSize !== actualCompBytes ||
    cdUncompSize !== uncompressedBytes
  ) {
    throw new SourceIdentityError(`ZIP central directory integrity check failed for ${label}.`);
  }

  let pos = cdEnd;
  if (pos + 4 <= trailer.length && trailer.readUInt32LE(pos) === directoryEntry) {
    throw new SourceIdentityError(`Zip archive contains more than one member in ${label}.`);
  }

  let hasZip64Eocd = false;
  if (pos + 4 <= trailer.length && trailer.readUInt32LE(pos) === zip64EocdSignature) {
    if (pos + 56 > trailer.length) {
      throw new SourceIdentityError(`Truncated ZIP64 end of central directory in ${label}.`);
    }
    const z64RecordSize = readSafeUInt64LE(trailer, pos + 4, label);
    const z64DiskEntries = readSafeUInt64LE(trailer, pos + 24, label);
    const z64TotalEntries = readSafeUInt64LE(trailer, pos + 32, label);
    const z64CdSize = readSafeUInt64LE(trailer, pos + 40, label);
    const z64CdOffset = readSafeUInt64LE(trailer, pos + 48, label);
    if (
      z64DiskEntries !== 1 ||
      z64TotalEntries !== 1 ||
      z64CdSize !== cdEnd - cdAt ||
      z64CdOffset !== lfhSize + actualCompBytes + cdAt
    ) {
      throw new SourceIdentityError(`ZIP64 central directory metadata mismatch for ${label}.`);
    }
    pos += 12 + z64RecordSize;
    if (pos + 20 > trailer.length || trailer.readUInt32LE(pos) !== zip64EocdLocatorSignature) {
      throw new SourceIdentityError(`Invalid ZIP64 end of central directory locator in ${label}.`);
    }
    pos += 20;
    hasZip64Eocd = true;
  }

  if (pos + 22 > trailer.length || trailer.readUInt32LE(pos) !== eocdSignature) {
    throw new SourceIdentityError(`Missing ZIP end of central directory in ${label}.`);
  }
  const diskEntries = trailer.readUInt16LE(pos + 8);
  const totalEntries = trailer.readUInt16LE(pos + 10);
  const eocdCdSize = trailer.readUInt32LE(pos + 12);
  const eocdCdOffset = trailer.readUInt32LE(pos + 16);
  const commentLen = trailer.readUInt16LE(pos + 20);
  if (pos + 22 + commentLen !== trailer.length) {
    throw new SourceIdentityError(`Unexpected trailing bytes after ZIP directory in ${label}.`);
  }
  const expectedCdSize = cdEnd - cdAt;
  const expectedCdOffset = lfhSize + actualCompBytes + cdAt;
  if (
    (diskEntries !== 1 && !(hasZip64Eocd && diskEntries === 0xffff)) ||
    (totalEntries !== 1 && !(hasZip64Eocd && totalEntries === 0xffff)) ||
    (eocdCdSize !== expectedCdSize && !(hasZip64Eocd && eocdCdSize === uint32Max)) ||
    (eocdCdOffset !== expectedCdOffset && !(hasZip64Eocd && eocdCdOffset === uint32Max))
  ) {
    throw new SourceIdentityError(`ZIP directory entry count or offset mismatch for ${label}.`);
  }
}

/**
 * Stream a single-member ZIP archive in O(1) memory without buffering the compressed archive or
 * writing raw data to disk. Verifies member name, single-member constraint, uncompressed IEEE CRC-32,
 * compressed/uncompressed sizes (32-bit and ZIP64), and optional archive size and MD5 digest.
 */
export async function* streamSingleZipMember(
  chunks: AsyncIterable<Uint8Array>,
  expected: StreamSingleZipMemberOptions,
): AsyncGenerator<Buffer> {
  const label = expected.archiveName ?? expected.name;
  const signal = expected.signal;
  const expectedMd5 = expected.md5?.toLowerCase();

  const archiveHash = createHash('md5');
  let archiveBytes = 0;

  let state: 'header' | 'data' | 'trailer' = 'header';
  const headerChunks: Buffer[] = [];
  let headerBytes = 0;
  let neededHeaderBytes = 30;
  let parsedFixedHeader = false;

  let method = 0;
  let hasDataDescriptor = false;
  let lfhSize = 0;
  let lfhCrc = 0;
  let lfhCompSize = 0;
  let lfhUncompSize = 0;
  let remainingComp = 0;

  let actualCompBytes = 0;
  let uncompressedBytes = 0;
  let computedCrc = 0;

  const trailerChunks: Buffer[] = [];
  let trailerBytes = 0;

  let inflate: InflateRaw | undefined;
  let inflateEnded = false;
  let inflateError: Error | undefined;
  let totalFedToInflate = 0;
  const pendingOut: Buffer[] = [];

  const writeToInflate = (slice: Buffer): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (inflateError) {
        reject(new SourceIdentityError(`Corrupt deflated ZIP stream for ${label}.`));
        return;
      }
      if (!inflate) {
        resolve();
        return;
      }
      let settled = false;
      const finish = (err?: Error | null) => {
        if (settled) return;
        settled = true;
        inflate?.removeListener('error', onErr);
        if (err || inflateError) {
          reject(new SourceIdentityError(`Corrupt deflated ZIP stream for ${label}.`));
        } else {
          resolve();
        }
      };
      const onErr = (err: Error) => finish(err);
      inflate.once('error', onErr);
      inflate.write(slice, finish);
    });

  const endInflate = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (inflateError) {
        reject(new SourceIdentityError(`Corrupt deflated ZIP stream for ${label}.`));
        return;
      }
      if (!inflate || inflateEnded || inflate.readableEnded) {
        resolve();
        return;
      }
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        inflate?.removeListener('end', onEnd);
        inflate?.removeListener('error', onErr);
        if (err || inflateError) {
          reject(new SourceIdentityError(`Truncated or corrupt deflated ZIP stream for ${label}.`));
        } else {
          resolve();
        }
      };
      const onEnd = () => finish();
      const onErr = (err: Error) => finish(err);
      inflate.once('end', onEnd);
      inflate.once('error', onErr);
      inflate.end();
    });

  const appendTrailer = (slice: Buffer) => {
    if (slice.length === 0) return;
    trailerBytes += slice.length;
    if (trailerBytes > maxSingleMemberTrailerBytes) {
      throw new SourceIdentityError(`Zip archive trailer exceeds single-member limit in ${label}.`);
    }
    trailerChunks.push(slice);
    if (!hasDataDescriptor && trailerBytes >= 4 && trailerChunks.length === 1) {
      const firstSig = slice.readUInt32LE(0);
      if (firstSig === localHeader) {
        throw new SourceIdentityError(`Zip archive contains more than one member in ${label}.`);
      }
    }
  };

  try {
    for await (const rawChunk of chunks) {
      signal?.throwIfAborted();
      if (rawChunk.byteLength === 0) continue;
      const chunk = Buffer.isBuffer(rawChunk)
        ? rawChunk
        : Buffer.from(rawChunk.buffer, rawChunk.byteOffset, rawChunk.byteLength);

      archiveBytes += chunk.length;
      if (expected.bytes !== undefined && archiveBytes > expected.bytes) {
        throw new SourceIdentityError(`Download exceeds reviewed size for ${label}.`);
      }
      archiveHash.update(chunk);

      let slice: Buffer = chunk;

      if (state === 'header') {
        headerChunks.push(slice);
        headerBytes += slice.length;
        if (!parsedFixedHeader && headerBytes >= 30) {
          const prefix = Buffer.concat(headerChunks, headerBytes);
          headerChunks.length = 0;
          headerChunks.push(prefix);
          if (prefix.readUInt32LE(0) !== localHeader) {
            throw new SourceIdentityError(`Zip archive has invalid local header in ${label}.`);
          }
          const nameLen = prefix.readUInt16LE(26);
          const extraLen = prefix.readUInt16LE(28);
          neededHeaderBytes = 30 + nameLen + extraLen;
          parsedFixedHeader = true;
        }
        if (!parsedFixedHeader || headerBytes < neededHeaderBytes) {
          continue;
        }
        const firstHeader = headerChunks[0];
        const combined =
          headerChunks.length === 1 && firstHeader
            ? firstHeader
            : Buffer.concat(headerChunks, headerBytes);
        headerChunks.length = 0;
        const header = combined.subarray(0, neededHeaderBytes);
        slice = combined.subarray(neededHeaderBytes);

        const flags = header.readUInt16LE(6);
        if ((flags & 0x0001) !== 0) {
          throw new SourceIdentityError(`Encrypted ZIP archives are not supported for ${label}.`);
        }
        method = header.readUInt16LE(8);
        if (method !== 0 && method !== 8) {
          throw new SourceIdentityError(`Unsupported ZIP compression method in ${label}.`);
        }
        hasDataDescriptor = (flags & 0x0008) !== 0;
        lfhCrc = header.readUInt32LE(14);
        lfhCompSize = header.readUInt32LE(18);
        lfhUncompSize = header.readUInt32LE(22);
        const nameLen = header.readUInt16LE(26);
        const extraLen = header.readUInt16LE(28);
        lfhSize = neededHeaderBytes;

        const memberName = header.toString('utf8', 30, 30 + nameLen);
        if (memberName !== expected.name) {
          throw new SourceIdentityError(
            `Zip archive member name mismatch: expected ${expected.name} in ${label}.`,
          );
        }

        if (!hasDataDescriptor && (lfhCompSize === uint32Max || lfhUncompSize === uint32Max)) {
          const z64 = parseZip64Extra(
            header.subarray(30 + nameLen, 30 + nameLen + extraLen),
            lfhUncompSize === uint32Max,
            lfhCompSize === uint32Max,
            false,
            label,
          );
          if (z64.uncompressedSize !== undefined) lfhUncompSize = z64.uncompressedSize;
          if (z64.compressedSize !== undefined) lfhCompSize = z64.compressedSize;
        }

        if (hasDataDescriptor && method === 0 && lfhCompSize === 0) {
          throw new SourceIdentityError(
            `Stored ZIP member with data descriptor and unknown length is unsupported in ${label}.`,
          );
        }

        if (method === 8) {
          inflate = createInflateRaw();
          inflate.on('data', (out: Buffer) => {
            computedCrc = crc32(out, computedCrc);
            uncompressedBytes += out.length;
            pendingOut.push(out);
          });
          inflate.on('end', () => {
            inflateEnded = true;
          });
          inflate.on('error', (err: Error) => {
            inflateError = err;
          });
        }

        remainingComp = lfhCompSize;
        state = 'data';

        if (!hasDataDescriptor && remainingComp === 0) {
          if (method === 8) {
            await endInflate();
            for (const out of pendingOut.splice(0)) {
              signal?.throwIfAborted();
              yield out;
            }
          }
          state = 'trailer';
        }
      }

      if (state === 'data' && slice.length > 0) {
        if (!hasDataDescriptor) {
          const take = Math.min(remainingComp, slice.length);
          const compSlice = slice.subarray(0, take);
          const tailSlice = slice.subarray(take);
          actualCompBytes += compSlice.length;
          remainingComp -= compSlice.length;

          if (method === 0) {
            computedCrc = crc32(compSlice, computedCrc);
            uncompressedBytes += compSlice.length;
            yield compSlice;
          } else {
            await writeToInflate(compSlice);
            for (const out of pendingOut.splice(0)) {
              signal?.throwIfAborted();
              yield out;
            }
          }

          if (remainingComp === 0) {
            if (method === 8) {
              await endInflate();
              for (const out of pendingOut.splice(0)) {
                signal?.throwIfAborted();
                yield out;
              }
            }
            state = 'trailer';
            slice = tailSlice;
          } else {
            slice = Buffer.alloc(0);
          }
        } else {
          // Streaming bit-3 data descriptor: deflate is self-terminating and bytesWritten marks the exact split.
          const beforeFed = totalFedToInflate;
          totalFedToInflate += slice.length;
          await writeToInflate(slice);
          for (const out of pendingOut.splice(0)) {
            signal?.throwIfAborted();
            yield out;
          }
          if (inflateEnded || inflate?.readableEnded) {
            const bytesWritten = inflate?.bytesWritten ?? 0;
            const consumed = bytesWritten - beforeFed;
            if (consumed < 0 || consumed > slice.length) {
              throw new SourceIdentityError(`Invalid deflated stream boundary in ${label}.`);
            }
            actualCompBytes = bytesWritten;
            state = 'trailer';
            slice = slice.subarray(consumed);
          } else {
            slice = Buffer.alloc(0);
          }
        }
      }

      if (state === 'trailer' && slice.length > 0) {
        appendTrailer(slice);
      }
    }

    signal?.throwIfAborted();
    if (state === 'header') {
      throw new SourceIdentityError(`Truncated ZIP local header in ${label}.`);
    }
    if (state === 'data') {
      if (!hasDataDescriptor) {
        throw new SourceIdentityError(`Truncated ZIP member data in ${label}.`);
      }
      await endInflate();
      for (const out of pendingOut.splice(0)) {
        signal?.throwIfAborted();
        yield out;
      }
      actualCompBytes = inflate?.bytesWritten ?? 0;
    }

    if (expected.bytes !== undefined && archiveBytes !== expected.bytes) {
      throw new SourceIdentityError(`Download size did not match reviewed size for ${label}.`);
    }
    if (expectedMd5 !== undefined && archiveHash.digest('hex') !== expectedMd5) {
      throw new SourceIdentityError(`Download digest did not match reviewed MD5 for ${label}.`);
    }

    const firstTrailer = trailerChunks[0];
    const trailer =
      trailerChunks.length === 1 && firstTrailer
        ? firstTrailer
        : Buffer.concat(trailerChunks, trailerBytes);
    verifySingleMemberTrailer({
      trailer,
      expectedName: expected.name,
      label,
      method,
      hasDataDescriptor,
      lfhSize,
      lfhCrc,
      lfhCompSize,
      lfhUncompSize,
      actualCompBytes,
      uncompressedBytes,
      computedCrc,
      expectedCrc32: expected.crc32,
    });
  } finally {
    inflate?.destroy();
  }
}

/** Optional framing metadata for `readFixedLines`. */
export interface ReadFixedLinesOptions {
  /** Optional source label for error messages (never leaks line bytes). */
  name?: string | undefined;
  /** Optional cancellation signal. */
  signal?: AbortSignal | undefined;
}

/**
 * Stream fixed-width lines of exact length `lineBytes` terminated by LF (`\n`, `0x0a`). Throws
 * `SourceIdentityError` if any line has the wrong length, contains an embedded newline, lacks LF,
 * or leaves trailing partial bytes at EOF. Runs in O(N) time and O(1) memory across arbitrary chunk
 * boundaries.
 */
export async function* readFixedLines(
  chunks: AsyncIterable<Uint8Array>,
  lineBytes: number,
  options?: ReadFixedLinesOptions,
): AsyncGenerator<Buffer> {
  const label = options?.name ?? 'fixed-width stream';
  const signal = options?.signal;
  if (!Number.isSafeInteger(lineBytes) || lineBytes <= 0) {
    throw new SourceIdentityError(`Invalid fixed line width for ${label}.`);
  }

  const recordLen = lineBytes + 1;
  const carry = Buffer.allocUnsafe(recordLen);
  let carryLen = 0;

  for await (const rawChunk of chunks) {
    signal?.throwIfAborted();
    if (rawChunk.byteLength === 0) continue;
    const chunk = Buffer.isBuffer(rawChunk)
      ? rawChunk
      : Buffer.from(rawChunk.buffer, rawChunk.byteOffset, rawChunk.byteLength);

    let offset = 0;

    if (carryLen > 0) {
      const take = Math.min(recordLen - carryLen, chunk.length);
      chunk.copy(carry, carryLen, 0, take);
      carryLen += take;
      offset += take;
      if (carryLen === recordLen) {
        if (carry[lineBytes] !== 0x0a || carry.indexOf(0x0a, 0) !== lineBytes) {
          throw new SourceIdentityError(`Unexpected fixed-width line length in ${label}.`);
        }
        carryLen = 0;
        yield Buffer.from(carry.subarray(0, lineBytes));
      }
    }

    while (offset + recordLen <= chunk.length) {
      signal?.throwIfAborted();
      if (chunk[offset + lineBytes] !== 0x0a) {
        throw new SourceIdentityError(`Unexpected fixed-width line terminator in ${label}.`);
      }
      const line = chunk.subarray(offset, offset + lineBytes);
      if (line.indexOf(0x0a) !== -1) {
        throw new SourceIdentityError(`Unexpected fixed-width line length in ${label}.`);
      }
      offset += recordLen;
      yield line;
    }

    if (offset < chunk.length) {
      carryLen = chunk.length - offset;
      chunk.copy(carry, 0, offset, chunk.length);
    }
  }

  signal?.throwIfAborted();
  if (carryLen !== 0) {
    throw new SourceIdentityError(`Trailing partial fixed-width line in ${label}.`);
  }
}
