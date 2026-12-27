/** @fileoverview Pure-TypeScript OLE2 CFB + Excel BIFF8 (.xls) reader tests. */
import { describe, expect, it } from 'vitest';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import {
  excelSerialToIsoDate,
  findXlsHeaderRow,
  readXlsSheets,
  xlsLayoutSignature,
} from '../../src/services/mirror/xls-rows.js';

const END_OF_CHAIN = 0xfffffffe;
const FREE_SECT = 0xffffffff;
const FAT_SECT = 0xfffffffd;
const DIF_SECT = 0xfffffffc;

/** Pack a single BIFF8 record (`[opcode: u16][len: u16][payload]`). */
function biffRecord(opcode: number, payload: Buffer): Buffer {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt16LE(opcode, 0);
  hdr.writeUInt16LE(payload.length, 2);
  return Buffer.concat([hdr, payload]);
}

function bofRecord(substreamType: number, version = 0x0600): Buffer {
  const payload = Buffer.alloc(16);
  payload.writeUInt16LE(version, 0);
  payload.writeUInt16LE(substreamType, 2);
  return biffRecord(0x0809, payload);
}

function eofRecord(): Buffer {
  return biffRecord(0x000a, Buffer.alloc(0));
}

function encodeBiffString(text: string, forceUtf16 = false): Buffer {
  const isUtf16 = forceUtf16 || [...text].some((ch) => ch.charCodeAt(0) > 0xff);
  const chars = isUtf16 ? Buffer.from(text, 'utf16le') : Buffer.from(text, 'latin1');
  const hdr = Buffer.alloc(3);
  hdr.writeUInt16LE(text.length, 0);
  hdr[2] = isUtf16 ? 1 : 0;
  return Buffer.concat([hdr, chars]);
}

function encodeShortBiffString(text: string): Buffer {
  const isUtf16 = [...text].some((ch) => ch.charCodeAt(0) > 0xff);
  const chars = isUtf16 ? Buffer.from(text, 'utf16le') : Buffer.from(text, 'latin1');
  const hdr = Buffer.alloc(2);
  hdr[0] = text.length;
  hdr[1] = isUtf16 ? 1 : 0;
  return Buffer.concat([hdr, chars]);
}

function boundsheetRecord(offset: number, name: string, sheetType = 0x00): Buffer {
  const hdr = Buffer.alloc(6);
  hdr.writeUInt32LE(offset, 0);
  hdr[4] = 0; // visible
  hdr[5] = sheetType;
  return biffRecord(0x0085, Buffer.concat([hdr, encodeShortBiffString(name)]));
}

function formatRecord(formatId: number, formatCode: string): Buffer {
  const id = Buffer.alloc(2);
  id.writeUInt16LE(formatId, 0);
  return biffRecord(0x041e, Buffer.concat([id, encodeBiffString(formatCode)]));
}

function xfRecord(formatId: number): Buffer {
  const payload = Buffer.alloc(20);
  payload.writeUInt16LE(formatId, 2);
  return biffRecord(0x00e0, payload);
}

function labelsstRecord(row: number, col: number, xf: number, sstIndex: number): Buffer {
  const payload = Buffer.alloc(10);
  payload.writeUInt16LE(row, 0);
  payload.writeUInt16LE(col, 2);
  payload.writeUInt16LE(xf, 4);
  payload.writeUInt32LE(sstIndex, 6);
  return biffRecord(0x00fd, payload);
}

function labelRecord(row: number, col: number, xf: number, text: string): Buffer {
  const hdr = Buffer.alloc(6);
  hdr.writeUInt16LE(row, 0);
  hdr.writeUInt16LE(col, 2);
  hdr.writeUInt16LE(xf, 4);
  return biffRecord(0x0204, Buffer.concat([hdr, encodeBiffString(text)]));
}

function rstringRecord(row: number, col: number, xf: number, text: string): Buffer {
  const hdr = Buffer.alloc(6);
  hdr.writeUInt16LE(row, 0);
  hdr.writeUInt16LE(col, 2);
  hdr.writeUInt16LE(xf, 4);
  const trailingRuns = Buffer.from([1, 0, 0, 0, 1, 0]);
  return biffRecord(0x00d6, Buffer.concat([hdr, encodeBiffString(text), trailingRuns]));
}

function rkInt(value: number, div100 = false): number {
  return ((value << 2) | 2 | (div100 ? 1 : 0)) >>> 0;
}

