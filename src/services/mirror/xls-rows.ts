/**
 * @fileoverview Zero-dependency OLE2 Compound File Binary (CFB) and Excel BIFF8 (.xls) reader.
 * @module services/mirror/xls-rows
 */
import { createHash } from 'node:crypto';
import { SourceIdentityError } from './download.js';

/** One decoded cell in an Excel BIFF8 worksheet. */
export interface XlsCell {
  /** 0-based column index (`0..255`). */
  col: number;
  /** True when the cell's XF number format is a recognized Excel date format. */
  isDate?: boolean | undefined;
  /** ISO `YYYY-MM-DD` date string when `isDate` is true and the serial is a valid calendar date. */
  isoDate?: string | undefined;
  /** Decoded raw cell value (string, number, or boolean). */
  value: string | number | boolean;
}

/** One non-empty row in an Excel BIFF8 worksheet. */
export interface XlsRow {
  /** Dense typed cells (`0..maxCol`), preserving raw numeric/boolean types and date metadata. */
  cells: (XlsCell | undefined)[];
  /** 0-based Excel row index. */
  rowIndex: number;
  /** Dense string cells (`0..maxCol`); date-formatted cells render as ISO `YYYY-MM-DD`, empty slots as `''`. */
  values: string[];
}

/** One decoded worksheet from an Excel BIFF8 workbook. */
export interface XlsSheet {
  date1904: boolean;
  name: string;
  /** Non-empty rows in ascending `rowIndex` order. */
  rows: XlsRow[];
}

/** Result of locating the header row in an Excel worksheet. */
export interface XlsHeaderMatch {
  /** Index inside `sheet.rows` (`sheet.rows.slice(arrayIndex + 1)` gives subsequent rows). */
  arrayIndex: number;
  /** Raw header cell texts from the matched row. */
  headers: string[];
  /** 0-based Excel row index (`sheet.rows[arrayIndex].rowIndex`). */
  rowIndex: number;
  /** Deterministic SHA-256 hex signature of `JSON.stringify([sheet.name, headers])`. */
  signature: string;
}

/** Options for locating a header row above title rows. */
export interface FindXlsHeaderOptions {
  /** Optional custom matcher overriding the default non-empty string column threshold. */
  matchRow?: ((row: XlsRow) => boolean) | undefined;
  /** Highest 0-based Excel row index to inspect (default: `6`). */
  maxRowIndex?: number | undefined;
  /** Minimum number of non-empty string cells required for a header row (default: `2`). */
  minColumns?: number | undefined;
  /** Optional source file label for error messages. */
  name?: string | undefined;
}

// ---------------------------------------------------------------------------
// OLE2 Compound File Binary (MS-CFB) container extraction
// ---------------------------------------------------------------------------

const cfbMagic = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const maxRegularSector = 0xfffffffa;
const endOfChain = 0xfffffffe;
const freeSector = 0xffffffff;

function readSectorSlice(
  buf: Buffer,
  sectorId: number,
  sectorSize: number,
  totalSectors: number,
  label: string,
  allowShortTail = false,
): Buffer {
  if (sectorId < 0 || sectorId >= totalSectors) {
    throw new SourceIdentityError(`OLE2 sector out of range in ${label}.`);
  }
  const start = (sectorId + 1) * sectorSize;
  const end = start + sectorSize;
  if (start >= buf.length || (!allowShortTail && end > buf.length)) {
    throw new SourceIdentityError(`Truncated OLE2 sector in ${label}.`);
  }
  return buf.subarray(start, Math.min(end, buf.length));
}

function readFatChain(
  buf: Buffer,
  fat: Uint32Array,
  startSector: number,
  sectorSize: number,
  totalSectors: number,
  label: string,
  maxBytes?: number,
): Buffer {
  if (startSector === endOfChain || startSector === freeSector) return Buffer.alloc(0);
  const visited = new Uint8Array(fat.length);
  const chunks: Buffer[] = [];
  let sid = startSector;
  let totalRead = 0;
  const maxSectors =
    maxBytes !== undefined ? Math.min(fat.length, Math.ceil(maxBytes / sectorSize)) : fat.length;
  let steps = 0;

  while (sid !== endOfChain) {
    if (sid === freeSector || sid > maxRegularSector || sid >= fat.length) {
      throw new SourceIdentityError(`Invalid OLE2 FAT chain pointer in ${label}.`);
    }
    if (visited[sid] === 1) {
      throw new SourceIdentityError(`Cyclic OLE2 FAT chain in ${label}.`);
    }
    visited[sid] = 1;
    steps++;
    if (steps > maxSectors) {
      throw new SourceIdentityError(`OLE2 FAT chain exceeds expected stream length in ${label}.`);
    }
    const slice = readSectorSlice(buf, sid, sectorSize, totalSectors, label, true);
    chunks.push(slice);
    totalRead += slice.length;
    if (maxBytes !== undefined && totalRead >= maxBytes) break;
    sid = fat[sid] ?? endOfChain;
  }

  const combined = Buffer.concat(chunks, totalRead);
  if (maxBytes !== undefined) {
    if (combined.length < maxBytes) {
      throw new SourceIdentityError(`Truncated OLE2 stream payload in ${label}.`);
    }
    return combined.subarray(0, maxBytes);
  }
  return combined;
}

