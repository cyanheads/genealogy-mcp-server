/** @fileoverview Manifest integrity, BIFF8 projection, Wayback sync, and SQLite FTS tests for `ro_war_dead`. */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineMirror } from '@cyanheads/mcp-ts-core/mirror';
import { createFetchMock } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordSchema } from '../../src/services/genealogy/records.js';
import { formatData } from '../../src/services/genealogy/tool-fields.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import { executeSearchQuery } from '../../src/services/mirror/mirror-query-worker.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { sourceStore, verifyStore } from '../../src/services/mirror/mirror-store.js';
import { verifiedFileStats } from '../../src/services/mirror/mirror-sync.js';
import { nameTokens } from '../../src/services/mirror/name-tokens.js';
import { isPinnedWaybackUrl } from '../../src/services/mirror/publisher-files.js';
import {
  RO_WAR_DEAD_LICENSE,
  RO_WAYBACK_MIN_GAP_MS,
  type RoWarDeadFile,
  roWarDeadFileByName,
  roWarDeadFiles,
  roWarDeadLayoutSignature,
  roWarDeadSource,
  roWarDeadTraits,
} from '../../src/services/mirror/romania/manifest.js';
import {
  createRomaniaWarDeadSync,
  isUnnamedOrGroupEntry,
  parseRomanianDate,
  projectRomaniaWorkbook,
  readRomaniaFileRows,
  roWarDeadHook,
} from '../../src/services/mirror/romania/war-dead.js';
import { readXlsSheets, xlsLayoutSignature } from '../../src/services/mirror/xls-rows.js';

// ---------------------------------------------------------------------------
// Compact synthetic OLE2 CFB + BIFF8 (.xls) builder for test fixtures
// ---------------------------------------------------------------------------

const END_OF_CHAIN = 0xfffffffe;
const FREE_SECT = 0xffffffff;
const FAT_SECT = 0xfffffffd;

type FixtureCell =
  string | number | { kind: 'date'; serial: number } | { kind: 'formula_num'; value: number };

function biffRecord(opcode: number, payload: Buffer): Buffer {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt16LE(opcode, 0);
  hdr.writeUInt16LE(payload.length, 2);
  return Buffer.concat([hdr, payload]);
}

function bofRecord(substreamType: number): Buffer {
  const payload = Buffer.alloc(16);
  payload.writeUInt16LE(0x0600, 0);
  payload.writeUInt16LE(substreamType, 2);
  return biffRecord(0x0809, payload);
}

function eofRecord(): Buffer {
  return biffRecord(0x000a, Buffer.alloc(0));
}

function encodeBiffString(text: string): Buffer {
  const isUtf16 = [...text].some((ch) => ch.charCodeAt(0) > 0xff);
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

function boundsheetRecord(offset: number, name: string): Buffer {
  const hdr = Buffer.alloc(6);
  hdr.writeUInt32LE(offset, 0);
  hdr[4] = 0;
  hdr[5] = 0x00;
  return biffRecord(0x0085, Buffer.concat([hdr, encodeShortBiffString(name)]));
}

function xfRecord(formatId: number): Buffer {
  const payload = Buffer.alloc(20);
  payload.writeUInt16LE(formatId, 2);
  return biffRecord(0x00e0, payload);
}

function labelRecord(row: number, col: number, xf: number, text: string): Buffer {
  const hdr = Buffer.alloc(6);
  hdr.writeUInt16LE(row, 0);
  hdr.writeUInt16LE(col, 2);
  hdr.writeUInt16LE(xf, 4);
  return biffRecord(0x0204, Buffer.concat([hdr, encodeBiffString(text)]));
}

function numberRecord(row: number, col: number, xf: number, value: number): Buffer {
  const payload = Buffer.alloc(14);
  payload.writeUInt16LE(row, 0);
  payload.writeUInt16LE(col, 2);
  payload.writeUInt16LE(xf, 4);
  payload.writeDoubleLE(value, 6);
  return biffRecord(0x0203, payload);
}

function formulaNumericRecord(row: number, col: number, xf: number, value: number): Buffer {
  const payload = Buffer.alloc(22);
  payload.writeUInt16LE(row, 0);
  payload.writeUInt16LE(col, 2);
  payload.writeUInt16LE(xf, 4);
  payload.writeDoubleLE(value, 6);
  return biffRecord(0x0006, payload);
}

function dirEntry(name: string, objectType: number, startSector: number, size: number): Buffer {
  const entry = Buffer.alloc(128);
  const nameBuf = Buffer.from(`${name}\0`, 'utf16le');
  nameBuf.copy(entry, 0);
  entry.writeUInt16LE(nameBuf.length, 64);
  entry[66] = objectType;
  entry[67] = 1;
  entry.writeUInt32LE(0xffffffff, 68);
  entry.writeUInt32LE(0xffffffff, 72);
  entry.writeUInt32LE(objectType === 5 ? 1 : 0xffffffff, 76);
  entry.writeUInt32LE(startSector >>> 0, 116);
  entry.writeUInt32LE(size >>> 0, 120);
  return entry;
}

function buildXlsBuffer(
  sheetName: string,
  rows: ReadonlyArray<readonly [rowIndex: number, cells: readonly (FixtureCell | undefined)[]]>,
): Buffer {
  const globalsPrefix = Buffer.concat([
    bofRecord(0x0005),
    biffRecord(0x0042, Buffer.from([0xb0, 0x04])), // CODEPAGE 1200
    biffRecord(0x0022, Buffer.from([0, 0])), // DATEMODE 1900
    xfRecord(0), // xf 0: General
    xfRecord(14), // xf 1: Built-in date format
  ]);
  const placeholder = boundsheetRecord(0, sheetName);
  const sheetOffset = globalsPrefix.length + placeholder.length + eofRecord().length;

  const cellRecords: Buffer[] = [bofRecord(0x0010)];
  for (const [rowIndex, cells] of rows) {
    for (let col = 0; col < cells.length; col++) {
      const cell = cells[col];
      if (cell === undefined || cell === '') continue;
      if (typeof cell === 'string') {
        cellRecords.push(labelRecord(rowIndex, col, 0, cell));
      } else if (typeof cell === 'number') {
        cellRecords.push(numberRecord(rowIndex, col, 0, cell));
      } else if (cell.kind === 'date') {
        cellRecords.push(numberRecord(rowIndex, col, 1, cell.serial));
      } else {
        cellRecords.push(formulaNumericRecord(rowIndex, col, 0, cell.value));
      }
    }
  }
  cellRecords.push(eofRecord());
  const workbook = Buffer.concat([
    globalsPrefix,
    boundsheetRecord(sheetOffset, sheetName),
    eofRecord(),
    ...cellRecords,
  ]);

  const sectorSize = 512;
  const pad = (data: Buffer) => {
    const rem = data.length % sectorSize;
    return rem === 0 ? data : Buffer.concat([data, Buffer.alloc(sectorSize - rem)]);
  };
  const sectors: Buffer[] = [];
  const fatEntries: number[] = [];
  const allocChain = (data: Buffer): number => {
    const padded = pad(data);
    const count = padded.length / sectorSize;
    const first = sectors.length;
    for (let i = 0; i < count; i++) {
      sectors.push(padded.subarray(i * sectorSize, (i + 1) * sectorSize));
      fatEntries.push(i + 1 < count ? first + i + 1 : END_OF_CHAIN);
    }
    return first;
  };

  const wbStart = allocChain(workbook);
  const dirBuf = pad(
    Buffer.concat([
      dirEntry('Root Entry', 5, END_OF_CHAIN, 0),
      dirEntry('Workbook', 2, wbStart, workbook.length),
    ]),
  );
  const firstDirSector = allocChain(dirBuf);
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
  header.writeUInt16LE(0x0003, 26);
  header.writeUInt16LE(0xfffe, 28);
  header.writeUInt16LE(9, 30);
  header.writeUInt16LE(6, 32);
  header.writeUInt32LE(fatSectorCount, 44);
  header.writeUInt32LE(firstDirSector, 48);
  header.writeUInt32LE(0, 56); // regular FAT sectors
  header.writeUInt32LE(END_OF_CHAIN >>> 0, 60);
  header.writeUInt32LE(0, 64);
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

function md5Hex(buf: Buffer): string {
  return createHash('md5').update(buf).digest('hex');
}

function specFor(name: string): RoWarDeadFile {
  const found = roWarDeadFileByName.get(name);
  if (!found) throw new Error(`Missing manifest entry for ${name}`);
  return found;
}

async function* asChunks(buf: Buffer, chunkSize = 256): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < buf.length; i += chunkSize) {
    yield buf.subarray(i, Math.min(buf.length, i + chunkSize));
  }
}