function rkFloat(value: number, div100 = false): number {
  const scratch = Buffer.alloc(8);
  scratch.writeDoubleLE(value, 0);
  return ((scratch.readUInt32LE(4) & 0xfffffffc) | (div100 ? 1 : 0)) >>> 0;
}

function rkRecord(row: number, col: number, xf: number, rk: number): Buffer {
  const payload = Buffer.alloc(10);
  payload.writeUInt16LE(row, 0);
  payload.writeUInt16LE(col, 2);
  payload.writeUInt16LE(xf, 4);
  payload.writeUInt32LE(rk >>> 0, 6);
  return biffRecord(0x027e, payload);
}

function mulrkRecord(
  row: number,
  colFirst: number,
  entries: ReadonlyArray<readonly [xf: number, rk: number]>,
): Buffer {
  const payload = Buffer.alloc(6 + entries.length * 6);
  payload.writeUInt16LE(row, 0);
  payload.writeUInt16LE(colFirst, 2);
  for (let i = 0; i < entries.length; i++) {
    const [xf, rk] = entries[i]!;
    payload.writeUInt16LE(xf, 4 + i * 6);
    payload.writeUInt32LE(rk >>> 0, 6 + i * 6);
  }
  payload.writeUInt16LE(colFirst + entries.length - 1, payload.length - 2);
  return biffRecord(0x00bd, payload);
}

function numberRecord(row: number, col: number, xf: number, value: number): Buffer {
  const payload = Buffer.alloc(14);
  payload.writeUInt16LE(row, 0);
  payload.writeUInt16LE(col, 2);
  payload.writeUInt16LE(xf, 4);
  payload.writeDoubleLE(value, 6);
  return biffRecord(0x0203, payload);
}

function boolerrRecord(
  row: number,
  col: number,
  xf: number,
  code: number,
  isError: boolean,
): Buffer {
  const payload = Buffer.alloc(8);
  payload.writeUInt16LE(row, 0);
  payload.writeUInt16LE(col, 2);
  payload.writeUInt16LE(xf, 4);
  payload[6] = code;
  payload[7] = isError ? 1 : 0;
  return biffRecord(0x0205, payload);
}

function formulaNumericRecord(row: number, col: number, xf: number, value: number): Buffer {
  const payload = Buffer.alloc(22);
  payload.writeUInt16LE(row, 0);
  payload.writeUInt16LE(col, 2);
  payload.writeUInt16LE(xf, 4);
  payload.writeDoubleLE(value, 6);
  return biffRecord(0x0006, payload);
}

function formulaStringRecord(row: number, col: number, xf: number, cachedText: string): Buffer {
  const payload = Buffer.alloc(22);
  payload.writeUInt16LE(row, 0);
  payload.writeUInt16LE(col, 2);
  payload.writeUInt16LE(xf, 4);
  payload[6] = 0x00; // string result
  payload.writeUInt16LE(0xffff, 12);
  // Include an intervening SHRFMLA record (0x04BC) before STRING (0x0207) like real Excel emits.
  const shrfmla = biffRecord(0x04bc, Buffer.alloc(10));
  const str = biffRecord(0x0207, encodeBiffString(cachedText));
  return Buffer.concat([biffRecord(0x0006, payload), shrfmla, str]);
}

function dirEntry(name: string, objectType: number, startSector: number, size: number): Buffer {
  const entry = Buffer.alloc(128);
  const nameBuf = Buffer.from(`${name}\0`, 'utf16le');
  nameBuf.copy(entry, 0);
  entry.writeUInt16LE(nameBuf.length, 64);
  entry[66] = objectType;
  entry[67] = 1; // black node
  entry.writeUInt32LE(0xffffffff, 68);
  entry.writeUInt32LE(0xffffffff, 72);
  entry.writeUInt32LE(objectType === 5 ? 1 : 0xffffffff, 76);
  entry.writeUInt32LE(startSector >>> 0, 116);
  entry.writeUInt32LE(size >>> 0, 120);
  return entry;
}

/**
 * Wrap a raw Workbook stream into a minimal valid OLE2 CFB v3 container.
 * Uses the mini-stream when `useMiniStream` is true (or `workbook.length < 4096`), and regular FAT
 * sectors otherwise.
 */
