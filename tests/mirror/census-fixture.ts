/** @fileoverview Pure-TS Thrift Compact + ZSTD Parquet v1 fixture builder for 1940 US Census tests. */
import { zstdCompressSync } from 'node:zlib';
import { CENSUS_PARQUET_COLUMNS } from '../../src/services/mirror/us-census-1940/census-codec.js';

class CompactWriter {
  private readonly chunks: number[] = [];
  private readonly fieldStack: number[] = [];
  private lastFieldId = 0;

  private writeVarint(value: number | bigint): void {
    let v = typeof value === 'bigint' ? value : BigInt(value >>> 0);
    while (v >= 0x80n) {
      this.chunks.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    this.chunks.push(Number(v));
  }

  private writeZigZag(value: number | bigint): void {
    const v = typeof value === 'bigint' ? value : BigInt(value);
    const zz = (v << 1n) ^ (v >> 63n);
    this.writeVarint(zz & 0xffffffffffffffffn);
  }

  beginStruct(): void {
    this.fieldStack.push(this.lastFieldId);
    this.lastFieldId = 0;
  }

  endStruct(): void {
    this.chunks.push(0);
    this.lastFieldId = this.fieldStack.pop() ?? 0;
  }

  private fieldHeader(fieldId: number, type: number): void {
    const delta = fieldId - this.lastFieldId;
    if (delta > 0 && delta <= 15) {
      this.chunks.push((delta << 4) | type);
    } else {
      this.chunks.push(type);
      this.writeZigZag(fieldId);
    }
    this.lastFieldId = fieldId;
  }

  i32Field(fieldId: number, value: number): void {
    this.fieldHeader(fieldId, 5);
    this.writeZigZag(value);
  }

  i64Field(fieldId: number, value: number | bigint): void {
    this.fieldHeader(fieldId, 6);
    this.writeZigZag(value);
  }

  stringField(fieldId: number, value: string): void {
    const bytes = Buffer.from(value, 'utf8');
    this.fieldHeader(fieldId, 8);
    this.writeVarint(bytes.length);
    for (const b of bytes) this.chunks.push(b);
  }

  structField(fieldId: number, write: () => void): void {
    this.fieldHeader(fieldId, 12);
    this.beginStruct();
    write();
    this.endStruct();
  }

  listField(fieldId: number, elemType: number, count: number, writeElems: () => void): void {
    this.fieldHeader(fieldId, 9);
    if (count < 15) {
      this.chunks.push((count << 4) | elemType);
    } else {
      this.chunks.push(0xf0 | elemType);
      this.writeVarint(count);
    }
    writeElems();
  }

  writeRawI32(value: number): void {
    this.writeZigZag(value);
  }

  writeRawString(value: string): void {
    const bytes = Buffer.from(value, 'utf8');
    this.writeVarint(bytes.length);
    for (const b of bytes) this.chunks.push(b);
  }

  toBuffer(): Buffer {
    return Buffer.from(this.chunks);
  }
}

type FixtureColKind = 'BYTE_ARRAY' | 'INT32' | 'FLOAT';
const PARQUET_TYPE_ID: Record<FixtureColKind, number> = { INT32: 1, FLOAT: 4, BYTE_ARRAY: 6 };
const PARQUET_CODEC_ZSTD = 6;
const PARQUET_ENCODING_PLAIN = 0;
const PARQUET_ENCODING_RLE = 3;

export interface FixtureCensusRow {
  age?: string | null;
  age_conf?: number | null;
  atwork?: string | null;
  birthplace?: string | null;
  city1935?: string | null;
  county: string;
  county1935?: string | null;
  district: string;
  emergency?: string | null;
  grade?: string | null;
  hasjob?: string | null;
  household?: string | null;
  industry?: string | null;
  line: number;
  marital?: string | null;
  name?: string | null;
  name_conf?: number | null;
  occupation?: string | null;
  other?: string | null;
  page: string;
  race?: string | null;
  race_repaired?: string | null;
  relation?: string | null;
  school?: string | null;
  seeking?: string | null;
  sex?: string | null;
  state: string;
  state1935?: string | null;
}

function encodeDefLevels(presentFlags: readonly boolean[]): Buffer {
  const numGroups = Math.ceil(presentFlags.length / 8);
  const packed = Buffer.alloc(numGroups);
  for (let i = 0; i < presentFlags.length; i++) {
    if (presentFlags[i]) packed[i >> 3]! |= 1 << (i & 7);
  }
  const headerBytes: number[] = [];
  let h = (numGroups << 1) | 1;
  while (h >= 0x80) {
    headerBytes.push((h & 0x7f) | 0x80);
    h >>>= 7;
  }
  headerBytes.push(h);
  const body = Buffer.concat([Buffer.from(headerBytes), packed]);
  const out = Buffer.alloc(4 + body.length);
  out.writeUInt32LE(body.length, 0);
  body.copy(out, 4);
  return out;
}

/** Build a real ZSTD-compressed Parquet v1 file readable by `hyparquet` + `node:zlib.zstdDecompressSync`. */
export function buildZstdParquetFixture(
  rows: readonly FixtureCensusRow[],
  columns: readonly string[] = [...CENSUS_PARQUET_COLUMNS, 'race'],
): Buffer {
  const colKind = (name: string): FixtureColKind =>
    name === 'line'
      ? 'INT32'
      : name === 'name_conf' || name === 'age_conf'
        ? 'FLOAT'
        : 'BYTE_ARRAY';

  const parts: Buffer[] = [Buffer.from('PAR1', 'ascii')];
  let offset = 4;
  const chunkMeta: Array<{
    compressedSize: number;
    dataPageOffset: number;
    kind: FixtureColKind;
    name: string;
    uncompressedSize: number;
  }> = [];

  for (const name of columns) {
    const kind = colKind(name);
    const present = rows.map((r) => {
      const v = (r as unknown as Record<string, unknown>)[name];
      return v !== undefined && v !== null;
    });
    const defBuf = encodeDefLevels(present);
    const valParts: Buffer[] = [];
    for (let i = 0; i < rows.length; i++) {
      if (!present[i]) continue;
      const v = (rows[i] as unknown as Record<string, unknown>)[name];
      if (kind === 'INT32') {
        const b = Buffer.alloc(4);
        b.writeInt32LE(Number(v), 0);
        valParts.push(b);
      } else if (kind === 'FLOAT') {
        const b = Buffer.alloc(4);
        b.writeFloatLE(Number(v), 0);
        valParts.push(b);
      } else {
        const strBuf = Buffer.from(String(v), 'utf8');
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeUInt32LE(strBuf.length, 0);
        valParts.push(lenBuf, strBuf);
      }
    }
    const uncompressed = Buffer.concat([defBuf, ...valParts]);
    const compressed = zstdCompressSync(uncompressed);

    const ph = new CompactWriter();
    ph.beginStruct();
    ph.i32Field(1, 0);
    ph.i32Field(2, uncompressed.length);
    ph.i32Field(3, compressed.length);
    ph.structField(5, () => {
      ph.i32Field(1, rows.length);
      ph.i32Field(2, PARQUET_ENCODING_PLAIN);
      ph.i32Field(3, PARQUET_ENCODING_RLE);
      ph.i32Field(4, PARQUET_ENCODING_RLE);
    });
    ph.endStruct();
    const phBuf = ph.toBuffer();

    const dataPageOffset = offset;
    parts.push(phBuf, compressed);
    const totalComp = phBuf.length + compressed.length;
    const totalUncomp = phBuf.length + uncompressed.length;
    offset += totalComp;
    chunkMeta.push({
      name,
      kind,
      dataPageOffset,
      compressedSize: totalComp,
      uncompressedSize: totalUncomp,
    });
  }

  const footer = new CompactWriter();
  footer.beginStruct();
  footer.i32Field(1, 1);
  footer.listField(2, 12, columns.length + 1, () => {
    footer.beginStruct();
    footer.stringField(4, 'schema');
    footer.i32Field(5, columns.length);
    footer.endStruct();
    for (const name of columns) {
      const kind = colKind(name);
      footer.beginStruct();
      footer.i32Field(1, PARQUET_TYPE_ID[kind]);
      footer.i32Field(3, 1);
      footer.stringField(4, name);
      if (kind === 'BYTE_ARRAY') footer.i32Field(6, 0);
      footer.endStruct();
    }
  });
  footer.i64Field(3, rows.length);
  footer.listField(4, 12, 1, () => {
    footer.beginStruct();
    footer.listField(1, 12, chunkMeta.length, () => {
      for (const cm of chunkMeta) {
        footer.beginStruct();
        footer.i64Field(2, cm.dataPageOffset);
        footer.structField(3, () => {
          footer.i32Field(1, PARQUET_TYPE_ID[cm.kind]);
          footer.listField(2, 5, 2, () => {
            footer.writeRawI32(PARQUET_ENCODING_PLAIN);
            footer.writeRawI32(PARQUET_ENCODING_RLE);
          });
          footer.listField(3, 8, 1, () => {
            footer.writeRawString(cm.name);
          });
          footer.i32Field(4, PARQUET_CODEC_ZSTD);
          footer.i64Field(5, rows.length);
          footer.i64Field(6, cm.uncompressedSize);
          footer.i64Field(7, cm.compressedSize);
          footer.i64Field(9, cm.dataPageOffset);
        });
        footer.endStruct();
      }
    });
    footer.i64Field(
      2,
      chunkMeta.reduce((sum, cm) => sum + cm.uncompressedSize, 0),
    );
    footer.i64Field(3, rows.length);
    footer.endStruct();
  });
  footer.endStruct();

  const footerBuf = footer.toBuffer();
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(footerBuf.length, 0);
  parts.push(footerBuf, lenBuf, Buffer.from('PAR1', 'ascii'));
  return Buffer.concat(parts);
}

/** Compact Delaware Parquet fixture for full-catalog mirror build tests. */
export function buildCensusCatalogParquet(): Buffer {
  return buildZstdParquetFixture([
    {
      page: 'population-schedules/de/kent-county/ed/1-24/m-t0627-00544-00582.jpg',
      state: 'de',
      county: 'kent-county',
      district: '1-24',
      line: 11,
      household: '34',
      name: 'hughes tilden',
      name_conf: -0.1,
      relation: 'head',
      sex: 'm',
      race: 'w',
      race_repaired: 'w',
      age: '38',
      age_conf: 0,
      marital: 'm',
      birthplace: 'delaware',
      city1935: 'same house',
      occupation: 'farmer',
      industry: 'agriculture',
    },
    {
      page: 'population-schedules/de/kent-county/ed/1-24/m-t0627-00544-00582.jpg',
      state: 'de',
      county: 'kent-county',
      district: '1-24',
      line: 12,
      household: '34',
      name: 'martha',
      name_conf: -1.08,
      relation: 'wife',
      sex: 'f',
      race: 'w',
      race_repaired: 'w',
      age: '35',
      age_conf: -0.08,
      marital: 'm',
      birthplace: 'delaware',
      city1935: 'same house',
    },
    {
      page: 'population-schedules/de/kent-county/ed/1-24/m-t0627-00544-00582.jpg',
      state: 'de',
      county: 'kent-county',
      district: '1-24',
      line: 13,
      household: '34',
      name: 'norma jean',
      name_conf: -0.4,
      relation: 'daughter',
      sex: 'f',
      race: 'w',
      race_repaired: 'w',
      age: '12',
      age_conf: 0,
      marital: 's',
      school: 'yes',
      grade: '6',
      birthplace: 'delaware',
    },
  ]);
}

/** Minimal NARA S3 Delaware district JSON matching `buildCensusCatalogParquet()`. */
export function buildCensusCatalogMetadataJson(): string {
  return JSON.stringify({
    name: 'Delaware',
    abbreviation: 'DE',
    county: [
      {
        name: 'Kent County',
        'ed-summary': [
          {
            ed: '1-24',
            description: 'REPRESENTATIVE DISTRICT 6; WILLOW GROVE',
          },
        ],
      },
    ],
  });
}
