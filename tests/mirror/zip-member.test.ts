/** @fileoverview Zip archive reading: in-memory zipMember, streaming single-member ZIP, and fixed-width lines. */
import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import {
  readFixedLines,
  streamSingleZipMember,
  zipMember,
} from '../../src/services/mirror/zip-member.js';
import { zip } from './archive-fixture.js';

function formatSyntheticDmfLine(opts: {
  birth?: string;
  death?: string;
  first?: string;
  last: string;
  proof?: ' ' | 'V' | 'P';
  ssn: string;
  suffix?: string;
}): string {
  const line =
    ' ' +
    opts.ssn.padEnd(9, '0').slice(0, 9) +
    opts.last.padEnd(20, ' ').slice(0, 20) +
    (opts.suffix ?? '').padEnd(4, ' ').slice(0, 4) +
    (opts.first ?? 'FIXTURE').padEnd(15, ' ').slice(0, 15) +
    ' '.repeat(15) +
    (opts.proof ?? ' ') +
    (opts.death ?? '01151980').padEnd(8, '0').slice(0, 8) +
    (opts.birth ?? '02031905').padEnd(8, '0').slice(0, 8) +
    ' '.repeat(19);
  if (line.length !== 100) throw new Error(`Synthetic DMF line length ${line.length} !== 100`);
  return `${line}\n`;
}

/** Self-contained 28-line synthetic 100-byte fixed-width DMF payload covering proof, suffix, and blank-date shapes. */
const syntheticSsdiSample = Buffer.from(
  Array.from({ length: 28 }, (_, idx) =>
    formatSyntheticDmfLine({
      ssn: `001${String(idx + 1).padStart(6, '0')}`,
      last:
        idx === 0
          ? 'FIXTUREZERO'
          : idx === 27
            ? 'FIXTURELAST'
            : `FIXTURE${String(idx).padStart(2, '0')}`,
      first: `PERSON${String(idx).padStart(2, '0')}`,
      ...(idx === 0 && { death: '12001975', birth: '04161902' }),
      ...(idx === 6 && { proof: 'V' as const }),
      ...(idx === 11 && { proof: 'P' as const }),
      ...(idx === 15 && { suffix: 'SR' }),
      ...(idx === 22 && { birth: '00000000' }),
    }),
  ).join(''),
  'ascii',
);

const md5 = (buf: Uint8Array) => createHash('md5').update(buf).digest('hex');

async function* chunked(bytes: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < bytes.length; i += size) {
    yield bytes.subarray(i, i + size);
  }
}

async function collect(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const chunk of stream) parts.push(chunk);
  return Buffer.concat(parts);
}

interface BuildSingleZipOptions {
  cdNameOverride?: string;
  comment?: string;
  crcOverride?: number;
  dataDescriptor?: boolean;
  dataDescriptorSignature?: boolean;
  flagsOverride?: number;
  localExtra?: Buffer;
  method?: 0 | 8;
  zip64?: boolean;
}