function wrapOle2(
  workbook: Buffer,
  options: { streamName?: string; useMiniStream?: boolean } = {},
): Buffer {
  const sectorSize = 512;
  const miniSectorSize = 64;
  const streamName = options.streamName ?? 'Workbook';
  const useMini = options.useMiniStream ?? workbook.length < 4096;
  const miniCutoff = useMini ? Math.max(4096, workbook.length + 1) : 0;

  const pad = (data: Buffer, align: number) => {
    const rem = data.length % align;
    return rem === 0 ? data : Buffer.concat([data, Buffer.alloc(align - rem)]);
  };

  const sectors: Buffer[] = [];
  const fatEntries: number[] = [];

  const allocChain = (data: Buffer): number => {
    const padded = pad(data, sectorSize);
    const count = padded.length / sectorSize;
    const first = sectors.length;
    for (let i = 0; i < count; i++) {
      sectors.push(padded.subarray(i * sectorSize, (i + 1) * sectorSize));
      fatEntries.push(i + 1 < count ? first + i + 1 : END_OF_CHAIN);
    }
    return first;
  };

  let rootStart = END_OF_CHAIN;
  let rootSize = 0;
  let wbStart = END_OF_CHAIN;
  let firstMiniFat = END_OF_CHAIN;
  let numMiniFat = 0;

  if (useMini) {
    const miniData = pad(workbook, miniSectorSize);
    const miniCount = miniData.length / miniSectorSize;
    const miniFatBuf = Buffer.alloc(Math.ceil((miniCount * 4) / sectorSize) * sectorSize, 0xff);
    for (let i = 0; i < miniCount; i++) {
      miniFatBuf.writeUInt32LE(i + 1 < miniCount ? i + 1 : END_OF_CHAIN, i * 4);
    }
    firstMiniFat = allocChain(miniFatBuf);
    numMiniFat = miniFatBuf.length / sectorSize;
    rootStart = allocChain(miniData);
    rootSize = miniData.length;
    wbStart = 0;
  } else {
    wbStart = allocChain(workbook);
  }

  const dirBuf = pad(
    Buffer.concat([
      dirEntry('Root Entry', 5, rootStart, rootSize),
      dirEntry(streamName, 2, wbStart, workbook.length),
    ]),
    sectorSize,
  );
  const firstDirSector = allocChain(dirBuf);

  // Reserve FAT sector(s) — 128 uint32 entries per 512-byte sector.
  const fatSectorCount = Math.max(1, Math.ceil((fatEntries.length + 2) / 128));
  const fatSectorIds: number[] = [];
  for (let i = 0; i < fatSectorCount; i++) {
    fatSectorIds.push(sectors.length);
    fatEntries.push(FAT_SECT);
    sectors.push(Buffer.alloc(sectorSize, 0xff));
  }
  for (let s = 0; s < fatSectorCount; s++) {
    const sec = sectors[fatSectorIds[s]!]!;
    for (let j = 0; j < 128; j++) {
      const idx = s * 128 + j;
      sec.writeUInt32LE((idx < fatEntries.length ? fatEntries[idx]! : FREE_SECT) >>> 0, j * 4);
    }
  }

  const header = Buffer.alloc(512);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x003e, 24);
  header.writeUInt16LE(0x0003, 26); // v3
  header.writeUInt16LE(0xfffe, 28); // little-endian
  header.writeUInt16LE(9, 30); // 512-byte sectors
  header.writeUInt16LE(6, 32); // 64-byte mini-sectors
  header.writeUInt32LE(fatSectorCount, 44);
  header.writeUInt32LE(firstDirSector, 48);
  header.writeUInt32LE(miniCutoff, 56);
  header.writeUInt32LE(firstMiniFat >>> 0, 60);
  header.writeUInt32LE(numMiniFat, 64);
  header.writeUInt32LE(END_OF_CHAIN >>> 0, 68);
  header.writeUInt32LE(0, 72);
  for (let i = 0; i < 109; i++) {
    header.writeUInt32LE(
      (i < fatSectorIds.length ? fatSectorIds[i]! : FREE_SECT) >>> 0,
      76 + i * 4,
    );
  }

  return Buffer.concat([header, ...sectors]);
}