function readMiniChain(
  miniStream: Buffer,
  miniFat: Uint32Array,
  startSector: number,
  miniSectorSize: number,
  exactBytes: number,
  label: string,
): Buffer {
  if (exactBytes === 0) return Buffer.alloc(0);
  const totalMiniSectors = Math.floor(miniStream.length / miniSectorSize);
  const visited = new Uint8Array(miniFat.length);
  const chunks: Buffer[] = [];
  let sid = startSector;
  let totalRead = 0;
  const maxSteps = Math.min(miniFat.length, Math.ceil(exactBytes / miniSectorSize));
  let steps = 0;

  while (sid !== endOfChain && totalRead < exactBytes) {
    if (
      sid === freeSector ||
      sid > maxRegularSector ||
      sid >= miniFat.length ||
      sid >= totalMiniSectors
    ) {
      throw new SourceIdentityError(`Invalid OLE2 mini-FAT chain pointer in ${label}.`);
    }
    if (visited[sid] === 1) {
      throw new SourceIdentityError(`Cyclic OLE2 mini-FAT chain in ${label}.`);
    }
    visited[sid] = 1;
    steps++;
    if (steps > maxSteps) {
      throw new SourceIdentityError(`OLE2 mini-FAT chain exceeds stream size in ${label}.`);
    }
    const start = sid * miniSectorSize;
    chunks.push(miniStream.subarray(start, start + miniSectorSize));
    totalRead += miniSectorSize;
    sid = miniFat[sid] ?? endOfChain;
  }

  if (totalRead < exactBytes) {
    throw new SourceIdentityError(`Truncated OLE2 mini-stream payload in ${label}.`);
  }
  return Buffer.concat(chunks, totalRead).subarray(0, exactBytes);
}