/** Build a compliant single-member ZIP archive with full CRC-32, optional bit-3 DD, and optional ZIP64. */
function buildSingleZip(name: string, body: Buffer, options: BuildSingleZipOptions = {}): Buffer {
  const method = options.method ?? 8;
  const useDd = options.dataDescriptor ?? false;
  const useDdSig = options.dataDescriptorSignature ?? true;
  const useZip64 = options.zip64 ?? false;

  const compressed = method === 8 ? deflateRawSync(body) : body;
  const checksum = options.crcOverride ?? crc32(body);
  const label = Buffer.from(name, 'utf8');
  const cdLabel = Buffer.from(options.cdNameOverride ?? name, 'utf8');
  const flags = options.flagsOverride ?? (useDd ? 0x0008 : 0x0000);

  let localExtra = options.localExtra ?? Buffer.alloc(0);
  if (useZip64 && !useDd) {
    const z64 = Buffer.alloc(20);
    z64.writeUInt16LE(0x0001, 0);
    z64.writeUInt16LE(16, 2);
    z64.writeBigUInt64LE(BigInt(body.length), 4);
    z64.writeBigUInt64LE(BigInt(compressed.length), 12);
    localExtra = Buffer.concat([localExtra, z64]);
  }

  const lfh = Buffer.alloc(30);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(useZip64 ? 45 : 20, 4);
  lfh.writeUInt16LE(flags, 6);
  lfh.writeUInt16LE(method, 8);
  lfh.writeUInt32LE(useDd ? 0 : checksum >>> 0, 14);
  lfh.writeUInt32LE(useDd ? 0 : useZip64 ? 0xffffffff : compressed.length, 18);
  lfh.writeUInt32LE(useDd ? 0 : useZip64 ? 0xffffffff : body.length, 22);
  lfh.writeUInt16LE(label.length, 26);
  lfh.writeUInt16LE(localExtra.length, 28);

  let dd = Buffer.alloc(0);
  if (useDd) {
    const sigBuf = useDdSig ? Buffer.from([0x50, 0x4b, 0x07, 0x08]) : Buffer.alloc(0);
    if (useZip64) {
      const fields = Buffer.alloc(20);
      fields.writeUInt32LE(checksum >>> 0, 0);
      fields.writeBigUInt64LE(BigInt(compressed.length), 4);
      fields.writeBigUInt64LE(BigInt(body.length), 12);
      dd = Buffer.concat([sigBuf, fields]);
    } else {
      const fields = Buffer.alloc(12);
      fields.writeUInt32LE(checksum >>> 0, 0);
      fields.writeUInt32LE(compressed.length, 4);
      fields.writeUInt32LE(body.length, 8);
      dd = Buffer.concat([sigBuf, fields]);
    }
  }

  let cdExtra = Buffer.alloc(0);
  if (useZip64) {
    const z64 = Buffer.alloc(28);
    z64.writeUInt16LE(0x0001, 0);
    z64.writeUInt16LE(24, 2);
    z64.writeBigUInt64LE(BigInt(body.length), 4);
    z64.writeBigUInt64LE(BigInt(compressed.length), 12);
    z64.writeBigUInt64LE(0n, 20);
    cdExtra = z64;
  }

  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(useZip64 ? 45 : 20, 4);
  cd.writeUInt16LE(useZip64 ? 45 : 20, 6);
  cd.writeUInt16LE(flags, 8);
  cd.writeUInt16LE(method, 10);
  cd.writeUInt32LE(checksum >>> 0, 16);
  cd.writeUInt32LE(useZip64 ? 0xffffffff : compressed.length, 20);
  cd.writeUInt32LE(useZip64 ? 0xffffffff : body.length, 24);
  cd.writeUInt16LE(cdLabel.length, 28);
  cd.writeUInt16LE(cdExtra.length, 30);
  cd.writeUInt32LE(useZip64 ? 0xffffffff : 0, 42);

  const cdEntry = Buffer.concat([cd, cdLabel, cdExtra]);
  const cdOffset = lfh.length + label.length + localExtra.length + compressed.length + dd.length;

  let z64Trailer = Buffer.alloc(0);
  if (useZip64) {
    const z64Eocd = Buffer.alloc(56);
    z64Eocd.writeUInt32LE(0x06064b50, 0);
    z64Eocd.writeBigUInt64LE(44n, 4);
    z64Eocd.writeUInt16LE(45, 12);
    z64Eocd.writeUInt16LE(45, 14);
    z64Eocd.writeBigUInt64LE(1n, 24);
    z64Eocd.writeBigUInt64LE(1n, 32);
    z64Eocd.writeBigUInt64LE(BigInt(cdEntry.length), 40);
    z64Eocd.writeBigUInt64LE(BigInt(cdOffset), 48);

    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(cdOffset + cdEntry.length), 8);
    locator.writeUInt32LE(1, 16);
    z64Trailer = Buffer.concat([z64Eocd, locator]);
  }

  const commentBuf = Buffer.from(options.comment ?? '', 'utf8');
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(useZip64 ? 0xffff : 1, 8);
  eocd.writeUInt16LE(useZip64 ? 0xffff : 1, 10);
  eocd.writeUInt32LE(useZip64 ? 0xffffffff : cdEntry.length, 12);
  eocd.writeUInt32LE(useZip64 ? 0xffffffff : cdOffset, 16);
  eocd.writeUInt16LE(commentBuf.length, 20);

  return Buffer.concat([
    lfh,
    label,
    localExtra,
    compressed,
    dd,
    cdEntry,
    z64Trailer,
    eocd,
    commentBuf,
  ]);
}

describe('zipMember (existing in-memory API characterization)', () => {
  it('reads deflated and stored members without altering bytes', async () => {
    const payload = Buffer.from('alpha,beta\n1,2\n');
    const deflated = zip({ 'a.csv': payload, 'b.csv': Buffer.from('other') });
    expect((await collect(zipMember(deflated, 'a.csv'))).equals(payload)).toBe(true);

    const stored = buildSingleZip('a.csv', payload, { method: 0 });
    expect((await collect(zipMember(stored, 'a.csv'))).equals(payload)).toBe(true);
  });

  it('rejects missing members and corrupt archives with SourceIdentityError', () => {
    const archive = zip({ 'a.csv': deflateRawSync(Buffer.from('ok')) });
    expect(() => zipMember(archive, 'missing.csv')).toThrow(SourceIdentityError);
    expect(() => zipMember(Buffer.from('not a zip'), 'a.csv')).toThrow(SourceIdentityError);
  });
});