/** Build a complete BIFF8 workbook stream with fixed BOUNDSHEET offsets. */
function buildWorkbook(
  globalsBeforeSheets: Buffer[],
  sheets: Array<{ name: string; sheetType?: number; body: Buffer }>,
): Buffer {
  const prefix = Buffer.concat([bofRecord(0x0005), ...globalsBeforeSheets]);
  // Measure placeholder boundsheet sizes first (offset is fixed 4 bytes).
  const placeholders = sheets.map((s) => boundsheetRecord(0, s.name, s.sheetType ?? 0x00));
  const globalsLen = prefix.length + Buffer.concat(placeholders).length + eofRecord().length;

  let cursor = globalsLen;
  const realBoundsheets: Buffer[] = [];
  const sheetBodies: Buffer[] = [];
  for (const s of sheets) {
    realBoundsheets.push(boundsheetRecord(cursor, s.name, s.sheetType ?? 0x00));
    sheetBodies.push(s.body);
    cursor += s.body.length;
  }

  return Buffer.concat([prefix, ...realBoundsheets, eofRecord(), ...sheetBodies]);
}

describe('excelSerialToIsoDate', () => {
  it('converts 1900 Excel serial dates including the Lotus 1-2-3 leap-year offset and Romanian captures', () => {
    expect(excelSerialToIsoDate(1)).toBe('1900-01-01');
    expect(excelSerialToIsoDate(59)).toBe('1900-02-28');
    expect(excelSerialToIsoDate(60)).toBeUndefined(); // Nonexistent 1900-02-29
    expect(excelSerialToIsoDate(61)).toBe('1900-03-01');
    // Real serial dates verified from wb-tiganca.xls and wb-karaganda2013.xls
    expect(excelSerialToIsoDate(3868)).toBe('1910-08-03');
    expect(excelSerialToIsoDate(4477)).toBe('1912-04-03');
    expect(excelSerialToIsoDate(15165)).toBe('1941-07-08');
    expect(excelSerialToIsoDate(15227)).toBe('1941-09-08');
    expect(excelSerialToIsoDate(15512)).toBe('1942-06-20');
    expect(excelSerialToIsoDate(16308)).toBe('1944-08-24');
    expect(excelSerialToIsoDate(16410)).toBe('1944-12-04');
    expect(excelSerialToIsoDate(16448)).toBe('1945-01-11');
    expect(excelSerialToIsoDate(16669)).toBe('1945-08-20');
    expect(excelSerialToIsoDate(0)).toBeUndefined();
    expect(excelSerialToIsoDate(-5)).toBeUndefined();
    expect(excelSerialToIsoDate(Number.NaN)).toBeUndefined();
  });

  it('supports the 1904 date system', () => {
    expect(excelSerialToIsoDate(0, true)).toBe('1904-01-01');
    expect(excelSerialToIsoDate(1, true)).toBe('1904-01-02');
    expect(excelSerialToIsoDate(-1, true)).toBeUndefined();
  });
});