function extractWorkbookStream(buf: Buffer, label: string): Buffer {
  if (buf.length < 512 || !buf.subarray(0, 8).equals(cfbMagic)) {
    throw new SourceIdentityError(`Invalid OLE2 header in ${label}.`);
  }
  if (buf.readUInt16LE(28) !== 0xfffe) {
    throw new SourceIdentityError(`Unsupported OLE2 byte order in ${label}.`);
  }
  const majorVersion = buf.readUInt16LE(26);
  const sectorShift = buf.readUInt16LE(30);
  const miniSectorShift = buf.readUInt16LE(32);
  if (sectorShift !== 9 && sectorShift !== 12) {
    throw new SourceIdentityError(`Unsupported OLE2 sector size in ${label}.`);
  }
  if (miniSectorShift < 3 || miniSectorShift > sectorShift) {
    throw new SourceIdentityError(`Invalid OLE2 mini-sector size in ${label}.`);
  }

  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  if (buf.length < sectorSize) {
    throw new SourceIdentityError(`Truncated OLE2 header sector in ${label}.`);
  }
  const totalSectors = Math.ceil((buf.length - sectorSize) / sectorSize);
  const intsPerSector = sectorSize >>> 2;

  const numFatSectors = buf.readUInt32LE(44);
  const firstDirSector = buf.readUInt32LE(48);
  const miniStreamCutoff = buf.readUInt32LE(56);
  const firstMiniFatSector = buf.readUInt32LE(60);
  const numMiniFatSectors = buf.readUInt32LE(64);
  const firstDifatSector = buf.readUInt32LE(68);
  const numDifatSectors = buf.readUInt32LE(72);

  if (numFatSectors === 0 || numFatSectors > totalSectors) {
    throw new SourceIdentityError(`Invalid OLE2 FAT sector count in ${label}.`);
  }
  if (numDifatSectors > totalSectors || numMiniFatSectors > totalSectors) {
    throw new SourceIdentityError(`Invalid OLE2 auxiliary sector count in ${label}.`);
  }

  // Collect FAT sector IDs from the 109 inline header DIFAT entries and any chained DIFAT sectors.
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109 && fatSectorIds.length < numFatSectors; i++) {
    const sid = buf.readUInt32LE(76 + i * 4);
    if (sid === freeSector || sid === endOfChain) continue;
    fatSectorIds.push(sid);
  }

  if (
    fatSectorIds.length < numFatSectors &&
    firstDifatSector !== endOfChain &&
    firstDifatSector !== freeSector &&
    numDifatSectors > 0
  ) {
    const visitedDifat = new Set<number>();
    let difatSid = firstDifatSector;
    let difatSteps = 0;
    while (
      difatSid !== endOfChain &&
      difatSid !== freeSector &&
      fatSectorIds.length < numFatSectors
    ) {
      if (difatSid > maxRegularSector || difatSid >= totalSectors) {
        throw new SourceIdentityError(`Invalid OLE2 DIFAT sector pointer in ${label}.`);
      }
      if (visitedDifat.has(difatSid)) {
        throw new SourceIdentityError(`Cyclic OLE2 DIFAT chain in ${label}.`);
      }
      visitedDifat.add(difatSid);
      difatSteps++;
      if (difatSteps > numDifatSectors) {
        throw new SourceIdentityError(`OLE2 DIFAT chain exceeds declared length in ${label}.`);
      }
      const sector = readSectorSlice(buf, difatSid, sectorSize, totalSectors, label);
      for (let i = 0; i < intsPerSector - 1 && fatSectorIds.length < numFatSectors; i++) {
        const sid = sector.readUInt32LE(i * 4);
        if (sid !== freeSector && sid !== endOfChain) fatSectorIds.push(sid);
      }
      difatSid = sector.readUInt32LE((intsPerSector - 1) * 4);
    }
  }

  if (fatSectorIds.length < numFatSectors) {
    throw new SourceIdentityError(`Incomplete OLE2 FAT sector table in ${label}.`);
  }

  const fat = new Uint32Array(numFatSectors * intsPerSector);
  for (let i = 0; i < numFatSectors; i++) {
    const fatSid = fatSectorIds[i];
    if (fatSid === undefined) {
      throw new SourceIdentityError(`Incomplete OLE2 FAT sector table in ${label}.`);
    }
    const sector = readSectorSlice(buf, fatSid, sectorSize, totalSectors, label);
    const base = i * intsPerSector;
    for (let j = 0; j < intsPerSector; j++) {
      fat[base + j] = sector.readUInt32LE(j * 4);
    }
  }

  const dirStream = readFatChain(buf, fat, firstDirSector, sectorSize, totalSectors, label);
  if (dirStream.length < 128) {
    throw new SourceIdentityError(`Missing OLE2 root directory entry in ${label}.`);
  }

  const readEntrySize = (offset: number): number => {
    if (majorVersion >= 4) {
      const size = dirStream.readBigUInt64LE(offset + 120);
      if (size > BigInt(buf.length)) {
        throw new SourceIdentityError(`OLE2 stream size exceeds file length in ${label}.`);
      }
      return Number(size);
    }
    const size = dirStream.readUInt32LE(offset + 120);
    if (size > buf.length) {
      throw new SourceIdentityError(`OLE2 stream size exceeds file length in ${label}.`);
    }
    return size;
  };

  if (dirStream[66] !== 5) {
    throw new SourceIdentityError(`Invalid OLE2 root storage entry in ${label}.`);
  }
  const rootStartSector = dirStream.readUInt32LE(116);
  const rootStreamSize = readEntrySize(0);

  let workbookEntry: { startSector: number; size: number; priority: number } | undefined;
  const entryCount = Math.floor(dirStream.length / 128);
  for (let i = 1; i < entryCount; i++) {
    const base = i * 128;
    const objectType = dirStream[base + 66];
    if (objectType !== 2) continue;
    const nameByteLen = dirStream.readUInt16LE(base + 64);
    if (nameByteLen < 2 || nameByteLen > 64 || (nameByteLen & 1) !== 0) continue;
    const entryName = dirStream.toString('utf16le', base, base + nameByteLen - 2).toLowerCase();
    const priority = entryName === 'workbook' ? 2 : entryName === 'book' ? 1 : 0;
    if (priority > (workbookEntry?.priority ?? 0)) {
      workbookEntry = {
        startSector: dirStream.readUInt32LE(base + 116),
        size: readEntrySize(base),
        priority,
      };
    }
  }

  if (!workbookEntry || workbookEntry.size === 0) {
    throw new SourceIdentityError(`Missing Workbook stream in ${label}.`);
  }

  if (workbookEntry.size < miniStreamCutoff) {
    if (
      numMiniFatSectors === 0 ||
      firstMiniFatSector === endOfChain ||
      firstMiniFatSector === freeSector
    ) {
      throw new SourceIdentityError(`Missing OLE2 mini-FAT for small Workbook stream in ${label}.`);
    }
    const miniFatBytes = readFatChain(
      buf,
      fat,
      firstMiniFatSector,
      sectorSize,
      totalSectors,
      label,
      numMiniFatSectors * sectorSize,
    );
    const miniFat = new Uint32Array(miniFatBytes.length >>> 2);
    for (let i = 0; i < miniFat.length; i++) {
      miniFat[i] = miniFatBytes.readUInt32LE(i * 4);
    }
    const miniStream = readFatChain(
      buf,
      fat,
      rootStartSector,
      sectorSize,
      totalSectors,
      label,
      rootStreamSize,
    );
    return readMiniChain(
      miniStream,
      miniFat,
      workbookEntry.startSector,
      miniSectorSize,
      workbookEntry.size,
      label,
    );
  }

  return readFatChain(
    buf,
    fat,
    workbookEntry.startSector,
    sectorSize,
    totalSectors,
    label,
    workbookEntry.size,
  );
}

// ---------------------------------------------------------------------------
// Excel BIFF8 (MS-XLS) decoding
// ---------------------------------------------------------------------------