// ---------------------------------------------------------------------------
// 1. Manifest integrity
// ---------------------------------------------------------------------------

describe('ro_war_dead manifest integrity', () => {
  it('verifies all 52 pinned Wayback .xls files have valid URLs, sizes, unique MD5s, dates, and SHA-256 layout signatures', () => {
    expect(roWarDeadFiles).toHaveLength(52);
    expect(roWarDeadFileByName.size).toBe(52);
    expect(roWarDeadLayoutSignature).toMatch(/^[0-9a-f]{64}$/);

    const names = new Set<string>();
    const md5s = new Set<string>();
    const urls = new Set<string>();
    for (const file of roWarDeadFiles) {
      expect(file.source).toBe('ro_war_dead');
      expect(file.layout).toBe('ro_war_dead');
      expect(isPinnedWaybackUrl(file.item)).toBe(true);
      expect(file.name.endsWith('.xls')).toBe(true);
      expect(Number.isSafeInteger(file.bytes) && file.bytes > 0).toBe(true);
      expect(file.md5).toMatch(/^[0-9a-f]{32}$/);
      expect(file.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(file.sheetName.length).toBeGreaterThan(0);
      expect(Number.isInteger(file.headerRow) && file.headerRow >= 0).toBe(true);
      expect(file.layoutSignature).toMatch(/^[0-9a-f]{64}$/);
      expect(file.list.length).toBeGreaterThan(0);
      expect(['tabular', 'independence_1877', 'karaganda_multirow']).toContain(file.schema);

      expect(names.has(file.name)).toBe(false);
      expect(md5s.has(file.md5)).toBe(false);
      expect(urls.has(file.item)).toBe(false);
      names.add(file.name);
      md5s.add(file.md5);
      urls.add(file.item);
    }
  });

  it('declares complete source metadata, license attribution, and provider traits', () => {
    expect(roWarDeadSource).toMatchObject({
      id: 'ro_war_dead',
      access: 'mirror',
      country: ['RO'],
      kind: 'military death',
      year_from: 1877,
      year_to: 1949,
      source_rows: 42_512,
      publisher: 'Ministry of National Defence of Romania (Ministerul Apărării Naționale)',
    });
    expect(roWarDeadSource.filters).toEqual([
      'first_name',
      'last_name',
      'year_from',
      'year_to',
      'birth_year_from',
      'birth_year_to',
      'place',
    ]);
    expect(roWarDeadSource.description).toContain(RO_WAR_DEAD_LICENSE);
    expect(roWarDeadSource.description).toContain('Bellu');
    expect(roWarDeadSource.description).toContain('Pro Patria');
    expect(roWarDeadSource.place_filter).toBeDefined();

    expect(roWarDeadTraits).toEqual({
      pageLimit: 800,
      group: 'military',
      window: 'death',
      historical: false,
      sparseBirthYears: true,
    });
  });
});

// ---------------------------------------------------------------------------
// 2. Date & unnamed/group classification helpers
// ---------------------------------------------------------------------------

describe('parseRomanianDate and isUnnamedOrGroupEntry', () => {
  it('parses ISO serials, DD.MM.YYYY, DD.MM.YY, partial month-year, Romanian month names, and preserves out-of-range typos as raw', () => {
    expect(parseRomanianDate('1945-01-11')).toEqual({
      raw: '1945-01-11',
      year: 1945,
      month: 1,
      day: 11,
    });
    expect(parseRomanianDate('4.04.1944')).toEqual({
      raw: '4.04.1944',
      year: 1944,
      month: 4,
      day: 4,
    });
    expect(parseRomanianDate('02.05..1917')).toEqual({
      raw: '02.05..1917',
      year: 1917,
      month: 5,
      day: 2,
    });
    expect(parseRomanianDate('21.11.48,')).toEqual({
      raw: '21.11.48',
      year: 1948,
      month: 11,
      day: 21,
    });
    expect(parseRomanianDate('04.12. 44,')).toEqual({
      raw: '04.12. 44',
      year: 1944,
      month: 12,
      day: 4,
    });
    expect(parseRomanianDate('__ .09.45')).toEqual({ raw: '__ .09.45', year: 1945, month: 9 });
    expect(parseRomanianDate('?.05.1917')).toEqual({ raw: '?.05.1917', year: 1917, month: 5 });
    expect(parseRomanianDate('februarie 1917')).toEqual({
      raw: 'februarie 1917',
      year: 1917,
      month: 2,
    });
    expect(parseRomanianDate('1842 ian.20', [1800, 1935])).toEqual({
      raw: '1842 ian.20',
      year: 1842,
      month: 1,
      day: 20,
    });
    expect(parseRomanianDate('1942')).toEqual({ raw: '1942', year: 1942 });
    // Typos outside plausible range preserve raw text without fabricating a year.
    expect(parseRomanianDate('19.3.2917')).toEqual({ raw: '19.3.2917' });
    expect(parseRomanianDate('09.07.1041')).toEqual({ raw: '09.07.1041' });
    expect(parseRomanianDate('-')).toBeUndefined();
  });

  it('excludes unnamed and group phrases including typos without dropping real Romanian surnames', () => {
    for (const unnamed of [
      'Erou necunoscut',
      'Eroul Necunoscut',
      'Eroul Necuniscut',
      'Eroul Necuoscut',
      'Erou necunsocut',
      'Erou român necunoscut',
      'Erou necunoscut algerian',
      '502 ostaşi necunoscuţi',
      'Necunoscut',
      'Necunost',
      'Neidentificat',
      'Necunoscut Necunoscut',
      'Necunoscut română',
      '?',
    ]) {
      expect(isUnnamedOrGroupEntry(unnamed)).toBe(true);
    }
    // Real Romanian surnames containing substrings like "eroi", "ostaș", "militar" MUST be retained.
    for (const real of [
      'Gheroiu Ion',
      'Feroiu Alex.',
      'Izeroin Ion',
      'Poştaşu Aurel',
      'Ostasa Nicolae',
      'Militaru Gheorghe',
      'Ostaşuc Ion Vasile',
      'Gor.. Necunoscut',
    ]) {
      expect(isUnnamedOrGroupEntry(real)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Projection across ALL verified layout families
// ---------------------------------------------------------------------------

describe('projectRomaniaWorkbook — all verified BIFF8 layout families', () => {
  it('projects Sheet1 with title rows, NBSP sequence numbers, diacritics, and partial-name preservation', () => {
    const spec = specFor('2018eroi-romani-identificati-roman.xls');
    const xls = buildXlsBuffer('Sheet1', [
      [0, ['Evidenţa eroilor români identificaţi nominal, Cimitirul Roman, jud. Neamţ']],
      [4, ['Nr. Crt.', 'Gradul', 'Numele', 'Prenumele', 'Locul mormântului']],
      [5, ['1.\u00a0\u00a0', 'soldat', 'Abăhnăriţoi', 'Ioan', 'Roman (România)']],
      [6, ['856.\u00a0', 'soldat', 'Necunoscut', '', 'Roman (România)']],
      [7, ['863.\u00a0', '', 'Necunoscut', 'română', 'Roman (România)']],
      [8, ['872.\u00a0', 'soldat', 'Necunoscut', 'Neculai', 'Roman (România)']],
      [9, ['877.\u00a0', 'soldat', 'Necunost', '', 'Roman (România)']],
      [10, ['896.\u00a0', 'soldat', 'Neidentificat', '', 'Roman (România)']],
    ]);

    const rows = [...projectRomaniaWorkbook(readXlsSheets(xls, spec.name), spec)];
    expect(rows).toHaveLength(6);
    expect(rows.filter(Boolean)).toHaveLength(2);
    expect(rows[0]?.record).toEqual({
      record_type: 'military death',
      persons: [{ name: 'Ioan Abăhnăriţoi', role: 'soldier' }],
      event_place: 'Roman (România)',
      details: {
        list: spec.list,
        license: RO_WAR_DEAD_LICENSE,
        rank: 'soldat',
      },
    });
    // Row 8 ("Necunoscut" + "Neculai") keeps given name Neculai and does NOT index "necunoscut" as surname.
    expect(rows[3]?.record.persons).toEqual([{ name: 'Neculai', role: 'soldier' }]);
    expect(rows[3]?.first).toBe(nameTokens('Neculai').join(' '));
    expect(rows[3]?.last).toBe('');
    expect(rows[1]).toBeUndefined();
    expect(rows[2]).toBeUndefined();
    expect(rows[4]).toBeUndefined();
    expect(rows[5]).toBeUndefined();
  });

  it('projects Query1 combined names: excludes group rows while retaining named soldiers with Grad=Necunoscut', () => {
    const spec = specFor('lista-militarilor-romani-cimitirul-eroilor-ghencea-bucuresti.xls');
    const xls = buildXlsBuffer('Query1', [
      [0, ['ID', 'Nume Prenume', 'Grad']],
      [1, [1, '502 ostaşi necunoscuţi ', 'Soldat']],
      [2, [2, 'Achim I. Nicolae', 'Soldat']],
      [3, [977, 'Gor.. Necunoscut', 'Soldat']],
      [4, [1140, 'Kratoviu Anton', 'Necunoscut']],
      [5, [1141, 'Necunoscut Necunoscut', 'Soldat']],
    ]);

    const rows = [...projectRomaniaWorkbook(readXlsSheets(xls, spec.name), spec)];
    const accepted = rows.filter((r): r is NonNullable<typeof r> => r !== undefined);
    expect(accepted).toHaveLength(3);
    expect(accepted[0]).toMatchObject({
      first: nameTokens('I. Nicolae').join(' '),
      last: nameTokens('Achim').join(' '),
      record: {
        persons: [{ name: 'Achim I. Nicolae', role: 'soldier' }],
        event_place: 'Cimitirul Ghencea, București',
        details: { list: spec.list, license: RO_WAR_DEAD_LICENSE, rank: 'Soldat' },
      },
    });
    expect(accepted[1]?.record.persons).toEqual([{ name: 'Gor..', role: 'soldier' }]);
    expect(accepted[1]?.first).toBe('');
    expect(accepted[1]?.last).toBe(nameTokens('Gor').join(' '));
    expect(accepted[2]?.record).toMatchObject({
      persons: [{ name: 'Kratoviu Anton', role: 'soldier' }],
      details: { rank: 'Necunoscut' },
    });
  });

  it('projects Lista eroi (Țiganca) with formula row numbers, Excel serial dates, and combined birth date/place', () => {
    const spec = specFor('lista-morti-tiganca.xls');
    const xls = buildXlsBuffer('Lista eroi', [
      [
        0,
        [
          '  nr. ',
          '         numele',
          '    prenumele',
          '  gradul',
          ' ctg-ul',
          '    unitatea',
          '              data şi locul naşterii',
          'data morţii',
        ],
      ],
      [
        1,
        [
          1,
          'Alexa',
          'Dumitru Ioan',
          'cap.',
          '1929',
          'R. 24. I.',
          '19.02.1907, Tăcuta, Vaslui',
          '06.07.1941',
        ],
      ],
      [
        2,
        [
          { kind: 'formula_num', value: 2 },
          'Anghel',
          'Gheorghe',
          'cap.',
          1932,
          'R. 24. I.',
          { kind: 'date', serial: 3868 }, // 1910-08-03
          { kind: 'date', serial: 15165 }, // 1941-07-08
        ],
      ],
      [
        3,
        [
          { kind: 'formula_num', value: 3 },
          'Popa',
          'Vasile',
          'sold.',
          '1941',
          'R. 12 I.',
          'Barcea, Galaţi',
          '09.07.1041',
        ],
      ],
    ]);

    const accepted = [...projectRomaniaWorkbook(readXlsSheets(xls, spec.name), spec)].filter(
      (r): r is NonNullable<typeof r> => r !== undefined,
    );
    expect(accepted).toHaveLength(3);
    expect(accepted[0]?.record).toMatchObject({
      persons: [{ name: 'Dumitru Ioan Alexa', role: 'soldier' }],
      event_date: { raw: '06.07.1941', year: 1941, month: 7, day: 6 },
      event_place: 'Țiganca, Republica Moldova',
      details: {
        list: spec.list,
        license: RO_WAR_DEAD_LICENSE,
        contingent: '1929',
        unit: 'R. 24. I.',
        birth_date: { raw: '19.02.1907', year: 1907, month: 2, day: 19 },
        birth_place: 'Tăcuta, Vaslui',
      },
    });
    expect(accepted[1]?.record).toMatchObject({
      event_date: { raw: '1941-07-08', year: 1941, month: 7, day: 8 },
      details: {
        birth_date: { raw: '1910-08-03', year: 1910, month: 8, day: 3 },
      },
    });
    expect(accepted[2]?.record).toMatchObject({
      event_date: { raw: '09.07.1041' },
      details: { birth_place: 'Barcea, Galaţi' },
    });
    expect(accepted[2]?.record.event_date?.year).toBeUndefined();
  });

  it('projects Karaganda multi-row continuations, wrapped names, repeated shifted (+1) county blocks, and 1949 POW deaths', () => {
    const spec = specFor('lista-morti-lagar-karaganda.xls');
    const xls = buildXlsBuffer('Foaie1', [
      [
        0,
        [
          'Nr. ',
          'Nume ',
          'Anul şi locul naşterii  ',
          'Judeţ ',
          'Adresa anterioară capturării ',
          'Grad şi funcţie ',
          'Data şi locul când a fost luat prizonier ',
          'Evidenţa transferărilor',
          'Data decesului Locul unde este îngropat',
        ],
      ],
      [1, ['Crt ']],
      [2, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
      // Soldier 1: 3-row continuation with Excel serial death date 16448 (1945-01-11) + county deduplication
      [
        3,
        [
          1,
          'Gavriş Nicolae Ion',
          1909,
          'Alba ',
          'sat Metam,',
          'soldat puşcaş',
          'or. Piatra Neamţ',
          '28.11.44 lagăr 64',
          { kind: 'date', serial: 16448 },
        ],
      ],
      [4, ['', '', 'sat Metam,', '', ' jud. Alba Iulia', '', '', '', 'sector 11']],
      [5, ['', '', 'jud. Alba ']],
      // Soldier 2: wrapped surname + given name across 2 rows
      [
        6,
        [
          22,
          'Mocanu',
          1915,
          'Bacău',
          'com Tîrşona,',
          'soldat',
          'sat Arzoreşti',
          '1941-09-08',
          '07.06.42,',
        ],
      ],
      [
        7,
        [
          '',
          'Toader Constantin',
          'com. Tîrşona,',
          '',
          'jud. Bacău',
          '',
          '',
          ' lagăr temporar',
          'sector 1',
        ],
      ],
      // County banner + shifted (+1 column) repeated Argeș block!
      [10, ['', '', '', 'Născuţi în judeţul Argeş']],
      [
        11,
        [
          '',
          'Nr. ',
          'Nume ',
          'Anul şi locul naşterii ',
          'Judeţ ',
          'Adresa anterioară capturării ',
          'Grad şi funcţie ',
          'Data şi locul când a fost luat prizonier ',
          'Evidenţa transferărilor ',
          'Data decesului',
        ],
      ],
      [12, ['', 'Crt ', '', '', '', '', '', '', '', 'Locul unde este îngropat']],
      [13, ['', 1, 2, 3, 4, 5, 6, 7, 8, 9]],
      // Soldier 3 (shifted +1): 1947 death + capture date/place + grave coordinates
      [
        14,
        [
          '',
          3,
          'Niţulescu Gheorghe Radu',
          1913,
          'Argeş',
          'sat Teiu,',
          'soldat puşcaş',
          '20.08.44,',
          '-',
          { kind: 'date', serial: 17278 }, // 1947-04-21
        ],
      ],
      [15, ['', '', '', 'sat Teiu,', '', 'jud. Argeş,', '', 'or. Iaşi', '', 'sector 1,']],
      [16, ['', '', '', 'jud. Argeş', '', '', '', '', '', 'mormânt 21']],
      // Soldier 4 (shifted +1): malformed death date "01.076.42," must stay in event_date.raw, NOT leak into grave!
      [
        17,
        [
          '',
          6,
          'Tudor Ilie Nicolae',
          1919,
          'Argeş',
          '-',
          'soldat',
          'sat Conti',
          '08.09.41,',
          '01.076.42,',
        ],
      ],
      [18, ['', '', '', 'sat Cotisla,', '', '', '', '', 'lagăr temporar', 'sector 1']],
      // Return to shift=0 + 1949 POW death
      [
        20,
        [
          'Nr. Crt.',
          'Nume ',
          'Anul şi locul naşterii ',
          'Judeţ ',
          'Adresa anterioară capturării ',
          'Grad şi funcţie ',
          'Data şi locul când a fost luat prizonier ',
          'Evidenţa transferărilor ',
          'Data decesului',
        ],
      ],
      [21, [1, 2, 3, 4, 5, 6, 7, 8, 9]],
      [
        22,
        [
          4,
          'Aruşti Ion Gheorghe',
          1912,
          'Iaşi',
          'sat Harleşti,',
          'soldat infanterie mecanizată',
          '21.01.44,',
          '28.11.44,',
          '06.04.49, sector 5, mormânt 22',
        ],
      ],
    ]);

    const accepted = [...projectRomaniaWorkbook(readXlsSheets(xls, spec.name), spec)].filter(
      (r): r is NonNullable<typeof r> => r !== undefined,
    );
    expect(accepted).toHaveLength(5);
    for (const row of accepted) expect(recordSchema.safeParse(row.record).success).toBe(true);

    expect(accepted[0]?.record).toEqual({
      record_type: 'military death',
      persons: [{ name: 'Gavriş Nicolae Ion', role: 'soldier' }],
      event_date: { raw: '1945-01-11', year: 1945, month: 1, day: 11 },
      event_place: 'Karaganda, Kazahstan',
      details: {
        list: spec.list,
        license: RO_WAR_DEAD_LICENSE,
        rank: 'soldat puşcaş',
        birth_date: { raw: '1909', year: 1909 },
        birth_place: 'sat Metam, jud. Alba',
        address: 'sat Metam, jud. Alba Iulia',
        captured: { place: 'or. Piatra Neamţ' },
        transfers: '28.11.44 lagăr 64',
        grave: 'sector 11',
      },
    });
    expect(accepted[1]?.record.persons).toEqual([
      { name: 'Mocanu Toader Constantin', role: 'soldier' },
    ]);
    expect(accepted[2]?.record).toMatchObject({
      persons: [{ name: 'Niţulescu Gheorghe Radu', role: 'soldier' }],
      event_date: { raw: '1947-04-21', year: 1947, month: 4, day: 21 },
      details: {
        captured: {
          date: { raw: '20.08.44', year: 1944, month: 8, day: 20 },
          place: 'or. Iaşi',
        },
        grave: 'sector 1, mormânt 21',
      },
    });
    expect(accepted[3]?.record).toMatchObject({
      event_date: { raw: '01.076.42' },
      details: { grave: 'sector 1' },
    });
    expect(accepted[3]?.record.event_date?.year).toBeUndefined();
    expect(accepted[4]?.record).toMatchObject({
      event_date: { raw: '06.04.49', year: 1949, month: 4, day: 6 },
      details: { grave: 'sector 5, mormânt 22' },
    });
  });

  it('projects 1877 War of Independence unit banners, Grafenwöhr given-first names, Pro Patria WWII column, and Rossoșka reburial year', () => {
    // 1877 Independence War
    const spec1877 = specFor('lista-morti-razboi-1877.xls');
    const xls1877 = buildXlsBuffer('lista morti', [
      [
        3,
        [
          'NR. ORD.',
          'GRADUL',
          'NUMELE ŞI PRENUMELE',
          'LOCUL NAŞTERII ŞI VÂRSTA',
          '',
          '',
          '',
          'DATA ŞI LUPTA ÎN CARE AU CĂZUT',
        ],
      ],
      [
        4,
        [
          '',
          '',
          '',
          'DISTRICTUL',
          '',
          '',
          'COMUNA',
          'ANUL NAŞTERII',
          'ANUL',
          'LUNA',
          'DATA',
          'LUPTA (LOCUL)',
        ],
      ],
      [5, [1, 2, 3, 4, '', '', 5, 6, 7, 8, 9, 10]],
      [9, ['', '', '', 'BATALIONUL I DE VÂNĂTORI']],
      [
        11,
        [
          1,
          'Soldat',
          'Gheorghe Dinu',
          'Ilfov',
          '',
          '',
          'Afumaţi',
          1852,
          1877,
          'august',
          30,
          'La Griviţa',
        ],
      ],
      [12, [2, 'Soldat', '', 'Olt', '', '', 'Câmpu-Mare', '–', 1877, 'sept.', 6, 'La Griviţa']],
      [15, ['', '', '', 'REGIMENTUL I DE LINIE']],
      [
        16,
        [
          15,
          'Caporal',
          'Gaidea Micu',
          'Necunoscut fiind venit ca rezervist',
          '',
          '',
          '',
          'din alt corp',
          1877,
          'nov.',
          7,
          'La Rahova',
        ],
      ],
      [20, ['', 'TOTAL: 2111']],
    ]);
    const rows1877 = [
      ...projectRomaniaWorkbook(readXlsSheets(xls1877, spec1877.name), spec1877),
    ].filter((r): r is NonNullable<typeof r> => r !== undefined);
    expect(rows1877).toHaveLength(2);
    expect(rows1877[0]?.record).toMatchObject({
      persons: [{ name: 'Gheorghe Dinu', role: 'soldier' }],
      event_date: { raw: '30 august 1877', year: 1877, month: 8, day: 30 },
      event_place: 'La Griviţa',
      details: {
        list: spec1877.list,
        unit: 'BATALIONUL I DE VÂNĂTORI',
        birth_date: { raw: '1852', year: 1852 },
        birth_place: 'Afumaţi, Ilfov',
      },
    });
    expect(rows1877[1]?.record).toMatchObject({
      details: {
        unit: 'REGIMENTUL I DE LINIE',
        remarks: 'Necunoscut fiind venit ca rezervist, din alt corp',
      },
    });
    expect(rows1877[1]?.record.details.birth_place).toBeUndefined();

    // Grafenwöhr given-first ("PRENUME NUME")
    const specGraf = specFor('lista-prizonierilor-romani-grafenwohr-germania.xls');
    const xlsGraf = buildXlsBuffer('Sheet1', [
      [0, ['Lista eroilor romani, înhumaţi la Grafenwöhr, Germania']],
      [4, ['NR.', 'PRENUME NUME', 'UNITATEA']],
      [5, ['1.', 'ALEXANDRU BĂLAŞA', 'REG. 59 INF.']],
      [6, ['37.', 'NECUNOSCUT', '?']],
    ]);
    const rowsGraf = [
      ...projectRomaniaWorkbook(readXlsSheets(xlsGraf, specGraf.name), specGraf),
    ].filter((r): r is NonNullable<typeof r> => r !== undefined);
    expect(rowsGraf).toHaveLength(1);
    expect(rowsGraf[0]?.first).toBe(nameTokens('ALEXANDRU').join(' '));
    expect(rowsGraf[0]?.last).toBe(nameTokens('BĂLAŞA').join(' '));

    // Pro Patria WWI / shifted WWII flag + Rossoșka reburial year NOT misread as death year
    const specPro = specFor('lista-morti-cimitir-propatria.xls');
    const xlsPro = buildXlsBuffer('PRO_PATRIA', [
      [
        0,
        [
          'NR CRT',
          'NUME',
          'PRENUME',
          'GRAD',
          'PARCELA',
          'NR MORMÂNT',
          'DATA MORŢII',
          'PRIMUL RĂZBOI MONDIAL',
          'AL DOILEA RĂZBOI MONDIAL',
          'OBSERVAŢII',
        ],
      ],
      [1, [1, 'Funk', 'Hugo', 'Jag.', 'I', '1', '5.6.1917', '1']],
      [2, [411, 'Prange', 'Gregor', 'Gefr.', 'II', '23', '13.2.1941', '', '', '1']],
    ]);
    const rowsPro = [
      ...projectRomaniaWorkbook(readXlsSheets(xlsPro, specPro.name), specPro),
    ].filter((r): r is NonNullable<typeof r> => r !== undefined);
    expect(rowsPro[0]?.record.details.conflict).toBe('First World War');
    expect(rowsPro[1]?.record.details.conflict).toBe('Second World War');
    expect(rowsPro[1]?.record.details.remarks).toBeUndefined();

    const specRos = specFor('lista-morti-de-razboirossoskafederatia-rusa.xls');
    const xlsRos = buildXlsBuffer('Sheet1', [
      [0, ['Lista mortilor de război români centralizaţi la Rossoşka']],
      [5, ['Nr. crt', 'Grad', 'Nume', 'Prenume', 'Unitatea', 'Locul reînhumării', 'Anul']],
      [6, [1, 'soldat', 'Alradei', 'N. Ion', 'R 32 C', 'În Cimitirul german vechi', 1999]],
    ]);
    const rowsRos = [
      ...projectRomaniaWorkbook(readXlsSheets(xlsRos, specRos.name), specRos),
    ].filter((r): r is NonNullable<typeof r> => r !== undefined);
    expect(rowsRos[0]?.record.event_date).toBeUndefined();
    expect(rowsRos[0]?.record.event_place).toBe('Rossoșka, Volgograd, Federația Rusă');
    expect(rowsRos[0]?.record.details).toMatchObject({
      burial_place: 'În Cimitirul german vechi',
      reburial_year: '1999',
    });

    // Subheader ("crt") in Lerești + age in Tuchola + Zvolen typos + Bellu partial date
    const specLer = specFor(
      'lista-eroilor-romani-din-primul-razboi-mondial-inhumati-in-cimitirul-eroilor-din-leresti-jud.-ar.xls',
    );
    const xlsLer = buildXlsBuffer('Sheet1', [
      [0, ['Evidenţa nominală Lereşti']],
      [3, ['Nr. ', 'Gradul', 'Numele', 'Prenumele']],
      [4, ['crt']],
      [5, [1, 'sergent', 'Achim', 'Dumitru']],
    ]);
    const rowsLer = [...projectRomaniaWorkbook(readXlsSheets(xlsLer, specLer.name), specLer)];
    expect(rowsLer[0]).toBeUndefined();
    expect(rowsLer[1]?.record.persons).toEqual([{ name: 'Dumitru Achim', role: 'soldier' }]);

    const specTuc = specFor('lista-morti-lagar-tuchola.xls');
    const xlsTuc = buildXlsBuffer('Sheet1', [
      [0, ['Nr. crt.', 'Numele si Prenumele', 'Gradul', 'Unitatea militara', 'Observaţii']],
      [1, [1, 'Ababii Vasile', 'sold.', 'R. 86 I.', '38 de ani']],
      [2, [616, 'Erou necunsocut', 'sold.', 'R. 43 I.', '']],
    ]);
    const rowsTuc = [
      ...projectRomaniaWorkbook(readXlsSheets(xlsTuc, specTuc.name), specTuc),
    ].filter((r): r is NonNullable<typeof r> => r !== undefined);
    expect(rowsTuc).toHaveLength(1);
    expect(rowsTuc[0]?.record.details.age).toBe('38 de ani');
  });

  it('rejects layout signature drift, missing sheet, shifted header row, bad bytes, and bad MD5 with SourceIdentityError', async () => {
    const spec = specFor('2017eroi-romani-inhumati-judetul-is.xls');

    // Drifted column heading -> SHA-256 mismatch
    const drifted = buildXlsBuffer('Sheet1', [
      [0, ['Lista Iaşi']],
      [4, ['Nr. crt.', 'Gradul', 'Numele', 'Prenumele', 'Cimitirul']],
    ]);
    expect(
      xlsLayoutSignature('Sheet1', ['Nr. crt.', 'Gradul', 'Numele', 'Prenumele', 'Cimitirul']),
    ).not.toBe(spec.layoutSignature);
    expect(() => [...projectRomaniaWorkbook(readXlsSheets(drifted, spec.name), spec)]).toThrow(
      SourceIdentityError,
    );

    // Wrong sheet name
    const wrongSheet = buildXlsBuffer('Foaie2', [
      [4, ['Nr. crt.', 'Gradul', 'Numele', 'Prenumele', 'Locul mormântului']],
    ]);
    expect(() => [...projectRomaniaWorkbook(readXlsSheets(wrongSheet, spec.name), spec)]).toThrow(
      SourceIdentityError,
    );

    // Wrong header row index (r3 instead of expected r4)
    const wrongRow = buildXlsBuffer('Sheet1', [
      [0, ['Lista Iaşi']],
      [3, ['Nr. crt.', 'Gradul', 'Numele', 'Prenumele', 'Locul mormântului']],
    ]);
    expect(() => [...projectRomaniaWorkbook(readXlsSheets(wrongRow, spec.name), spec)]).toThrow(
      SourceIdentityError,
    );

    // Bad MD5 through readRomaniaFileRows
    const validXls = buildXlsBuffer('Sheet1', [
      [0, ['Lista Iaşi']],
      [4, ['Nr. crt.', 'Gradul', 'Numele', 'Prenumele', 'Locul mormântului']],
      [5, ['1.', 'sergent', 'Abălaru', 'Marin', 'Pe raza jud. Iaşi ']],
    ]);
    const badMd5File = {
      ...spec,
      bytes: validXls.length,
      md5: '0'.repeat(32),
    } as unknown as MirrorFile;
    await expect(async () => {
      for await (const _row of readRomaniaFileRows(badMd5File, asChunks(validXls), {
        auxiliaryFiles: [],
        cutoff: undefined,
        fileIndex: 0,
        kind: 'military death',
        signal: new AbortController().signal,
        store: {} as never,
      })) {
        // unreachable
      }
    }).rejects.toThrow(SourceIdentityError);
  });
});

// ---------------------------------------------------------------------------
// 4. End-to-end store, Wayback pacing/missing Content-Length, resume, and SQLite FTS search
// ---------------------------------------------------------------------------

describe('ro_war_dead end-to-end Wayback sync, SQLite store, FTS search, and formatData parity', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'genealogy-ro-test-'));
  });

  afterEach(async () => {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });

  it('syncs via pinned Wayback responses without Content-Length, indexes diacritics/places/years, supports pagination boundaries, and passes verifyStore', async () => {
    const iasiSpec = specFor('2017eroi-romani-inhumati-judetul-is.xls');
    const tigancaSpec = specFor('lista-morti-tiganca.xls');
    const karagandaSpec = specFor('lista-morti-lagar-karaganda.xls');

    const iasiBuf = buildXlsBuffer('Sheet1', [
      [0, ['Lista eroilor români din Primul Război Mondial, înhumaţi pe raza judeţului Iaşi']],
      [4, ['Nr. crt.', 'Gradul', 'Numele', 'Prenumele', 'Locul mormântului']],
      [5, ['1.\u00a0', 'sergent', 'Abălaru', 'Marin', 'Pe raza jud. Iaşi ']],
      [6, ['2.\u00a0', 'soldat', 'Ştefănescu', 'Gheorghe', 'Pe raza jud. Iaşi ']],
    ]);
    const tigancaBuf = buildXlsBuffer('Lista eroi', [
      [
        0,
        [
          '  nr. ',
          '         numele',
          '    prenumele',
          '  gradul',
          ' ctg-ul',
          '    unitatea',
          '              data şi locul naşterii',
          'data morţii',
        ],
      ],
      [
        1,
        [
          1,
          'Alexa',
          'Dumitru Ioan',
          'cap.',
          '1929',
          'R. 24. I.',
          '19.02.1907, Tăcuta, Vaslui',
          '06.07.1941',
        ],
      ],
      [
        2,
        [
          { kind: 'formula_num', value: 2 },
          'Ştefănescu',
          'Vasile',
          'sold.',
          1932,
          'R. 24. I.',
          { kind: 'date', serial: 3868 },
          { kind: 'date', serial: 15165 },
        ],
      ],
    ]);
    const karagandaBuf = buildXlsBuffer('Foaie1', [
      [
        0,
        [
          'Nr. ',
          'Nume ',
          'Anul şi locul naşterii  ',
          'Judeţ ',
          'Adresa anterioară capturării ',
          'Grad şi funcţie ',
          'Data şi locul când a fost luat prizonier ',
          'Evidenţa transferărilor',
          'Data decesului Locul unde este îngropat',
        ],
      ],
      [1, ['Crt ']],
      [2, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
      [
        3,
        [
          1,
          'Gavriş Nicolae Ion',
          1909,
          'Alba ',
          'sat Metam,',
          'soldat puşcaş',
          'or. Piatra Neamţ',
          '28.11.44 lagăr 64',
          { kind: 'date', serial: 16448 },
        ],
      ],
      [4, ['', '', 'sat Metam,', '', 'jud. Alba Iulia', '', '', '', 'sector 11']],
      [5, ['', '', 'jud. Alba']],
    ]);

    const files = [
      { ...iasiSpec, bytes: iasiBuf.length, md5: md5Hex(iasiBuf) },
      { ...tigancaSpec, bytes: tigancaBuf.length, md5: md5Hex(tigancaBuf) },
      { ...karagandaSpec, bytes: karagandaBuf.length, md5: md5Hex(karagandaBuf) },
    ] as unknown as MirrorFile[];

    const byUrl = new Map<string, Buffer>([
      [iasiSpec.item, iasiBuf],
      [tigancaSpec.item, tigancaBuf],
      [karagandaSpec.item, karagandaBuf],
    ]);

    // Serve chunked Wayback-like responses that intentionally OMIT Content-Length!
    const http = createFetchMock([
      {
        method: 'GET',
        match: (req) => byUrl.has(req.url),
        respond: (req) => {
          const payload = byUrl.get(req.url)!;
          return new Response(new Uint8Array(payload), {
            status: 200,
            headers: {
              'content-type': 'application/vnd.ms-excel',
              'x-archive-orig-last-modified': 'Fri, 01 Jun 2018 03:33:01 GMT',
            },
          });
        },
      },
    ]);

    http.install();
    const dbPath = join(dir, 'ro_war_dead.sqlite');
    const store = sourceStore(dbPath);
    try {
      const mirror = defineMirror({
        name: 'ro_war_dead',
        store,
        sync: createRomaniaWarDeadSync(files, { minGapMs: 0 }),
      });
      await mirror.runSync({ mode: 'init', signal: new AbortController().signal });
      const stats = verifiedFileStats((await store.readState()).checkpoint);
      expect(stats).toEqual([
        { input: 2, accepted: 2 },
        { input: 2, accepted: 2 },
        { input: 1, accepted: 1 },
      ]);
      await verifyStore(store, 'ro_war_dead', 5, true);
    } finally {
      await store.close();
      http.restore();
    }

    // Diacritic-insensitive Romanian search covering BOTH comma-below (ș/ț) and cedilla (ş/ţ) plus ă/â/î
    for (const querySurname of ['Stefanescu', 'Ștefănescu', 'Ştefănescu', 'STEFANESCU']) {
      const hit = executeSearchQuery({
        path: dbPath,
        match: `last_name : "${nameTokens(querySurname).join(' ')}"`,
        limit: 10,
        offset: 0,
      });
      expect(hit.total).toBe(2);
      expect(hit.rows).toHaveLength(2);
    }
    for (const queryPlace of ['Iasi', 'Iași', 'Iaşi', 'Tiganca', 'Țiganca', 'Ţiganca']) {
      const hit = executeSearchQuery({
        path: dbPath,
        match: `place : "${nameTokens(queryPlace).join(' ')}"`,
        limit: 10,
        offset: 0,
      });
      expect(hit.total).toBe(2);
    }
    expect(nameTokens('ăâîșțşţ')).toEqual(nameTokens('aaistst'));

    // Paging + offset past end boundaries
    const page1 = executeSearchQuery({
      path: dbPath,
      match: `last_name : "${nameTokens('Stefanescu').join(' ')}"`,
      limit: 1,
      offset: 0,
    });
    expect(page1.total).toBe(2);
    expect(page1.rows).toHaveLength(1);
    const pastEnd = executeSearchQuery({
      path: dbPath,
      match: `last_name : "${nameTokens('Stefanescu').join(' ')}"`,
      limit: 10,
      offset: 5,
    });
    expect(pastEnd.total).toBe(2);
    expect(pastEnd.rows).toEqual([]);

    // Empty result boundary
    const empty = executeSearchQuery({
      path: dbPath,
      match: `last_name : "${nameTokens('Nonexistent').join(' ')}"`,
      limit: 10,
      offset: 0,
    });
    expect(empty).toEqual({ total: 0, rows: [] });

    // Multi-place ("Tăcuta, Vaslui") + birth_year_from/to + death year_from/to + Romanian diacritics
    const birthAndPlace = executeSearchQuery({
      path: dbPath,
      match: [
        `last_name : "${nameTokens('Alexa').join(' ')}"`,
        `place : "${nameTokens('Tacuta').join(' ')}"`,
        `place : "${nameTokens('Vaslui').join(' ')}"`,
      ].join(' AND '),
      yearFrom: 1941,
      yearTo: 1941,
      birthYearFrom: 1907,
      birthYearTo: 1907,
      limit: 10,
      offset: 0,
    });
    expect(birthAndPlace.total).toBe(1);
    const parsedRecord = recordSchema.parse(JSON.parse(birthAndPlace.rows[0]!.body));
    expect(parsedRecord.details.list).toBe(tigancaSpec.list);
    expect(parsedRecord.details.license).toBe(RO_WAR_DEAD_LICENSE);

    // Karaganda diacritic-insensitive surname + patronymic/given + place ("Piatra Neamt") + birth year 1909 + death year 1945
    const karagandaHit = executeSearchQuery({
      path: dbPath,
      match: [
        `last_name : "${nameTokens('Gavris').join(' ')}"`,
        `first_name : "${nameTokens('Ion').join(' ')}"`,
        `place : "${nameTokens('Piatra Neamt').join(' ')}"`,
      ].join(' AND '),
      yearFrom: 1945,
      yearTo: 1945,
      birthYearFrom: 1909,
      birthYearTo: 1909,
      limit: 10,
      offset: 0,
    });
    expect(karagandaHit.total).toBe(1);

    // formatData parity: structuredContent JSON and content[] text carry identical list & license fields
    const page = {
      source: 'ro_war_dead',
      total: 1,
      offset: 0,
      limit: 10,
      has_more: false,
      records: [parsedRecord],
    };
    const blocks = formatData(page);
    expect(blocks[0]?.text).toContain(tigancaSpec.list);
    expect(blocks[0]?.text).toContain(RO_WAR_DEAD_LICENSE);
    expect(blocks[0]?.text).toContain('Dumitru Ioan Alexa');
  });

  it('enforces sequential >= 2.5s pacing via roWarDeadHook.createSync using fake timers (no wall-clock sleeps)', async () => {
    vi.useFakeTimers();
    const specA = specFor('2018sbboitaeroi-romani.xls');
    const specB = specFor('2017cjcluj-napoca.xls');
    const bufA = buildXlsBuffer('Sheet1', [
      [0, ['Evidenţa Boiţa']],
      [3, ['Nr. crt.', 'Gradul', 'Numele', 'Prenumele', 'Locul mormântului']],
      [4, ['1.', 'Soldat', 'Biborac', 'Dumitru', 'Boiţa (România)']],
    ]);
    const bufB = buildXlsBuffer('Sheet1', [
      [0, ['Evidenţa Cluj-Napoca']],
      [3, ['Nr. Crt.', 'Gradul', 'Numele', 'Prenumele']],
      [4, ['1.', 'soldat', 'Anton', 'Gheorghe']],
    ]);
    const files = [
      { ...specA, bytes: bufA.length, md5: md5Hex(bufA) },
      { ...specB, bytes: bufB.length, md5: md5Hex(bufB) },
    ] as unknown as MirrorFile[];
    const payloads = new Map([
      [specA.item, bufA],
      [specB.item, bufB],
    ]);

    const requestTimestamps: number[] = [];
    const http = createFetchMock([
      {
        method: 'GET',
        match: (req) => payloads.has(req.url),
        respond: (req) => {
          requestTimestamps.push(Date.now());
          return new Response(new Uint8Array(payloads.get(req.url)!), { status: 200 });
        },
      },
    ]);

    http.install();
    try {
      const sync = roWarDeadHook.createSync!({
        auxiliaryFiles: [],
        cutoff: undefined,
        descriptor: roWarDeadSource,
        files,
        store: {} as never,
      });
      const pages: unknown[] = [];
      const runPromise = (async () => {
        for await (const page of sync({
          mode: 'init',
          cursor: undefined,
          checkpoint: undefined,
          signal: new AbortController().signal,
        })) {
          pages.push(page);
        }
      })();

      await vi.advanceTimersByTimeAsync(RO_WAYBACK_MIN_GAP_MS * 3);
      await runPromise;

      expect(pages).toHaveLength(2);
      expect(requestTimestamps).toHaveLength(2);
      expect(requestTimestamps[1]! - requestTimestamps[0]!).toBeGreaterThanOrEqual(
        RO_WAYBACK_MIN_GAP_MS,
      );
    } finally {
      http.restore();
    }
  });

  it('resumes cleanly from a mid-run cursor/checkpoint and rejects out-of-range resume cursors', async () => {
    const specA = specFor('2018sbboitaeroi-romani.xls');
    const specB = specFor('2017cjcluj-napoca.xls');
    const bufA = buildXlsBuffer('Sheet1', [
      [0, ['Evidenţa Boiţa']],
      [3, ['Nr. crt.', 'Gradul', 'Numele', 'Prenumele', 'Locul mormântului']],
      [4, ['1.', 'Soldat', 'Biborac', 'Dumitru', 'Boiţa (România)']],
    ]);
    const bufB = buildXlsBuffer('Sheet1', [
      [0, ['Evidenţa Cluj-Napoca']],
      [3, ['Nr. Crt.', 'Gradul', 'Numele', 'Prenumele']],
      [4, ['1.', 'soldat', 'Anton', 'Gheorghe']],
      [5, ['2.', 'soldat', 'Boiangiu', 'Gheorghe']],
    ]);
    const files = [
      { ...specA, bytes: bufA.length, md5: md5Hex(bufA) },
      { ...specB, bytes: bufB.length, md5: md5Hex(bufB) },
    ] as unknown as MirrorFile[];

    const http = createFetchMock([
      {
        method: 'GET',
        match: specB.item,
        respond: new Response(new Uint8Array(bufB), { status: 200 }),
      },
    ]);
    http.install();
    try {
      const sync = createRomaniaWarDeadSync(files, { minGapMs: 0 });
      const resumedPages = [];
      for await (const page of sync({
        mode: 'init',
        cursor: JSON.stringify({ file: 1, ordinal: 1, accepted: 1 }),
        checkpoint: '01/[{"input":1,"accepted":1}]',
        signal: new AbortController().signal,
      })) {
        resumedPages.push(page);
      }
      // File 0 was never re-downloaded; file 1 skipped ordinal 1 and emitted only ordinal 2.
      expect(http.calls).toHaveLength(1);
      expect(http.calls[0]?.request.url).toBe(specB.item);
      expect(resumedPages).toHaveLength(1);
      expect(resumedPages[0]?.records).toHaveLength(1);
      expect(verifiedFileStats(resumedPages[0]?.checkpoint)).toEqual([
        { input: 1, accepted: 1 },
        { input: 2, accepted: 2 },
      ]);

      // Out-of-range resume cursor throws SourceIdentityError before fetching.
      await expect(async () => {
        for await (const _page of sync({
          mode: 'init',
          cursor: JSON.stringify({ file: 5, ordinal: 0, accepted: 0 }),
          checkpoint: '01/[{"input":1,"accepted":1}]',
          signal: new AbortController().signal,
        })) {
          // unreachable
        }
      }).rejects.toThrow(SourceIdentityError);
    } finally {
      http.restore();
    }
  });
});