describe('readXlsSheets — BIFF8 records, SST CONTINUE splits, and OLE2 streams', () => {
  it('decodes SST across CONTINUE with Latin-1 <-> UTF-16LE switches, rich-text/ExtRst, MULRK, RK, NUMBER, BOOLERR, FORMULA, LABEL, RSTRING, and date formats', () => {
    // Construct SST with 3 strings:
    // 0: "Mărășești" split across SST (Latin-1 prefix "M") -> CONTINUE (UTF-16LE "ărășești") with 1 rich-text run (4 bytes) split across another CONTINUE!
    // 1: "Țiganca ăâîșțşţ" starting UTF-16LE -> CONTINUE switching to Latin-1 " 1941" + 6-byte ExtRst
    // 2: "Numele și prenumele"
    const s0Part1 = Buffer.from([
      9,
      0, // cch = 9 ("Mărășești")
      0x08, // compressed Latin-1 + rich text
      1,
      0, // cRun = 1 (4 bytes of formatting runs after chars)
      0x4d, // 'M'
    ]);
    const s0Part2 = Buffer.concat([
      Buffer.from([0x01]), // CONTINUE grbit: switch to UTF-16LE
      Buffer.from('ărășești', 'utf16le'),
      Buffer.from([0x01, 0x02]), // first 2 bytes of the 4-byte rich-text run
    ]);
    const s1Prefix = Buffer.from('Țiganca ăâîșțşţ', 'utf16le');
    const s0RunTailAndS1Part1 = Buffer.concat([
      Buffer.from([0x03, 0x04]), // remaining 2 bytes of rich-text run (no grbit byte!)
      Buffer.from([
        20,
        0, // cch = 15 + 5 = 20
        0x05, // UTF-16LE (0x01) + ExtRst (0x04)
        6,
        0,
        0,
        0, // cbExtRst = 6
      ]),
      s1Prefix,
    ]);
    const s1Part2AndS2 = Buffer.concat([
      Buffer.from([0x00]), // CONTINUE grbit: switch to compressed Latin-1
      Buffer.from(' 1941', 'latin1'),
      Buffer.from([9, 8, 7, 6, 5, 4]), // 6 bytes of ExtRst (no grbit byte)
      encodeBiffString('Numele și prenumele'),
    ]);

    const sstHdr = Buffer.alloc(8);
    sstHdr.writeUInt32LE(3, 0);
    sstHdr.writeUInt32LE(3, 4);

    const globals = [
      biffRecord(0x0042, Buffer.from([0xb0, 0x04])), // CODEPAGE 1200
      biffRecord(0x0022, Buffer.from([0, 0])), // DATEMODE 1900
      formatRecord(164, 'dd.mm.yyyy'),
      formatRecord(165, '#,##0 "USD"'),
      xfRecord(0), // xf 0: General
      xfRecord(14), // xf 1: built-in date
      xfRecord(164), // xf 2: custom date dd.mm.yyyy
      xfRecord(165), // xf 3: non-date with quoted "D" in "USD"
      biffRecord(0x00fc, Buffer.concat([sstHdr, s0Part1])),
      biffRecord(0x003c, s0Part2),
      biffRecord(0x003c, s0RunTailAndS1Part1),
      biffRecord(0x003c, s1Part2AndS2),
    ];

    const sheetBody = Buffer.concat([
      bofRecord(0x0010),
      // Row 0: title banner (1 column)
      labelsstRecord(0, 0, 0, 1),
      // Row 4: header row
      labelRecord(4, 0, 0, 'Nr. crt.'),
      labelsstRecord(4, 1, 0, 2),
      rstringRecord(4, 2, 0, 'Data morții'),
      labelRecord(4, 3, 0, 'Valoare'),
      // Row 5: MULRK (cols 0..2: int 1, date serial 16448 with xf=1, float/100 123.45 with xf=0) + NUMBER date (col 3: 3868 with xf=2) + NUMBER non-date (col 4: 42 with xf=3)
      mulrkRecord(5, 0, [
        [0, rkInt(1)],
        [1, rkInt(16448)],
        [0, rkInt(12345, true)],
      ]),
      numberRecord(5, 3, 2, 3868),
      numberRecord(5, 4, 3, 42),
      // Row 6: RK float, negative RK int, BOOLERR true & #N/A, FORMULA numeric & cached STRING
      rkRecord(6, 0, 0, rkFloat(2.5)),
      rkRecord(6, 1, 0, rkInt(-7)),
      boolerrRecord(6, 2, 0, 1, false),
      boolerrRecord(6, 3, 0, 0x2a, true),
      formulaNumericRecord(6, 4, 0, 1942),
      formulaStringRecord(6, 5, 0, 'Gavriş Nicolae Ion'),
      // Nested BOF/EOF (embedded object) must not terminate the worksheet early!
      bofRecord(0x0020),
      eofRecord(),
      // Row 7: after nested substream
      labelsstRecord(7, 0, 0, 0),
      eofRecord(),
    ]);

    const chartBody = Buffer.concat([bofRecord(0x0020), eofRecord()]);
    const workbook = buildWorkbook(globals, [
      { name: 'Lista eroi Țiganca', body: sheetBody },
      { name: 'Chart1', sheetType: 0x02, body: chartBody },
    ]);

    // Test BOTH mini-stream (< 4096 bytes) AND regular FAT sectors (>= 4096 bytes)!
    const miniContainer = wrapOle2(workbook, { useMiniStream: true });
    const regularContainer = wrapOle2(workbook, { useMiniStream: false });

    for (const container of [miniContainer, regularContainer]) {
      const sheets = readXlsSheets(container, 'fixture.xls');
      expect(sheets).toHaveLength(1);
      const sheet = sheets[0]!;
      expect(sheet.name).toBe('Lista eroi Țiganca');
      expect(sheet.date1904).toBe(false);
      expect(sheet.rows.map((r) => r.rowIndex)).toEqual([0, 4, 5, 6, 7]);

      expect(sheet.rows[0]?.values).toEqual(['Țiganca ăâîșțşţ 1941']);
      expect(sheet.rows[1]?.values).toEqual([
        'Nr. crt.',
        'Numele și prenumele',
        'Data morții',
        'Valoare',
      ]);
      expect(sheet.rows[2]?.values).toEqual(['1', '1945-01-11', '123.45', '1910-08-03', '42']);
      expect(sheet.rows[2]?.cells[1]).toEqual({
        col: 1,
        value: 16448,
        isDate: true,
        isoDate: '1945-01-11',
      });
      expect(sheet.rows[2]?.cells[3]).toEqual({
        col: 3,
        value: 3868,
        isDate: true,
        isoDate: '1910-08-03',
      });
      // xf 3 ('#,##0 "USD"') must NOT be misclassified as a date format.
      expect(sheet.rows[2]?.cells[4]).toEqual({ col: 4, value: 42 });

      expect(sheet.rows[3]?.values).toEqual([
        '2.5',
        '-7',
        'TRUE',
        '#N/A',
        '1942',
        'Gavriş Nicolae Ion',
      ]);
      expect(sheet.rows[4]?.values).toEqual(['Mărășești']);

      const header = findXlsHeaderRow(sheet, { name: 'fixture.xls' });
      expect(header.rowIndex).toBe(4);
      expect(header.arrayIndex).toBe(1);
      expect(header.headers).toEqual(['Nr. crt.', 'Numele și prenumele', 'Data morții', 'Valoare']);
      expect(header.signature).toBe(
        xlsLayoutSignature('Lista eroi Țiganca', [
          'Nr. crt.',
          'Numele și prenumele',
          'Data morții',
          'Valoare',
        ]),
      );
    }
  });

  it('supports 1904 date mode and fails cleanly when no header row exists in rows 0-6', () => {
    const workbook = buildWorkbook(
      [biffRecord(0x0022, Buffer.from([1, 0])), xfRecord(14)],
      [
        {
          name: 'MacSheet',
          body: Buffer.concat([
            bofRecord(0x0010),
            labelRecord(0, 0, 0, 'Only a title'),
            rkRecord(8, 0, 0, rkInt(1)),
            eofRecord(),
          ]),
        },
      ],
    );
    const [sheet] = readXlsSheets(wrapOle2(workbook), 'mac.xls');
    expect(sheet?.date1904).toBe(true);
    expect(sheet?.rows[1]?.values[0]).toBe('1904-01-02');
    expect(() => findXlsHeaderRow(sheet!, { name: 'mac.xls' })).toThrow(SourceIdentityError);
  });
});