const REC_FORMULA = 0x0006;
const REC_EOF = 0x000a;
const REC_DATEMODE = 0x0022;
const REC_FILEPASS = 0x002f;
const REC_CONTINUE = 0x003c;
const REC_BOUNDSHEET = 0x0085;
const REC_MULRK = 0x00bd;
const REC_RSTRING = 0x00d6;
const REC_XF = 0x00e0;
const REC_SST = 0x00fc;
const REC_LABELSST = 0x00fd;
const REC_NUMBER = 0x0203;
const REC_LABEL = 0x0204;
const REC_BOOLERR = 0x0205;
const REC_STRING = 0x0207;
const REC_RK = 0x027e;
const REC_FORMAT = 0x041e;
const REC_BOF = 0x0809;

const BIFF8_VERSION = 0x0600;
const BOF_GLOBALS = 0x0005;
const BOF_WORKSHEET = 0x0010;
const MAX_BIFF8_COLUMNS = 256;

const builtinDateFormatIds = new Set<number>([
  14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58,
]);

const excelErrorTexts: ReadonlyMap<number, string> = new Map([
  [0x00, '#NULL!'],
  [0x07, '#DIV/0!'],
  [0x0f, '#VALUE!'],
  [0x17, '#REF!'],
  [0x1d, '#NAME?'],
  [0x24, '#NUM!'],
  [0x2a, '#N/A'],
]);

function isDateNumberFormat(formatCode: string): boolean {
  const firstSection = formatCode.split(';')[0] ?? '';
  // Strip quoted literals, escaped chars, layout spacers, and bracketed locale/color/elapsed tags.
  const cleaned = firstSection
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/_./g, '')
    .replace(/\*./g, '')
    .replace(/\[[^\]]*\]/g, '')
    .toLowerCase();
  if (/[yd]/.test(cleaned)) return true;
  return cleaned.includes('m') && !/[hs]/.test(cleaned);
}

/**
 * Convert an Excel serial date number to an ISO `YYYY-MM-DD` string.
 * Supports both the 1900 date system (including the Lotus 1-2-3 leap-year offset where serial `60`
 * represents the nonexistent `1900-02-29` and returns `undefined`) and the 1904 date system.
 */