describe('streamSingleZipMember', () => {
  it('streams deflated synthetic SSDI sample across whole, 13-byte, and 1-byte chunks with CRC-32 and MD5 verification', async () => {
    const archive = buildSingleZip('ssdm1', syntheticSsdiSample, {
      method: 8,
      localExtra: Buffer.from('extra'),
    });
    const expected = {
      name: 'ssdm1',
      bytes: archive.length,
      md5: md5(archive),
      crc32: crc32(syntheticSsdiSample),
    };

    for (const chunkSize of [archive.length, 13, 1]) {
      const out = await collect(streamSingleZipMember(chunked(archive, chunkSize), expected));
      expect(out.equals(syntheticSsdiSample)).toBe(true);
    }
  });

  it('streams stored (method 0) archives including empty 0-byte payloads across 1-byte chunks', async () => {
    for (const payload of [Buffer.from('stored-member-bytes\n'), Buffer.alloc(0)]) {
      const archive = buildSingleZip('empty.txt', payload, { method: 0 });
      const out = await collect(
        streamSingleZipMember(chunked(archive, 1), {
          name: 'empty.txt',
          bytes: archive.length,
          md5: md5(archive),
        }),
      );
      expect(out.equals(payload)).toBe(true);
    }
  });

  it('streams bit-3 data-descriptor ZIPs (with and without signature) across 1-byte and exact-boundary chunks', async () => {
    const payload = Buffer.concat([syntheticSsdiSample, syntheticSsdiSample]);
    for (const withSig of [true, false]) {
      const archive = buildSingleZip('ssdm2', payload, {
        method: 8,
        dataDescriptor: true,
        dataDescriptorSignature: withSig,
      });
      const expected = { name: 'ssdm2', bytes: archive.length, md5: md5(archive) };

      // 1-byte chunks, 7-byte chunks, whole buffer
      for (const size of [1, 7, archive.length]) {
        const out = await collect(streamSingleZipMember(chunked(archive, size), expected));
        expect(out.equals(payload)).toBe(true);
      }

      // Exact split right at the end of compressed deflate data (before data descriptor)
      const compLen = deflateRawSync(payload).length;
      const splitAt = 30 + 'ssdm2'.length + compLen;
      async function* exactSplit() {
        yield archive.subarray(0, splitAt);
        yield archive.subarray(splitAt);
      }
      const out = await collect(streamSingleZipMember(exactSplit(), expected));
      expect(out.equals(payload)).toBe(true);
    }
  });

  it('streams ZIP64 archives (known size and bit-3 data descriptor)', async () => {
    for (const dataDescriptor of [false, true]) {
      const archive = buildSingleZip('ssdm3', syntheticSsdiSample, {
        method: 8,
        zip64: true,
        dataDescriptor,
      });
      const out = await collect(
        streamSingleZipMember(chunked(archive, 19), {
          name: 'ssdm3',
          bytes: archive.length,
          md5: md5(archive),
        }),
      );
      expect(out.equals(syntheticSsdiSample)).toBe(true);
    }
  });

  it('rejects bad CRC-32, bad MD5, wrong size, wrong member name, multi-member ZIP, encrypted flag, and corrupt deflate', async () => {
    const badCrc = buildSingleZip('ssdm1', syntheticSsdiSample, { crcOverride: 0x12345678 });
    await expect(
      collect(streamSingleZipMember(chunked(badCrc, 64), { name: 'ssdm1' })),
    ).rejects.toThrow(SourceIdentityError);

    const good = buildSingleZip('ssdm1', syntheticSsdiSample);
    await expect(
      collect(
        streamSingleZipMember(chunked(good, 64), {
          name: 'ssdm1',
          bytes: good.length,
          md5: '0'.repeat(32),
        }),
      ),
    ).rejects.toThrow('MD5');

    await expect(
      collect(
        streamSingleZipMember(chunked(good, 64), {
          name: 'ssdm1',
          bytes: good.length - 1,
        }),
      ),
    ).rejects.toThrow('exceeds reviewed size');

    await expect(
      collect(
        streamSingleZipMember(chunked(good, 64), {
          name: 'ssdm1',
          bytes: good.length + 1,
        }),
      ),
    ).rejects.toThrow('size did not match');

    await expect(
      collect(streamSingleZipMember(chunked(good, 64), { name: 'wrong-name' })),
    ).rejects.toThrow('member name mismatch');

    const badCdName = buildSingleZip('ssdm1', syntheticSsdiSample, { cdNameOverride: 'other' });
    await expect(
      collect(streamSingleZipMember(chunked(badCdName, 64), { name: 'ssdm1' })),
    ).rejects.toThrow('central directory member name mismatch');

    // Multi-member ZIP must be rejected!
    const multi = zip({ ssdm1: syntheticSsdiSample, extra: Buffer.from('second') });
    await expect(
      collect(streamSingleZipMember(chunked(multi, 64), { name: 'ssdm1' })),
    ).rejects.toThrow(SourceIdentityError);

    // Multi-member ZIP with valid LFH CRC on member 1 must also be rejected immediately.
    const secondMember = buildSingleZip('second', Buffer.from('two'));
    const multiValidFirst = Buffer.concat([
      good.subarray(0, good.indexOf(Buffer.from('PK\x01\x02', 'latin1'))),
      secondMember,
    ]);
    await expect(
      collect(streamSingleZipMember(chunked(multiValidFirst, 64), { name: 'ssdm1' })),
    ).rejects.toThrow('more than one member');

    const encrypted = buildSingleZip('ssdm1', syntheticSsdiSample, { flagsOverride: 0x0001 });
    await expect(
      collect(streamSingleZipMember(chunked(encrypted, 64), { name: 'ssdm1' })),
    ).rejects.toThrow('Encrypted ZIP');

    const corruptDeflate = Buffer.from(good);
    corruptDeflate[40] = (corruptDeflate[40] ?? 0) ^ 0xff;
    corruptDeflate[41] = (corruptDeflate[41] ?? 0) ^ 0xff;
    await expect(
      collect(streamSingleZipMember(chunked(corruptDeflate, 64), { name: 'ssdm1' })),
    ).rejects.toThrow(SourceIdentityError);
  });
});