describe('readXlsSheets — corrupt, cyclic, encrypted, and hostile input guards', () => {
  const validWorkbook = buildWorkbook(
    [xfRecord(0)],
    [
      {
        name: 'Sheet1',
        body: Buffer.concat([bofRecord(0x0010), labelRecord(0, 0, 0, 'ok'), eofRecord()]),
      },
    ],
  );
  const validContainer = wrapOle2(validWorkbook, { useMiniStream: false });

  it('rejects truncated files, bad magic, bad byte order, and unsupported sector shifts', () => {
    expect(() => readXlsSheets(Buffer.alloc(100), 'short.xls')).toThrow(SourceIdentityError);
    expect(() => readXlsSheets(Buffer.alloc(1024), 'zeros.xls')).toThrow(SourceIdentityError);

    const badOrder = Buffer.from(validContainer);
    badOrder.writeUInt16LE(0xfeff, 28);
    expect(() => readXlsSheets(badOrder, 'big-endian.xls')).toThrow(SourceIdentityError);

    const badShift = Buffer.from(validContainer);
    badShift.writeUInt16LE(15, 30);
    expect(() => readXlsSheets(badShift, 'bad-shift.xls')).toThrow(SourceIdentityError);
  });

  it('rejects cyclic FAT chains and cyclic DIFAT chains without hanging', () => {
    // Point directory sector -> itself in the FAT sector (dir chain has no maxBytes cap).
    const cyclicFat = Buffer.from(validContainer);
    const fatSectorId = cyclicFat.readUInt32LE(76);
    const dirSectorId = cyclicFat.readUInt32LE(48);
    const fatStart = (fatSectorId + 1) * 512;
    cyclicFat.writeUInt32LE(dirSectorId, fatStart + dirSectorId * 4);
    expect(() => readXlsSheets(cyclicFat, 'cyclic-fat.xls')).toThrow('Cyclic OLE2 FAT chain');

    // Construct a header requiring 2 FAT sectors whose DIFAT sector points back to itself.
    const cyclicDifat = Buffer.concat([Buffer.from(validContainer), Buffer.alloc(512)]);
    const difatSid = (cyclicDifat.length - 512) / 512 - 1;
    cyclicDifat.writeUInt32LE(2, 44); // numFatSectors = 2
    cyclicDifat.writeUInt32LE(FREE_SECT >>> 0, 76 + 4); // force fallback to DIFAT
    cyclicDifat.writeUInt32LE(difatSid, 68);
    cyclicDifat.writeUInt32LE(2, 72);
    const difatStart = (difatSid + 1) * 512;
    cyclicDifat.fill(0xff, difatStart, difatStart + 512);
    cyclicDifat.writeUInt32LE(difatSid, difatStart + 508);
    // Point DIFAT sector in header so loop visits difatSid twice.
    cyclicDifat.writeUInt32LE(DIF_SECT >>> 0, fatStart + difatSid * 4);
    expect(() => readXlsSheets(cyclicDifat, 'cyclic-difat.xls')).toThrow('Cyclic OLE2 DIFAT chain');

    // Cyclic mini-FAT chain (mini-sector 0 -> mini-sector 0 on a >64-byte workbook).
    const cyclicMini = Buffer.from(wrapOle2(validWorkbook, { useMiniStream: true }));
    const miniFatSid = cyclicMini.readUInt32LE(60);
    cyclicMini.writeUInt32LE(0, (miniFatSid + 1) * 512);
    expect(() => readXlsSheets(cyclicMini, 'cyclic-mini.xls')).toThrow(
      'Cyclic OLE2 mini-FAT chain',
    );
  });

  it('rejects missing Workbook stream, encrypted FILEPASS workbooks, and non-BIFF8 BOF', () => {
    expect(() =>
      readXlsSheets(wrapOle2(validWorkbook, { streamName: 'NotWorkbook' }), 'missing-wb.xls'),
    ).toThrow('Missing Workbook stream');

    const encrypted = buildWorkbook(
      [biffRecord(0x002f, Buffer.alloc(6))],
      [{ name: 'Sheet1', body: Buffer.concat([bofRecord(0x0010), eofRecord()]) }],
    );
    expect(() => readXlsSheets(wrapOle2(encrypted), 'encrypted.xls')).toThrow('Encrypted Excel');

    const biff5 = Buffer.concat([bofRecord(0x0005, 0x0500), eofRecord()]);
    expect(() => readXlsSheets(wrapOle2(biff5), 'biff5.xls')).toThrow('expected BIFF8');
  });

  it('guards against bogus SST counts, out-of-range SST indices, invalid columns, and truncated records', () => {
    const bogusSst = Buffer.alloc(8);
    bogusSst.writeUInt32LE(1, 0);
    bogusSst.writeUInt32LE(0x7fffffff, 4);
    const oomWorkbook = buildWorkbook(
      [biffRecord(0x00fc, bogusSst)],
      [{ name: 'Sheet1', body: Buffer.concat([bofRecord(0x0010), eofRecord()]) }],
    );
    expect(() => readXlsSheets(wrapOle2(oomWorkbook), 'oom-sst.xls')).toThrow(
      'Invalid BIFF8 SST string count',
    );

    const badSstIdx = buildWorkbook(
      [],
      [
        {
          name: 'Sheet1',
          body: Buffer.concat([bofRecord(0x0010), labelsstRecord(0, 0, 0, 99), eofRecord()]),
        },
      ],
    );
    expect(() => readXlsSheets(wrapOle2(badSstIdx), 'bad-sst-idx.xls')).toThrow(
      'SST index out of range',
    );

    const badCol = buildWorkbook(
      [],
      [
        {
          name: 'Sheet1',
          body: Buffer.concat([bofRecord(0x0010), rkRecord(0, 300, 0, rkInt(1)), eofRecord()]),
        },
      ],
    );
    expect(() => readXlsSheets(wrapOle2(badCol), 'bad-col.xls')).toThrow(
      'column index out of range',
    );

    const truncated = Buffer.concat([
      bofRecord(0x0005),
      Buffer.from([0x0a, 0x00, 0x10, 0x00, 0x01]),
    ]);
    expect(() => readXlsSheets(wrapOle2(truncated), 'trunc.xls')).toThrow('Truncated BIFF8');
  });
});