export function excelSerialToIsoDate(serial: number, date1904 = false): string | undefined {
  if (!Number.isFinite(serial)) return undefined;
  const day = Math.floor(serial);
  if (date1904) {
    if (day < 0 || day > 2_957_003) return undefined;
    const ms = Date.UTC(1904, 0, 1) + day * 86_400_000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  if (day < 1 || day === 60 || day > 2_958_465) return undefined;
  const epoch = day < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  return new Date(epoch + day * 86_400_000).toISOString().slice(0, 10);
}

const rkScratch = Buffer.alloc(8);

function decodeRk(rk: number): number {
  const div100 = (rk & 1) !== 0;
  const isInt = (rk & 2) !== 0;
  let value: number;
  if (isInt) {
    // Signed 30-bit integer via arithmetic right shift.
    value = (rk | 0) >> 2;
  } else {
    rkScratch.writeUInt32LE(0, 0);
    rkScratch.writeUInt32LE((rk & 0xfffffffc) >>> 0, 4);
    value = rkScratch.readDoubleLE(0);
  }
  if (div100) value /= 100;
  return Object.is(value, -0) ? 0 : value;
}

/** Cursor spanning a BIFF8 record payload and any immediately following `CONTINUE` payloads. */
class BiffChunkCursor {
  private chunkIndex = 0;
  private offset = 0;

  constructor(
    private readonly chunks: readonly Buffer[],
    private readonly label: string,
  ) {}

  private currentChunk(): Buffer | undefined {
    while (this.chunkIndex < this.chunks.length) {
      const chunk = this.chunks[this.chunkIndex];
      if (chunk && this.offset < chunk.length) return chunk;
      this.chunkIndex++;
      this.offset = 0;
    }
    return undefined;
  }

  private readRawBytes(count: number): Buffer {
    if (count === 0) return Buffer.alloc(0);
    const chunk = this.currentChunk();
    if (!chunk) {
      throw new SourceIdentityError(`Truncated BIFF8 string data in ${this.label}.`);
    }
    if (this.offset + count <= chunk.length) {
      const slice = chunk.subarray(this.offset, this.offset + count);
      this.offset += count;
      return slice;
    }
    const out = Buffer.allocUnsafe(count);
    let written = 0;
    while (written < count) {
      const cur = this.currentChunk();
      if (!cur) {
        throw new SourceIdentityError(`Truncated BIFF8 string data in ${this.label}.`);
      }
      const take = Math.min(count - written, cur.length - this.offset);
      cur.copy(out, written, this.offset, this.offset + take);
      this.offset += take;
      written += take;
    }
    return out;
  }

  private readUInt8(): number {
    return this.readRawBytes(1).readUInt8(0);
  }

  private readUInt16LE(): number {
    return this.readRawBytes(2).readUInt16LE(0);
  }

  private readUInt32LE(): number {
    return this.readRawBytes(4).readUInt32LE(0);
  }

  private skipRawBytes(count: number): void {
    let left = count;
    while (left > 0) {
      const cur = this.currentChunk();
      if (!cur) {
        throw new SourceIdentityError(`Truncated BIFF8 string metadata in ${this.label}.`);
      }
      const take = Math.min(left, cur.length - this.offset);
      this.offset += take;
      left -= take;
    }
  }

  /**
   * Decode a BIFF8 `XLUnicodeRichExtendedString` (`cch: uint16`, `flags: uint8`, optional rich-text
   * run count, optional extended phonetic byte length), honoring the 1-byte continuation encoding
   * flag that opens every `CONTINUE` chunk mid-string.
   */
  readRichExtendedString(): string {
    const cch = this.readUInt16LE();
    const flags = this.readUInt8();
    let isHighByte = (flags & 0x01) !== 0;
    const hasExt = (flags & 0x04) !== 0;
    const hasRich = (flags & 0x08) !== 0;
    const cRun = hasRich ? this.readUInt16LE() : 0;
    const cbExtRst = hasExt ? this.readUInt32LE() : 0;

    let charsRemaining = cch;
    let result = '';
    while (charsRemaining > 0) {
      let cur = this.chunks[this.chunkIndex];
      if (!cur) {
        throw new SourceIdentityError(`Truncated BIFF8 string characters in ${this.label}.`);
      }
      if (this.offset === cur.length) {
        this.chunkIndex++;
        this.offset = 0;
        cur = this.chunks[this.chunkIndex];
        if (!cur) {
          throw new SourceIdentityError(`Truncated BIFF8 CONTINUE string in ${this.label}.`);
        }
        if (cur.length < 1) {
          throw new SourceIdentityError(`Empty BIFF8 CONTINUE chunk mid-string in ${this.label}.`);
        }
        // Per MS-XLS §2.5.293, a CONTINUE chunk splitting character data starts with a 1-byte grbit flag.
        const contFlags = cur.readUInt8(0);
        isHighByte = (contFlags & 0x01) !== 0;
        this.offset = 1;
      }
      const availBytes = cur.length - this.offset;
      const bpc = isHighByte ? 2 : 1;
      const takeChars = Math.min(charsRemaining, Math.floor(availBytes / bpc));
      if (takeChars <= 0) {
        throw new SourceIdentityError(`Misaligned UTF-16LE BIFF8 string chunk in ${this.label}.`);
      }
      const byteLen = takeChars * bpc;
      result += cur.toString(isHighByte ? 'utf16le' : 'latin1', this.offset, this.offset + byteLen);
      this.offset += byteLen;
      charsRemaining -= takeChars;
    }

    // Rich-text runs (4 bytes each) and phonetic ExtRst bytes have NO continuation grbit byte.
    if (cRun > 0) this.skipRawBytes(cRun * 4);
    if (cbExtRst > 0) this.skipRawBytes(cbExtRst);
    return result;
  }
}

function readShortUnicodeString(payload: Buffer, offset: number, label: string): string {
  if (offset + 2 > payload.length) {
    throw new SourceIdentityError(`Truncated BIFF8 short string in ${label}.`);
  }
  const cch = payload.readUInt8(offset);
  const flags = payload.readUInt8(offset + 1);
  const isHighByte = (flags & 0x01) !== 0;
  const byteLen = cch * (isHighByte ? 2 : 1);
  if (offset + 2 + byteLen > payload.length) {
    throw new SourceIdentityError(`Truncated BIFF8 short string payload in ${label}.`);
  }
  return payload.toString(isHighByte ? 'utf16le' : 'latin1', offset + 2, offset + 2 + byteLen);
}

function readUnicodeString(payload: Buffer, offset: number, label: string): string {
  return new BiffChunkCursor([payload.subarray(offset)], label).readRichExtendedString();
}

interface BiffRecord {
  nextPos: number;
  opcode: number;
  payload: Buffer;
}

function readBiffRecord(stream: Buffer, pos: number, label: string): BiffRecord {
  if (pos + 4 > stream.length) {
    throw new SourceIdentityError(`Truncated BIFF8 record header in ${label}.`);
  }
  const opcode = stream.readUInt16LE(pos);
  const length = stream.readUInt16LE(pos + 2);
  const end = pos + 4 + length;
  if (end > stream.length) {
    throw new SourceIdentityError(`Truncated BIFF8 record payload in ${label}.`);
  }
  return { opcode, payload: stream.subarray(pos + 4, end), nextPos: end };
}

function collectContinues(
  stream: Buffer,
  firstPayload: Buffer,
  pos: number,
  label: string,
): { chunks: Buffer[]; nextPos: number; totalBytes: number } {
  const chunks: Buffer[] = [firstPayload];
  let totalBytes = firstPayload.length;
  let cur = pos;
  while (cur + 4 <= stream.length && stream.readUInt16LE(cur) === REC_CONTINUE) {
    const rec = readBiffRecord(stream, cur, label);
    chunks.push(rec.payload);
    totalBytes += rec.payload.length;
    cur = rec.nextPos;
  }
  return { chunks, nextPos: cur, totalBytes };
}

interface BoundSheet {
  name: string;
  offset: number;
  sheetType: number;
}

interface WorkbookGlobals {
  date1904: boolean;
  sheets: BoundSheet[];
  sst: string[];
  xfIsDate: boolean[];
}

function parseWorkbookGlobals(stream: Buffer, label: string): WorkbookGlobals {
  const first = readBiffRecord(stream, 0, label);
  if (first.opcode !== REC_BOF || first.payload.length < 4) {
    throw new SourceIdentityError(`Missing BIFF8 workbook BOF record in ${label}.`);
  }
  const version = first.payload.readUInt16LE(0);
  const substreamType = first.payload.readUInt16LE(2);
  if (version !== BIFF8_VERSION || substreamType !== BOF_GLOBALS) {
    throw new SourceIdentityError(
      `Unsupported Excel format (expected BIFF8 workbook) in ${label}.`,
    );
  }

  let date1904 = false;
  let sst: string[] = [];
  const customFormats = new Map<number, string>();
  const xfFormatIds: number[] = [];
  const sheets: BoundSheet[] = [];

  let pos = first.nextPos;
  let bofDepth = 1;

  while (pos < stream.length && bofDepth > 0) {
    const rec = readBiffRecord(stream, pos, label);
    pos = rec.nextPos;

    if (rec.opcode === REC_BOF) {
      bofDepth++;
      continue;
    }
    if (rec.opcode === REC_EOF) {
      bofDepth--;
      continue;
    }
    if (bofDepth > 1) continue;

    switch (rec.opcode) {
      case REC_FILEPASS:
        throw new SourceIdentityError(`Encrypted Excel workbooks are not supported for ${label}.`);
      case REC_DATEMODE:
        if (rec.payload.length >= 2) date1904 = rec.payload.readUInt16LE(0) === 1;
        break;
      case REC_FORMAT: {
        if (rec.payload.length < 5) {
          throw new SourceIdentityError(`Truncated BIFF8 FORMAT record in ${label}.`);
        }
        const formatId = rec.payload.readUInt16LE(0);
        customFormats.set(formatId, readUnicodeString(rec.payload, 2, label));
        break;
      }
      case REC_XF:
        if (rec.payload.length >= 4) {
          xfFormatIds.push(rec.payload.readUInt16LE(2));
        }
        break;
      case REC_BOUNDSHEET: {
        if (rec.payload.length < 8) {
          throw new SourceIdentityError(`Truncated BIFF8 BOUNDSHEET record in ${label}.`);
        }
        const offset = rec.payload.readUInt32LE(0);
        const sheetType = rec.payload.readUInt8(5);
        const name = readShortUnicodeString(rec.payload, 6, label);
        sheets.push({ name, offset, sheetType });
        break;
      }
      case REC_SST: {
        if (rec.payload.length < 8) {
          throw new SourceIdentityError(`Truncated BIFF8 SST header in ${label}.`);
        }
        const uniqueCount = rec.payload.readUInt32LE(4);
        const collected = collectContinues(stream, rec.payload.subarray(8), pos, label);
        pos = collected.nextPos;
        // Every SST string consumes at least 3 bytes (cch uint16 + flags uint8).
        if (uniqueCount > Math.ceil(collected.totalBytes / 3)) {
          throw new SourceIdentityError(`Invalid BIFF8 SST string count in ${label}.`);
        }
        const cursor = new BiffChunkCursor(collected.chunks, label);
        sst = new Array<string>(uniqueCount);
        for (let i = 0; i < uniqueCount; i++) {
          sst[i] = cursor.readRichExtendedString();
        }
        break;
      }
      default:
        break;
    }
  }

  const xfIsDate = xfFormatIds.map((fmtId) => {
    const custom = customFormats.get(fmtId);
    if (custom !== undefined) return isDateNumberFormat(custom);
    return builtinDateFormatIds.has(fmtId);
  });

  return { date1904, sst, xfIsDate, sheets };
}

function parseWorksheet(
  stream: Buffer,
  sheet: BoundSheet,
  globals: WorkbookGlobals,
  label: string,
): XlsSheet {
  if (sheet.offset >= stream.length) {
    throw new SourceIdentityError(`BIFF8 worksheet offset out of bounds in ${label}.`);
  }
  const bof = readBiffRecord(stream, sheet.offset, label);
  if (
    bof.opcode !== REC_BOF ||
    bof.payload.length < 4 ||
    bof.payload.readUInt16LE(0) !== BIFF8_VERSION ||
    bof.payload.readUInt16LE(2) !== BOF_WORKSHEET
  ) {
    throw new SourceIdentityError(`Invalid BIFF8 worksheet BOF for ${sheet.name} in ${label}.`);
  }

  const rowMap = new Map<number, Map<number, XlsCell>>();
  let pos = bof.nextPos;
  let bofDepth = 1;
  let pendingFormula: { row: number; col: number; xf: number } | undefined;

  const setCell = (row: number, col: number, xf: number, value: string | number | boolean) => {
    if (col >= MAX_BIFF8_COLUMNS) {
      throw new SourceIdentityError(`BIFF8 column index out of range in ${label}.`);
    }
    let cols = rowMap.get(row);
    if (!cols) {
      cols = new Map<number, XlsCell>();
      rowMap.set(row, cols);
    }
    const isDate = typeof value === 'number' && globals.xfIsDate[xf] === true;
    const isoDate = isDate ? excelSerialToIsoDate(value, globals.date1904) : undefined;
    cols.set(col, {
      col,
      value,
      ...(isDate && { isDate: true }),
      ...(isoDate !== undefined && { isoDate }),
    });
  };

  while (pos < stream.length && bofDepth > 0) {
    const rec = readBiffRecord(stream, pos, label);
    pos = rec.nextPos;

    if (rec.opcode === REC_BOF) {
      bofDepth++;
      continue;
    }
    if (rec.opcode === REC_EOF) {
      bofDepth--;
      continue;
    }
    if (bofDepth > 1) continue;

    if (rec.opcode === REC_STRING && pendingFormula) {
      const collected = collectContinues(stream, rec.payload, pos, label);
      pos = collected.nextPos;
      const text = new BiffChunkCursor(collected.chunks, label).readRichExtendedString();
      setCell(pendingFormula.row, pendingFormula.col, pendingFormula.xf, text);
      pendingFormula = undefined;
      continue;
    }

    switch (rec.opcode) {
      case REC_LABELSST: {
        pendingFormula = undefined;
        if (rec.payload.length < 10) {
          throw new SourceIdentityError(`Truncated BIFF8 LABELSST record in ${label}.`);
        }
        const row = rec.payload.readUInt16LE(0);
        const col = rec.payload.readUInt16LE(2);
        const xf = rec.payload.readUInt16LE(4);
        const sstIndex = rec.payload.readUInt32LE(6);
        const sstText = globals.sst[sstIndex];
        if (sstText === undefined) {
          throw new SourceIdentityError(`BIFF8 SST index out of range in ${label}.`);
        }
        setCell(row, col, xf, sstText);
        break;
      }
      case REC_LABEL:
      case REC_RSTRING: {
        pendingFormula = undefined;
        if (rec.payload.length < 9) {
          throw new SourceIdentityError(`Truncated BIFF8 LABEL record in ${label}.`);
        }
        const row = rec.payload.readUInt16LE(0);
        const col = rec.payload.readUInt16LE(2);
        const xf = rec.payload.readUInt16LE(4);
        const text = readUnicodeString(rec.payload, 6, label);
        setCell(row, col, xf, text);
        break;
      }
      case REC_RK: {
        pendingFormula = undefined;
        if (rec.payload.length < 10) {
          throw new SourceIdentityError(`Truncated BIFF8 RK record in ${label}.`);
        }
        const row = rec.payload.readUInt16LE(0);
        const col = rec.payload.readUInt16LE(2);
        const xf = rec.payload.readUInt16LE(4);
        const rk = rec.payload.readUInt32LE(6);
        setCell(row, col, xf, decodeRk(rk));
        break;
      }
      case REC_MULRK: {
        pendingFormula = undefined;
        if (rec.payload.length < 12) {
          throw new SourceIdentityError(`Truncated BIFF8 MULRK record in ${label}.`);
        }
        const row = rec.payload.readUInt16LE(0);
        const colFirst = rec.payload.readUInt16LE(2);
        const colLast = rec.payload.readUInt16LE(rec.payload.length - 2);
        if (colLast < colFirst || colLast >= MAX_BIFF8_COLUMNS) {
          throw new SourceIdentityError(`Invalid BIFF8 MULRK column range in ${label}.`);
        }
        const count = colLast - colFirst + 1;
        if (rec.payload.length !== 6 + count * 6) {
          throw new SourceIdentityError(`Invalid BIFF8 MULRK record length in ${label}.`);
        }
        for (let i = 0; i < count; i++) {
          const xf = rec.payload.readUInt16LE(4 + i * 6);
          const rk = rec.payload.readUInt32LE(6 + i * 6);
          setCell(row, colFirst + i, xf, decodeRk(rk));
        }
        break;
      }
      case REC_NUMBER: {
        pendingFormula = undefined;
        if (rec.payload.length < 14) {
          throw new SourceIdentityError(`Truncated BIFF8 NUMBER record in ${label}.`);
        }
        const row = rec.payload.readUInt16LE(0);
        const col = rec.payload.readUInt16LE(2);
        const xf = rec.payload.readUInt16LE(4);
        const val = rec.payload.readDoubleLE(6);
        setCell(row, col, xf, Object.is(val, -0) ? 0 : val);
        break;
      }
      case REC_BOOLERR: {
        pendingFormula = undefined;
        if (rec.payload.length < 8) {
          throw new SourceIdentityError(`Truncated BIFF8 BOOLERR record in ${label}.`);
        }
        const row = rec.payload.readUInt16LE(0);
        const col = rec.payload.readUInt16LE(2);
        const xf = rec.payload.readUInt16LE(4);
        const code = rec.payload.readUInt8(6);
        const isError = rec.payload.readUInt8(7) !== 0;
        setCell(row, col, xf, isError ? (excelErrorTexts.get(code) ?? '#ERROR!') : code !== 0);
        break;
      }
      case REC_FORMULA: {
        pendingFormula = undefined;
        if (rec.payload.length < 20) {
          throw new SourceIdentityError(`Truncated BIFF8 FORMULA record in ${label}.`);
        }
        const row = rec.payload.readUInt16LE(0);
        const col = rec.payload.readUInt16LE(2);
        const xf = rec.payload.readUInt16LE(4);
        if (rec.payload.readUInt16LE(12) === 0xffff) {
          const tag = rec.payload.readUInt8(6);
          if (tag === 0x00) {
            pendingFormula = { row, col, xf };
          } else if (tag === 0x01) {
            setCell(row, col, xf, rec.payload.readUInt8(8) !== 0);
          } else if (tag === 0x02) {
            setCell(row, col, xf, excelErrorTexts.get(rec.payload.readUInt8(8)) ?? '#ERROR!');
          } else if (tag === 0x03) {
            setCell(row, col, xf, '');
          }
        } else {
          const val = rec.payload.readDoubleLE(6);
          setCell(row, col, xf, Object.is(val, -0) ? 0 : val);
        }
        break;
      }
      default:
        break;
    }
  }

  const sortedRowIndices = [...rowMap.keys()].sort((a, b) => a - b);
  const rows: XlsRow[] = [];
  for (const rowIndex of sortedRowIndices) {
    const colMap = rowMap.get(rowIndex);
    if (!colMap) continue;
    let maxCol = -1;
    for (const col of colMap.keys()) {
      if (col > maxCol) maxCol = col;
    }
    const cells: (XlsCell | undefined)[] = new Array(maxCol + 1).fill(undefined);
    const values: string[] = new Array(maxCol + 1).fill('');
    let hasContent = false;
    for (const [col, cell] of colMap.entries()) {
      cells[col] = cell;
      let text: string;
      if (cell.isoDate !== undefined) {
        text = cell.isoDate;
      } else if (typeof cell.value === 'string') {
        text = cell.value;
      } else if (typeof cell.value === 'boolean') {
        text = cell.value ? 'TRUE' : 'FALSE';
      } else {
        text = String(cell.value);
      }
      values[col] = text;
      if (text !== '') hasContent = true;
    }
    if (hasContent) {
      rows.push({ rowIndex, values, cells });
    }
  }

  return { name: sheet.name, date1904: globals.date1904, rows };
}

/**
 * Decode all worksheets from a binary OLE2 / Excel BIFF8 (`.xls`) workbook buffer.
 * Throws `SourceIdentityError` on corrupt, truncated, encrypted, cyclic, or non-BIFF8 input.
 */
export function readXlsSheets(input: Buffer | Uint8Array, name = 'workbook.xls'): XlsSheet[] {
  const buf = Buffer.isBuffer(input)
    ? input
    : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  try {
    const workbookStream = extractWorkbookStream(buf, name);
    const globals = parseWorkbookGlobals(workbookStream, name);
    const worksheets = globals.sheets.filter((sheet) => sheet.sheetType === 0x00);
    if (worksheets.length === 0) {
      throw new SourceIdentityError(`Excel workbook contains no worksheets in ${name}.`);
    }
    return worksheets.map((sheet) => parseWorksheet(workbookStream, sheet, globals, name));
  } catch (err) {
    if (err instanceof SourceIdentityError) throw err;
    throw new SourceIdentityError(`Could not decode Excel BIFF8 workbook ${name}.`);
  }
}

/** Compute a deterministic SHA-256 hex layout signature for a worksheet name and its header row. */
export function xlsLayoutSignature(sheetName: string, headers: readonly string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([sheetName, headers]))
    .digest('hex');
}

/**
 * Locate the header row above title rows (rows `0..maxRowIndex`, default `0..6`) and return its
 * position, raw header texts, and deterministic SHA-256 layout signature.
 */
export function findXlsHeaderRow(sheet: XlsSheet, options?: FindXlsHeaderOptions): XlsHeaderMatch {
  const maxRowIndex = options?.maxRowIndex ?? 6;
  const minColumns = options?.minColumns ?? 2;
  const label = options?.name ?? sheet.name;
  const matchRow =
    options?.matchRow ??
    ((row: XlsRow) => {
      let stringCols = 0;
      for (const cell of row.cells) {
        if (cell && typeof cell.value === 'string' && cell.value.trim().length > 0) {
          stringCols++;
        }
      }
      return stringCols >= minColumns;
    });

  for (const [i, row] of sheet.rows.entries()) {
    if (row.rowIndex > maxRowIndex) break;
    if (matchRow(row)) {
      const headers = [...row.values];
      return {
        arrayIndex: i,
        rowIndex: row.rowIndex,
        headers,
        signature: xlsLayoutSignature(sheet.name, headers),
      };
    }
  }
  throw new SourceIdentityError(
    `Could not locate header row within rows 0-${maxRowIndex} of ${label}.`,
  );
}