describe('readFixedLines', () => {
  it('reads exact 100-byte + LF lines from streamed synthetic SSDI fixture across every tricky chunk boundary', async () => {
    const archive = buildSingleZip('ssdm1', syntheticSsdiSample);
    for (const chunkSize of [1, 7, 100, 101, 102, 500]) {
      const lines: string[] = [];
      for await (const line of readFixedLines(
        streamSingleZipMember(chunked(archive, chunkSize), {
          name: 'ssdm1',
          bytes: archive.length,
          md5: md5(archive),
        }),
        100,
        { name: 'ssdm1' },
      )) {
        expect(line.length).toBe(100);
        lines.push(line.toString('ascii'));
      }
      expect(lines).toHaveLength(28);
      expect(lines[0]?.slice(10, 30).trim()).toBe('FIXTUREZERO');
      expect(lines[0]?.slice(65, 73)).toBe('12001975');
      expect(lines[6]?.slice(64, 65)).toBe('V');
      expect(lines[11]?.slice(64, 65)).toBe('P');
      expect(lines[15]?.slice(30, 34).trim()).toBe('SR');
      expect(lines[22]?.slice(73, 81)).toBe('00000000');
      expect(lines[27]?.slice(10, 30).trim()).toBe('FIXTURELAST');
    }
  });

  it('yields zero lines for an empty stream and rejects wrong length, CRLF, embedded LF, and trailing partial bytes', async () => {
    const empty: Buffer[] = [];
    for await (const line of readFixedLines(chunked(Buffer.alloc(0), 1), 100)) empty.push(line);
    expect(empty).toEqual([]);

    // Too short (embedded LF inside 10-byte record)
    const shortLine = Buffer.from('abc\n123456\n');
    const drain = async (buf: Buffer, width = 10) => {
      const out: Buffer[] = [];
      for await (const line of readFixedLines(chunked(buf, 3), width, { name: 'fixed' })) {
        out.push(line);
      }
      return out;
    };
    await expect(drain(shortLine, 10)).rejects.toThrow(SourceIdentityError);

    // Wrong terminator (CRLF instead of LF)
    await expect(drain(Buffer.from('0123456789\r\n'), 10)).rejects.toThrow(SourceIdentityError);

    // Trailing partial line (no final LF)
    await expect(drain(Buffer.from('0123456789\n01234'), 10)).rejects.toThrow(
      'Trailing partial fixed-width line',
    );

    // Invalid line width
    await expect(drain(Buffer.from('a\n'), 0)).rejects.toThrow(SourceIdentityError);
  });
});
