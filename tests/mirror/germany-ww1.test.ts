/**
 * @fileoverview Unit, ZIP-sync, SQLite FTS query, and identity-drift tests for `de_ww1_casualties`.
 * @module tests/mirror/germany-ww1
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { defineMirror } from '@cyanheads/mcp-ts-core/mirror';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type GenealogyRecord,
  recordPageSchema,
  recordSchema,
} from '../../src/services/genealogy/records.js';
import { formatData } from '../../src/services/genealogy/tool-fields.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import {
  deWw1Dialects,
  deWw1Files,
  deWw1Hook,
  deWw1Layouts,
  deWw1Reader,
  deWw1Source,
  deWw1Traits,
  parseWw1BirthDate,
  parseWw1PublicationDate,
  parseWw1ScanUrl,
  projectWw1Row,
} from '../../src/services/mirror/germany/ww1-casualties.js';
import { executeSearchQuery } from '../../src/services/mirror/mirror-query-worker.js';
import { searchMirror } from '../../src/services/mirror/mirror-service.js';
import {
  nameIndexVersion,
  policyVersion,
  schemaVersion,
} from '../../src/services/mirror/mirror-snapshot.js';
import { filePage, type MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { sourceStore, verifyStore } from '../../src/services/mirror/mirror-store.js';
import {
  formatFileCheckpoint,
  mirrorSync,
  verifiedFileStats,
} from '../../src/services/mirror/mirror-sync.js';
import { nameTokens } from '../../src/services/mirror/name-tokens.js';
import { publisherFileUrl } from '../../src/services/mirror/publisher-files.js';
import { zip } from './archive-fixture.js';
import { words } from './row-fixture.js';

const pagesHeader = ['name', 'number', 'url', 'Ausgabe', 'Datum', 'width', 'height', 'uuid'];
const entriesHeader = [
  'page',
  'lastname',
  'firstname',
  'Ausgabe',
  'Datum',
  'Ort',
  'Liste',
  'Reg. o.ä.',
  'Status',
  'GOV-Id',
  'Dienstgrad',
  'Bemerk.',
  'Geburtsdatum',
  'x',
  'y',
  'id',
  'uuid',
];

const tsv = (header: readonly string[], rows: readonly (readonly string[])[]) =>
  Buffer.from(`${[header, ...rows].map((row) => row.join('\t')).join('\n')}\n`, 'utf8');

function buildFixtureZip(
  pagesRows: readonly (readonly string[])[],
  entriesRows: readonly (readonly string[])[],
  options?: {
    entriesHeaderOverride?: readonly string[];
    omitEntries?: boolean;
    omitPages?: boolean;
    pagesHeaderOverride?: readonly string[];
  },
): Buffer {
  const members: Record<string, Uint8Array> = {
    'datapackage.json': Buffer.from('{"name":"eingabe-verlustlisten"}', 'utf8'),
  };
  if (!options?.omitPages) {
    members['eingabe-verlustlisten-pages.csv'] = tsv(
      options?.pagesHeaderOverride ?? pagesHeader,
      pagesRows,
    );
  }
  if (!options?.omitEntries) {
    members['eingabe-verlustlisten.csv'] = tsv(
      options?.entriesHeaderOverride ?? entriesHeader,
      entriesRows,
    );
  }
  return zip(members);
}

function asMirrorFile(archive: Buffer): MirrorFile {
  const base = deWw1Files[0];
  if (!base) throw new Error('Expected deWw1Files entry.');
  return {
    ...base,
    bytes: archive.length,
    md5: createHash('md5').update(archive).digest('hex'),
  } as unknown as MirrorFile;
}

const ftsTerm = (field: 'first_name' | 'last_name' | 'place', text: string) =>
  nameTokens(text)
    .map((token) => `${field} : "${token}"`)
    .join(' AND ');

const ftsPlacePhrase = (text: string) => `place : "${nameTokens(text).join(' ')}"`;

/** Realistic pages rows derived from `eingabe-verlustlisten-pages.csv` (`.jpeg`, `.jpg`, `.png`). */
const fixturePagesRows: readonly (readonly string[])[] = [
  [
    '1',
    '1',
    'https://files.genealogy.net/verlustlisten/00001.jpeg',
    '1',
    'null',
    '1463',
    '2336',
    '7c9f4bc2-728c-11ef-b615-0242ac104001',
  ],
  [
    '122',
    '122',
    'https://files.genealogy.net/verlustlisten/leer.png',
    '',
    'null',
    '1500',
    '2300',
    '7c9f5e49-728c-11ef-b615-0242ac104001',
  ],
  [
    '15000',
    '15000',
    'https://files.genealogy.net/verlustlisten/15000.jpg',
    '1170',
    '1916-09-22',
    '1600',
    '2400',
    '7c9f5f09-728c-11ef-b615-0242ac104001',
  ],
  [
    '20250',
    '20250',
    'https://files.genealogy.net/verlustlisten/20250.png',
    '1620',
    '1917-08-26',
    '1600',
    '2400',
    '7c9f5fa3-728c-11ef-b615-0242ac104001',
  ],
  [
    '29000',
    '29000',
    'https://files.genealogy.net/verlustlisten/29000.jpeg',
    '2400',
    '1919-06-10',
    '1600',
    '2400',
    '7c9f6010-728c-11ef-b615-0242ac104001',
  ],
  // Invalid scan URL must be ignored rather than emitted.
  [
    '99998',
    '99998',
    'https://evil.example/verlustlisten/99998.jpg',
    '2500',
    '1919-10-14',
    '1600',
    '2400',
    '7c9f6092-728c-11ef-b615-0242ac104001',
  ],
];

/** Realistic casualty rows combining captured Ausgabe 1 rows and 1916–1919 edge cases. */
const fixtureEntriesRows: readonly (readonly string[])[] = [
  // Row 1: real captured Ausgabe 1 sparse row (no firstname, Datum, Ort, Geburtsdatum)
  [
    '1',
    'Grabowski',
    '',
    '1',
    '',
    '',
    'Preußen 1',
    'Infanterie-Regiment 18',
    'tot',
    '',
    '',
    '',
    '',
    '27',
    '294',
    '143',
    '75a19f73-6072-11ef-b615-0242ac104001',
  ],
  // Row 2: real captured Ausgabe 1 row with `ß` surname
  [
    '1',
    'Haß',
    '',
    '1',
    '',
    '',
    'Preußen 1',
    'Infanterie-Regiment 59',
    'verwundet ',
    '',
    '',
    '',
    '',
    '34',
    '516',
    '4760',
    '79d8919e-6072-11ef-b615-0242ac104001',
  ],
  // Row 3: real captured Ausgabe 1 row with firstname + umlaut
  [
    '1',
    'Gebhardt',
    'Paul',
    '1',
    '',
    '',
    'Preußen 1',
    'Infanterie-Regiment 63',
    'verwundet',
    '',
    '',
    '',
    '',
    '33',
    '643',
    '4774',
    '79d8a86a-6072-11ef-b615-0242ac104001',
  ],
  // Row 4: real captured Ausgabe 1 inverted nobility surname
  [
    '1',
    'Puttkamer, von',
    '',
    '1',
    '',
    '',
    'Preußen 2',
    'Füsilier-Regiment 35',
    'tot ',
    '',
    '',
    '',
    '',
    '491',
    '1394',
    '4814',
    '79d8dac6-6072-11ef-b615-0242ac104001',
  ],
  // Row 5: literal `"` in unit (`S.M.S. "Magdeburg"`) and leading `"` in Ort, 2-digit >=40 birth year (1887), captured, Bemerk. "on "
  [
    '15000',
    'Müller {korr.: Möller}',
    'Öter {korr.: Peter}',
    '1170',
    '1916-09-22',
    '"Kiel"',
    'Marine 80',
    'S.M.S. "Magdeburg"',
    'gefangen',
    'object_294534',
    'Vizefeldwebel ',
    'on ',
    '25.11.87',
    '120',
    '810',
    '500001',
    '11111111-6072-11ef-b615-0242ac104001',
  ],
  // Row 6: 2-digit <=05 birth year (1901), `xx - nicht in der Auswahl ` rank dropped, Bemerk. "ja", Groß Lindenau Ort
  [
    '20250',
    'Schütze',
    'Karl',
    '1620',
    '1917-08-26',
    'Groß Lindenau, Königsberg',
    'Preußen 900',
    'Infanterie-Regiment 41',
    'vermisst ',
    'object_362722',
    'xx - nicht in der Auswahl ',
    'ja',
    '14.5.01',
    '210',
    '920',
    '500002',
    '22222222-6072-11ef-b615-0242ac104001',
  ],
  // Row 7: yearless birth date `14.5.` (1917), returned (`zurückgekehrt`), 4-digit test in row 8, missing scan page
  [
    '20250',
    'Becker',
    'Heinrich',
    '1620',
    '1917-08-26',
    'Sennheim',
    'Preußen 900',
    'Reserve-Infanterie-Regiment 12',
    'zurückgekehrt',
    '',
    'Gefr.',
    'VL 1173',
    '14.5.',
    '212',
    '950',
    '500003',
    '33333333-6072-11ef-b615-0242ac104001',
  ],
  // Row 8: 4-digit birth date (1890), ambiguous/malformed checked in row 9, page 29000 (.jpeg)
  [
    '29000',
    'Weber',
    'Friedrich',
    '2400',
    '1919-06-10',
    'Ü{.}tnitz {korr.: Ültnitz}',
    'Bayern 410',
    'Infanterie-Leib-Regiment',
    'zurückgekehrt',
    'object_111111',
    'Leutnant',
    '',
    '26.12.1890',
    '300',
    '400',
    '500004',
    '44444444-6072-11ef-b615-0242ac104001',
  ],
  // Row 9: ambiguous 2-digit year `15.5.25` (06..39 -> raw only) + invalid scan URL page 99998 (omits url)
  [
    '99998',
    'Weber',
    'Ernst',
    '2500',
    '1919-10-14',
    'Berlin',
    'Preußen 1550',
    '',
    'vermisstobject_188905',
    '',
    'Musketier',
    '',
    '15.5.25',
    '310',
    '410',
    '500005',
    '55555555-6072-11ef-b615-0242ac104001',
  ],
  // Row 10: DROPPED — CompGen undeletable duplicate in Dienstgrad
  [
    '15000',
    'DupRankMarker',
    'Hans',
    '1170',
    '1916-09-22',
    'Berlin',
    'Preußen 641',
    '',
    'tot',
    '',
    'nicht löschbare Dublette',
    '',
    '12.2.89',
    '999',
    '999',
    '500006',
    '66666666-6072-11ef-b615-0242ac104001',
  ],
  // Row 11: DROPPED — CompGen undeletable duplicate in Bemerk.
  [
    '15000',
    'DupRemarkMarker',
    'Otto',
    '1170',
    '1916-09-22',
    'Berlin',
    'Preußen 641',
    '',
    'tot',
    '',
    'Gefr.',
    'Ehem. Doublette, nicht löschbar!',
    '12.2.89',
    '998',
    '998',
    '500007',
    '77777777-6072-11ef-b615-0242ac104001',
  ],
  // Row 12: DROPPED — unnamed row (punctuation-only names)
  [
    '1',
    '-',
    '?',
    '1',
    '',
    'Sennheim',
    'Preußen 1',
    'Infanterie-Regiment 18',
    'tot',
    '',
    '',
    '',
    '',
    '10',
    '10',
    '500008',
    '88888888-6072-11ef-b615-0242ac104001',
  ],
];

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('de_ww1_casualties metadata and layout signatures', () => {
  it('declares verified source descriptor, Zenodo archive metadata, traits, and layout SHA-256s', () => {
    expect(deWw1Source).toMatchObject({
      id: 'de_ww1_casualties',
      access: 'mirror',
      country: ['DE'],
      kind: 'casualty list',
      publisher: 'CompGen (Verein für Computergenealogie)',
      url: 'https://zenodo.org/records/18330751',
      metadata_url: 'https://zenodo.org/api/records/18330751',
      year_from: 1914,
      year_to: 1919,
      searchable_year_from: 1914,
      searchable_year_to: 1919,
      source_rows: 8_551_758,
      count_date: '2026-01-21',
      as_of: '2026-01-21',
      filters: [
        'first_name',
        'last_name',
        'year_from',
        'year_to',
        'birth_year_from',
        'birth_year_to',
        'place',
      ],
    });
    expect(deWw1Source.place_filter).toContain('Ort');
    expect(deWw1Source.description).toContain('CompGen');
    expect(deWw1Source.description).toContain('CC0 1.0');

    expect(deWw1Traits).toEqual({
      pageLimit: 800,
      group: 'military',
      window: 'lifetime',
      historical: false,
      sparseBirthYears: true,
    });

    expect(deWw1Files).toHaveLength(1);
    const [file] = deWw1Files;
    expect(file).toEqual({
      source: 'de_ww1_casualties',
      item: 'https://zenodo.org/records/18330751/files/',
      page: 'https://zenodo.org/records/18330751',
      name: 'Verlustlisten_1WK_Deutschland.zip',
      date: '2026-01-21',
      bytes: 311_841_722,
      md5: '55b4797eabbeb1478d694fb52517487b',
      layout: 'de_ww1_casualties',
      members: ['eingabe-verlustlisten-pages.csv', 'eingabe-verlustlisten.csv'],
    });
    expect(publisherFileUrl(file!).href).toBe(
      'https://zenodo.org/records/18330751/files/Verlustlisten_1WK_Deutschland.zip',
    );
    expect(filePage(file!)).toBe('https://zenodo.org/records/18330751');

    // Verify exact SHA-256 signatures against decoded UTF-8 header arrays.
    expect(deWw1Layouts.de_ww1_pages).toBe(
      createHash('sha256').update(JSON.stringify(pagesHeader)).digest('hex'),
    );
    expect(deWw1Layouts.de_ww1_casualties).toBe(
      createHash('sha256').update(JSON.stringify(entriesHeader)).digest('hex'),
    );
    expect(deWw1Dialects.de_ww1_casualties).toEqual({
      delimiter: '\t',
      encoding: 'utf8',
      quote: null,
    });
    expect(deWw1Dialects.de_ww1_pages).toEqual({
      delimiter: '\t',
      encoding: 'utf8',
      quote: null,
    });
    expect(deWw1Reader.columns.has('Reg. o.ä.')).toBe(true);
    expect(deWw1Reader.columns.has('x')).toBe(false);
    expect(deWw1Reader.columns.has('y')).toBe(false);
    expect(deWw1Reader.columns.has('uuid')).toBe(false);
  });
});

describe('date and scan URL parsers', () => {
  it.each([
    ['28.6.74', { raw: '28.6.74', year: 1874, month: 6, day: 28 }],
    ['1.1.40', { raw: '1.1.40', year: 1840, month: 1, day: 1 }],
    ['31.12.99', { raw: '31.12.99', year: 1899, month: 12, day: 31 }],
    ['16.12.96 ', { raw: '16.12.96', year: 1896, month: 12, day: 16 }],
    ['15.3.00', { raw: '15.3.00', year: 1900, month: 3, day: 15 }],
    ['1.2.05', { raw: '1.2.05', year: 1905, month: 2, day: 1 }],
    ['29.2.04', { raw: '29.2.04', year: 1904, month: 2, day: 29 }],
    ['29.2.00', { raw: '29.2.00' }],
    ['15.5.06', { raw: '15.5.06' }],
    ['20.8.25', { raw: '20.8.25' }],
    ['31.12.39', { raw: '31.12.39' }],
    ['26.12.1890', { raw: '26.12.1890', year: 1890, month: 12, day: 26 }],
    ['17.6.1900', { raw: '17.6.1900', year: 1900, month: 6, day: 17 }],
    ['10.08.1878 ', { raw: '10.08.1878', year: 1878, month: 8, day: 10 }],
    ['26.12.1990', { raw: '26.12.1990' }],
    ['14.5.', { raw: '14.5.', month: 5, day: 14 }],
    ['21.03.', { raw: '21.03.', month: 3, day: 21 }],
    ['25.8. ', { raw: '25.8.', month: 8, day: 25 }],
    ['23.8', { raw: '23.8', month: 8, day: 23 }],
    ['29.2.', { raw: '29.2.', month: 2, day: 29 }],
    ['31.2.', { raw: '31.2.' }],
    ['31.2.87', { raw: '31.2.87' }],
    ['26.4.8', { raw: '26.4.8' }],
    ['ohne Angabe', { raw: 'ohne Angabe' }],
    ['object_362722', { raw: 'object_362722' }],
  ] as const)('parses Geburtsdatum %j as %j without fabricating years', (raw, expected) => {
    expect(parseWw1BirthDate(raw)).toEqual(expected);
  });

  it.each(['', '   ', '-', '?'])('treats blank/punctuation Geburtsdatum %j as absent', (raw) => {
    expect(parseWw1BirthDate(raw)).toBeUndefined();
  });

  it('parses publication Datum values and leaves undated Ausgaben empty', () => {
    expect(parseWw1PublicationDate('1914-09-11')).toEqual({
      raw: '1914-09-11',
      year: 1914,
      month: 9,
      day: 11,
    });
    expect(parseWw1PublicationDate('1919-10-14')).toEqual({
      raw: '1919-10-14',
      year: 1919,
      month: 10,
      day: 14,
    });
    expect(parseWw1PublicationDate('')).toBeUndefined();
    expect(parseWw1PublicationDate('null')).toBeUndefined();
    expect(parseWw1PublicationDate('1915-02-30')).toEqual({ raw: '1915-02-30' });
    expect(parseWw1PublicationDate('1899-01-01')).toEqual({ raw: '1899-01-01' });
  });

  it('validates CompGen scan URLs and rejects untrusted origins or non-image paths', () => {
    expect(parseWw1ScanUrl('https://files.genealogy.net/verlustlisten/00001.jpeg')).toBe(
      'https://files.genealogy.net/verlustlisten/00001.jpeg',
    );
    expect(parseWw1ScanUrl('https://files.genealogy.net/verlustlisten/15000.jpg')).toBe(
      'https://files.genealogy.net/verlustlisten/15000.jpg',
    );
    expect(parseWw1ScanUrl('https://files.genealogy.net/verlustlisten/leer.png')).toBe(
      'https://files.genealogy.net/verlustlisten/leer.png',
    );
    for (const bad of [
      '',
      'null',
      'http://files.genealogy.net/verlustlisten/00001.jpeg',
      'https://files.genealogy.net.evil.example/verlustlisten/00001.jpeg',
      'https://files.genealogy.net/verlustlisten/../secret.png',
      'https://files.genealogy.net/verlustlisten/00001.html',
      'https://files.genealogy.net/verlustlisten/00001.jpeg?token=1',
      'javascript:alert(1)',
    ]) {
      expect(parseWw1ScanUrl(bad), bad).toBeUndefined();
    }
  });
});

describe('projectWw1Row unit behavior', () => {
  it('projects a sparse captured Ausgabe 1 row without fabricating omitted fields', () => {
    const projected = projectWw1Row(
      {
        page: '1',
        lastname: 'Grabowski',
        firstname: '',
        Ausgabe: '1',
        Datum: '',
        Ort: '',
        Liste: 'Preußen 1',
        'Reg. o.ä.': 'Infanterie-Regiment 18',
        Status: 'tot',
        'GOV-Id': '',
        Dienstgrad: '',
        'Bemerk.': '',
        Geburtsdatum: '',
        id: '143',
      },
      new Map([['1', 'https://files.genealogy.net/verlustlisten/00001.jpeg']]),
    );
    expect(projected?.record).toEqual({
      record_type: 'casualty list',
      persons: [{ name: 'Grabowski', role: 'soldier' }],
      url: 'https://files.genealogy.net/verlustlisten/00001.jpeg',
      details: {
        status: 'dead',
        unit: 'Infanterie-Regiment 18',
        issue: '1',
        list: 'Preußen 1',
        page: '1',
        entry_id: '143',
      },
    });
    expect(recordSchema.parse(projected?.record)).toEqual(projected?.record);
    expect(projected?.record).not.toHaveProperty('event_date');
    expect(projected?.record).not.toHaveProperty('event_place');
    expect(projected?.record.details).not.toHaveProperty('date_refers_to');
    expect(projected?.record.details).not.toHaveProperty('birth_date');
    expect(projected?.first).toBe('');
    expect(words(projected?.last)).toBe('grabowski');
  });

  it.each([
    ['verwundet', 'wounded'],
    ['verwundet ', 'wounded'],
    ['tot', 'dead'],
    ['tot ', 'dead'],
    ['vermisst', 'missing'],
    ['vermisst ', 'missing'],
    ['vermißt', 'missing'],
    ['gefangen', 'captured'],
    ['zurückgekehrt', 'returned'],
    ['vermisstobject_188905', 'vermisstobject_188905'],
  ] as const)('maps Status %j to %j', (raw, expected) => {
    const projected = projectWw1Row({ lastname: 'Grabowski', Status: raw });
    expect(projected?.record.details.status).toBe(expected);
  });

  it('indexes both printed and {korr.: ...} corrected names/places without indexing korr', () => {
    const projected = projectWw1Row({
      firstname: 'Karl Öter {korr.: Peter} {korr.: Dieter}',
      lastname: 'von Müller {korr.: Möller}',
      Ort: 'Ü{.}tnitz {korr.: Ültnitz}',
    });
    expect(projected?.record.persons).toEqual([
      {
        name: 'Karl Öter {korr.: Peter} {korr.: Dieter} von Müller {korr.: Möller}',
        role: 'soldier',
      },
    ]);
    expect(projected?.record.event_place).toBe('Ü{.}tnitz {korr.: Ültnitz}');

    const firstWords = words(projected?.first).split(' ');
    expect(firstWords).toContain('karl');
    expect(firstWords).toContain('oter');
    expect(firstWords).toContain('peter');
    expect(firstWords).toContain('dieter');
    expect(firstWords).not.toContain('korr');

    const lastWords = words(projected?.last).split(' ');
    expect(lastWords).toContain('von');
    expect(lastWords).toContain('muller');
    expect(lastWords).toContain('moller');
    expect(lastWords).toContain('vonmuller');
    expect(lastWords).toContain('vonmoller');
    expect(lastWords).not.toContain('korr');

    const placeWords = words(projected?.place).split(' ');
    expect(placeWords).toContain('ultnitz');
    expect(placeWords).not.toContain('korr');

    // Mid-word correction `Mül{korr.: l}er` indexes both `muler` and `muller` without bare `l`.
    const midWord = projectWw1Row({ lastname: 'Mül{korr.: l}er' });
    const midWords = words(midWord?.last).split(' ');
    expect(midWords).toContain('muler');
    expect(midWords).toContain('muller');
    expect(midWords).not.toContain('l');
    expect(midWords).not.toContain('korr');
  });

  it('drops Dienstgrad placeholder and drops CompGen undeletable-duplicate rows', () => {
    const placeholder = projectWw1Row({
      lastname: 'Schütze',
      Dienstgrad: 'xx - nicht in der Auswahl ',
      'Bemerk.': 'on ',
    });
    expect(placeholder?.record.details).toEqual({ page_remarks: true });

    for (const fields of [
      { lastname: 'Grabowski', Dienstgrad: 'nicht löschbare Dublette' },
      { lastname: 'Grabowski', 'Bemerk.': 'nicht löschbare Dublette' },
      { lastname: 'Grabowski', 'Bemerk.': 'Ehem. Doublette, nicht löschbar!' },
      { lastname: 'nicht löschbare Dublette', firstname: '' },
      { lastname: 'Grabowski', Ort: 'nicht löschbare Dublette' },
      { lastname: 'Grabowski', 'Reg. o.ä.': 'nicht löschbare Dublette' },
    ]) {
      expect(projectWw1Row(fields), JSON.stringify(fields)).toBeUndefined();
    }
  });
});

describe('end-to-end ZIP sync, SQLite FTS search, formatting, and drift errors', () => {
  it('syncs a fixture ZIP through deWw1Hook into sourceStore and answers all FTS and date queries', async () => {
    const archive = buildFixtureZip(fixturePagesRows, fixtureEntriesRows);
    const file = asMirrorFile(archive);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Response(new Uint8Array(archive))),
    );

    const dir = await mkdtemp(join(tmpdir(), 'genealogy-de-ww1-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'de_ww1_casualties.sqlite');
    const store = sourceStore(dbPath);
    const signal = new AbortController().signal;

    try {
      const sync = mirrorSync([file], deWw1Source.kind, undefined, {
        readFileRows: deWw1Hook.readFileRows,
        store,
      });
      const mirror = defineMirror({ name: 'de_ww1_casualties', store, sync });
      await mirror.runSync({ mode: 'init', signal });

      // 12 input rows: 9 accepted, 3 excluded (2 duplicate markers + 1 unnamed row).
      expect(await store.count()).toBe(9);
      const stats = verifiedFileStats((await store.readState()).checkpoint);
      expect(stats).toEqual([{ input: 12, accepted: 9 }]);
      await verifyStore(store, 'de_ww1_casualties', 9, true);
    } finally {
      await store.close();
    }

    // Omitted columns (`uuid`) and dropped duplicate markers must never reach SQLite bytes.
    const sqliteBytes = await readFile(dbPath);
    expect(sqliteBytes.includes(Buffer.from('75a19f73-6072-11ef-b615-0242ac104001'))).toBe(false);
    expect(sqliteBytes.includes(Buffer.from('DupRankMarker'))).toBe(false);
    expect(sqliteBytes.includes(Buffer.from('DupRemarkMarker'))).toBe(false);
    expect(sqliteBytes.includes(Buffer.from('nicht löschbare Dublette'))).toBe(false);

    // 1. Undated Ausgabe 1 row visible without year filter, excluded when yearFrom is set.
    const grabowski = executeSearchQuery({
      path: dbPath,
      match: ftsTerm('last_name', 'Grabowski'),
      limit: 10,
      offset: 0,
    });
    expect(grabowski.total).toBe(1);
    const grabowskiRec = recordSchema.parse(JSON.parse(grabowski.rows[0]!.body));
    expect(grabowskiRec).toEqual({
      record_type: 'casualty list',
      persons: [{ name: 'Grabowski', role: 'soldier' }],
      url: 'https://files.genealogy.net/verlustlisten/00001.jpeg',
      details: {
        status: 'dead',
        unit: 'Infanterie-Regiment 18',
        issue: '1',
        list: 'Preußen 1',
        page: '1',
        entry_id: '143',
      },
    });
    const grabowskiDated = executeSearchQuery({
      path: dbPath,
      match: ftsTerm('last_name', 'Grabowski'),
      yearFrom: 1914,
      yearTo: 1919,
      limit: 10,
      offset: 0,
    });
    expect(grabowskiDated).toEqual({ total: 0, rows: [], undated: 1 });
    expect(grabowski).not.toHaveProperty('undated');
    expect(
      executeSearchQuery({
        path: dbPath,
        match: ftsTerm('last_name', 'Grabowski'),
        yearFrom: 1914,
        birthYearTo: 1900,
        offset: 0,
        limit: 10,
      }),
    ).toEqual({ total: 0, rows: [] });

    // 2. Literal `"` in `Reg. o.ä.` (`S.M.S. "Magdeburg"`) and `{korr.: ...}` name matching.
    for (const [first, last] of [
      ['Öter', 'Müller'],
      ['Peter', 'Möller'],
      ['Oter', 'Muller'],
      ['Peter', 'Müller'],
    ] as const) {
      const hit = executeSearchQuery({
        path: dbPath,
        match: `${ftsTerm('first_name', first)} AND ${ftsTerm('last_name', last)}`,
        yearFrom: 1916,
        yearTo: 1916,
        limit: 10,
        offset: 0,
      });
      expect(hit.total, `${first} ${last}`).toBe(1);
      const rec = recordSchema.parse(JSON.parse(hit.rows[0]!.body));
      expect(rec).toEqual({
        record_type: 'casualty list',
        persons: [{ name: 'Öter {korr.: Peter} Müller {korr.: Möller}', role: 'soldier' }],
        event_date: { raw: '1916-09-22', year: 1916, month: 9, day: 22 },
        event_place: '"Kiel"',
        url: 'https://files.genealogy.net/verlustlisten/15000.jpg',
        details: {
          date_refers_to: 'publication date',
          birth_date: { raw: '25.11.87', year: 1887, month: 11, day: 25 },
          status: 'captured',
          rank: 'Vizefeldwebel',
          unit: 'S.M.S. "Magdeburg"',
          issue: '1170',
          list: 'Marine 80',
          page: '15000',
          gov_id: 'object_294534',
          page_remarks: true,
          entry_id: '500001',
        },
      });
    }
    expect(
      executeSearchQuery({
        path: dbPath,
        match: ftsTerm('first_name', 'korr'),
        limit: 10,
        offset: 0,
      }),
    ).toEqual({ total: 0, rows: [] });

    // 3. `ß` / `ss` equivalence for names and places (`Haß` / `Hass`, `Groß Lindenau` / `Gross Lindenau`).
    for (const surname of ['Haß', 'Hass']) {
      const hit = executeSearchQuery({
        path: dbPath,
        match: ftsTerm('last_name', surname),
        limit: 10,
        offset: 0,
      });
      expect(hit.total, surname).toBe(1);
      expect(JSON.parse(hit.rows[0]!.body)).toMatchObject({
        persons: [{ name: 'Haß', role: 'soldier' }],
        details: { status: 'wounded' },
      });
    }
    for (const place of ['Groß Lindenau', 'Gross Lindenau', 'Königsberg']) {
      const hit = executeSearchQuery({
        path: dbPath,
        match: ftsPlacePhrase(place),
        limit: 10,
        offset: 0,
      });
      expect(hit.total, place).toBe(1);
      const rec = recordSchema.parse(JSON.parse(hit.rows[0]!.body));
      expect(rec.url).toBe('https://files.genealogy.net/verlustlisten/20250.png');
      expect(rec.details).toMatchObject({
        status: 'missing',
        page_remarks: true,
        birth_date: { raw: '14.5.01', year: 1901, month: 5, day: 14 },
      });
      expect(rec.details).not.toHaveProperty('rank');
    }

    // 4. Inverted nobility surname (`Puttkamer, von` matches `von Puttkamer` and `Puttkamer`).
    for (const surname of ['von Puttkamer', 'Puttkamer']) {
      const hit = executeSearchQuery({
        path: dbPath,
        match: ftsTerm('last_name', surname),
        limit: 10,
        offset: 0,
      });
      expect(hit.total, surname).toBe(1);
    }

    // 5. Birth-year filtering: matches 1887 (2-digit >=40), 1890 (4-digit), 1901 (2-digit <=05);
    // excludes yearless `14.5.` (Becker) and ambiguous `15.5.25` (Ernst Weber).
    const weberAll = executeSearchQuery({
      path: dbPath,
      match: ftsTerm('last_name', 'Weber'),
      limit: 10,
      offset: 0,
    });
    expect(weberAll.total).toBe(2);

    const weberBorn1890 = executeSearchQuery({
      path: dbPath,
      match: ftsTerm('last_name', 'Weber'),
      birthYearFrom: 1885,
      birthYearTo: 1895,
      limit: 10,
      offset: 0,
    });
    expect(weberBorn1890.total).toBe(1);
    expect(JSON.parse(weberBorn1890.rows[0]!.body)).toMatchObject({
      persons: [{ name: 'Friedrich Weber', role: 'soldier' }],
      url: 'https://files.genealogy.net/verlustlisten/29000.jpeg',
      details: {
        status: 'returned',
        birth_date: { raw: '26.12.1890', year: 1890, month: 12, day: 26 },
      },
    });

    // Invalid scan URL on page 99998 leaves `url` omitted on Ernst Weber (falls back to Zenodo in searchMirror).
    const ernstWeber = executeSearchQuery({
      path: dbPath,
      match: `${ftsTerm('first_name', 'Ernst')} AND ${ftsTerm('last_name', 'Weber')}`,
      limit: 10,
      offset: 0,
    });
    expect(ernstWeber.total).toBe(1);
    const ernstRec = recordSchema.parse(JSON.parse(ernstWeber.rows[0]!.body));
    expect(ernstRec).not.toHaveProperty('url');
    expect(ernstRec.details.birth_date).toEqual({ raw: '15.5.25' });
    expect(ernstRec.details.status).toBe('vermisstobject_188905');

    // Yearless `14.5.` (Becker) keeps month/day without year and is excluded by birthYearFrom.
    const becker = executeSearchQuery({
      path: dbPath,
      match: ftsTerm('last_name', 'Becker'),
      limit: 10,
      offset: 0,
    });
    expect(becker.total).toBe(1);
    expect(JSON.parse(becker.rows[0]!.body)).toMatchObject({
      event_place: 'Sennheim',
      details: {
        status: 'returned',
        remarks: 'VL 1173',
        birth_date: { raw: '14.5.', month: 5, day: 14 },
      },
    });
    expect(
      executeSearchQuery({
        path: dbPath,
        match: ftsTerm('last_name', 'Becker'),
        birthYearFrom: 1800,
        birthYearTo: 1920,
        limit: 10,
        offset: 0,
      }),
    ).toEqual({ total: 0, rows: [] });

    // Place `{korr.: ...}` search matches `Ültnitz`.
    const ultnitz = executeSearchQuery({
      path: dbPath,
      match: ftsPlacePhrase('Ültnitz'),
      limit: 10,
      offset: 0,
    });
    expect(ultnitz.total).toBe(1);

    // 6. Pagination boundaries: limit cap, second page, and offset past end.
    const page1 = executeSearchQuery({
      path: dbPath,
      match: ftsTerm('last_name', 'Weber'),
      limit: 1,
      offset: 0,
    });
    const page2 = executeSearchQuery({
      path: dbPath,
      match: ftsTerm('last_name', 'Weber'),
      limit: 1,
      offset: 1,
    });
    const pastEnd = executeSearchQuery({
      path: dbPath,
      match: ftsTerm('last_name', 'Weber'),
      limit: 1,
      offset: 5,
    });
    expect(page1.total).toBe(2);
    expect(page1.rows).toHaveLength(1);
    expect(page2.rows).toHaveLength(1);
    expect(page1.rows[0]!.body).not.toBe(page2.rows[0]!.body);
    expect(pastEnd).toEqual({ total: 2, rows: [] });
  });

  it('preserves structuredContent/content parity and keeps pageLimit under 1 MiB for sparse and dense rows', () => {
    const file = deWw1Files[0]!;
    const releaseUrl = filePage(file);
    const attachProvenance = (record: GenealogyRecord): GenealogyRecord => ({
      ...record,
      url: record.url ?? releaseUrl,
      details: {
        publisher: deWw1Source.publisher,
        ...record.details,
        release: { date: file.date, file: file.name, url: releaseUrl },
      },
    });

    const sparseProjected = projectWw1Row(
      {
        page: '1',
        lastname: 'Grabowski',
        firstname: '',
        Ausgabe: '1',
        Datum: '',
        Ort: '',
        Liste: 'Preußen 1',
        'Reg. o.ä.': 'Infanterie-Regiment 18',
        Status: 'tot',
        'GOV-Id': '',
        Dienstgrad: '',
        'Bemerk.': '',
        Geburtsdatum: '',
        id: '143',
      },
      new Map([['1', 'https://files.genealogy.net/verlustlisten/00001.jpeg']]),
    );
    const denseProjected = projectWw1Row(
      {
        page: '15000',
        lastname: 'Müller',
        firstname: 'Karl Friedrich',
        Ausgabe: '1170',
        Datum: '1916-09-22',
        Ort: 'Groß Lindenau, Königsberg',
        Liste: 'Preußen 641',
        'Reg. o.ä.': 'S.M.S. "Magdeburg"',
        Status: 'verwundet',
        'GOV-Id': 'object_294534',
        Dienstgrad: 'Vizefeldwebel',
        'Bemerk.': 'on',
        Geburtsdatum: '25.11.87',
        id: '4200001',
      },
      new Map([['15000', 'https://files.genealogy.net/verlustlisten/15000.jpg']]),
    );
    expect(sparseProjected).toBeDefined();
    expect(denseProjected).toBeDefined();

    // Parity check between structuredContent (`recordPageSchema`) and rendered `content[]` text.
    const samplePage = recordPageSchema.parse({
      source: deWw1Source.id,
      total: 2,
      offset: 0,
      limit: 10,
      has_more: false,
      as_of: file.date,
      records: [
        attachProvenance(sparseProjected!.record),
        attachProvenance(denseProjected!.record),
      ],
    });
    const rendered = formatData(samplePage);
    expect(rendered).toHaveLength(1);
    const text = rendered[0]!.text;
    const match = /^`+json\n([\s\S]+?)\n`+/u.exec(text);
    expect(match).not.toBeNull();
    expect(JSON.parse(match![1]!)).toEqual(samplePage);
    expect(text).toContain('[Source](<https://files.genealogy.net/verlustlisten/00001.jpeg>)');
    expect(text).toContain('[Source](<https://files.genealogy.net/verlustlisten/15000.jpg>)');
    expect(text).toContain('[Source](<https://zenodo.org/records/18330751>)');

    // Full `pageLimit` (800) of sparse captured rows and dense 1916–1919 rows both stay under 1 MiB.
    const sparseFullPage = recordPageSchema.parse({
      source: deWw1Source.id,
      total: 8_551_758,
      offset: 0,
      limit: deWw1Traits.pageLimit,
      has_more: true,
      next_offset: deWw1Traits.pageLimit,
      as_of: file.date,
      records: Array.from({ length: deWw1Traits.pageLimit }, (_, idx) =>
        attachProvenance({
          ...sparseProjected!.record,
          url: `https://files.genealogy.net/verlustlisten/${String(idx + 1).padStart(5, '0')}.jpeg`,
          details: {
            ...sparseProjected!.record.details,
            page: String(idx + 1),
            entry_id: String(143 + idx),
          },
        }),
      ),
    });
    const sparseBytes = Buffer.byteLength(formatData(sparseFullPage)[0]!.text, 'utf8');
    expect(sparseBytes).toBeLessThan(1_048_576);

    const denseFullPage = recordPageSchema.parse({
      source: deWw1Source.id,
      total: 8_551_758,
      offset: 0,
      limit: deWw1Traits.pageLimit,
      has_more: true,
      next_offset: deWw1Traits.pageLimit,
      as_of: file.date,
      records: Array.from({ length: deWw1Traits.pageLimit }, (_, idx) =>
        attachProvenance({
          ...denseProjected!.record,
          url: `https://files.genealogy.net/verlustlisten/${15000 + idx}.jpg`,
          details: {
            ...denseProjected!.record.details,
            page: String(15000 + idx),
            entry_id: String(4200000 + idx),
          },
        }),
      ),
    });
    const denseBytes = Buffer.byteLength(formatData(denseFullPage)[0]!.text, 'utf8');
    expect(denseBytes).toBeLessThan(1_048_576);
    // The same dense fixture exceeded 700 KB when indented. Preserve every row in compact form.
    expect(Buffer.byteLength(JSON.stringify(denseFullPage, null, 2), 'utf8')).toBeGreaterThan(
      700_000,
    );
    const denseJson = formatData(denseFullPage)[0]!.text.split('\n')[1];
    expect(denseJson).toBe(JSON.stringify(denseFullPage));
    expect(JSON.parse(denseJson ?? '').records).toHaveLength(800);
  });

  it('rejects layout header drift, missing members, column mismatch, MD5 drift, and abort with typed errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'genealogy-de-ww1-err-'));
    tempDirs.push(dir);
    const store = sourceStore(join(dir, 'err.sqlite'));
    const runHook = async (
      archive: Buffer,
      fileOverride?: Partial<MirrorFile>,
      signal = new AbortController().signal,
    ) => {
      const file = { ...asMirrorFile(archive), ...fileOverride } as MirrorFile;
      const chunks = (async function* () {
        yield archive;
      })();
      const rows = [];
      for await (const row of deWw1Hook.readFileRows!(file, chunks, {
        auxiliaryFiles: [],
        cutoff: undefined,
        fileIndex: 0,
        kind: deWw1Source.kind,
        signal,
        store,
      })) {
        rows.push(row);
      }
      return rows;
    };

    try {
      // 1. Header drift in `eingabe-verlustlisten-pages.csv`.
      const badPagesHeader = buildFixtureZip(fixturePagesRows, fixtureEntriesRows.slice(0, 1), {
        pagesHeaderOverride: [
          'name',
          'number',
          'scan_url',
          'Ausgabe',
          'Datum',
          'width',
          'height',
          'uuid',
        ],
      });
      await expect(runHook(badPagesHeader)).rejects.toBeInstanceOf(SourceIdentityError);
      await expect(runHook(badPagesHeader)).rejects.toThrow(
        'CSV header changed for eingabe-verlustlisten-pages.csv.',
      );

      // 2. Header drift in `eingabe-verlustlisten.csv` (e.g. `Reg. o.ä.` renamed).
      const badEntriesHeader = buildFixtureZip(fixturePagesRows, fixtureEntriesRows.slice(0, 1), {
        entriesHeaderOverride: entriesHeader.map((col) => (col === 'Reg. o.ä.' ? 'Regiment' : col)),
      });
      await expect(runHook(badEntriesHeader)).rejects.toBeInstanceOf(SourceIdentityError);
      await expect(runHook(badEntriesHeader)).rejects.toThrow(
        'CSV header changed for eingabe-verlustlisten.csv.',
      );

      // 3. Wrong column count inside an entries row (fails closed without leaking row content).
      const badWidth = buildFixtureZip(fixturePagesRows, [['1', 'Grabowski', 'only-three']]);
      const badWidthErr = await runHook(badWidth).catch((err: unknown) => err);
      expect(badWidthErr).toBeInstanceOf(SourceIdentityError);
      expect(badWidthErr).toHaveProperty(
        'message',
        'Could not decode reviewed CSV rows for eingabe-verlustlisten.csv.',
      );
      expect(String(badWidthErr)).not.toContain('only-three');

      // 4. Missing ZIP members.
      await expect(
        runHook(
          buildFixtureZip(fixturePagesRows, fixtureEntriesRows.slice(0, 1), { omitPages: true }),
        ),
      ).rejects.toThrow('Zip archive has no readable member eingabe-verlustlisten-pages.csv.');
      await expect(
        runHook(
          buildFixtureZip(fixturePagesRows, fixtureEntriesRows.slice(0, 1), { omitEntries: true }),
        ),
      ).rejects.toThrow('Zip archive has no readable member eingabe-verlustlisten.csv.');

      // 5. ZIP MD5 mismatch fails before unzipping.
      const valid = buildFixtureZip(fixturePagesRows, fixtureEntriesRows.slice(0, 1));
      await expect(runHook(valid, { md5: '0'.repeat(32) })).rejects.toBeInstanceOf(
        SourceIdentityError,
      );

      // 6. Aborted signal propagates cancellation without wrapping as SourceIdentityError.
      const controller = new AbortController();
      controller.abort(new DOMException('Cancelled', 'AbortError'));
      await expect(runHook(valid, undefined, controller.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
    } finally {
      await store.close();
    }
  });

  it('supports resumable within-file sync when interrupted mid-archive', async () => {
    // 1002 rows trigger one 1,000-row batch yield before final completion.
    const manyEntries = Array.from({ length: 1002 }, (_, idx) => [
      '1',
      `Soldier${idx + 1}`,
      'Paul',
      '1',
      '',
      '',
      'Preußen 1',
      'Infanterie-Regiment 18',
      'verwundet',
      '',
      '',
      '',
      '',
      '10',
      '20',
      String(idx + 1),
      '75a19f73-6072-11ef-b615-0242ac104001',
    ]);
    const archive = buildFixtureZip(fixturePagesRows, manyEntries);
    const file = asMirrorFile(archive);
    const fetchMock = vi.fn(() => new Response(new Uint8Array(archive)));
    vi.stubGlobal('fetch', fetchMock);

    const dir = await mkdtemp(join(tmpdir(), 'genealogy-de-ww1-resume-'));
    tempDirs.push(dir);
    const store = sourceStore(join(dir, 'resume.sqlite'));
    const sourceSync = mirrorSync([file], deWw1Source.kind, undefined, {
      readFileRows: deWw1Hook.readFileRows,
      store,
    });

    try {
      const interruption = new AbortController();
      const firstRun = defineMirror({
        name: 'de_ww1_casualties',
        store,
        async *sync(context) {
          for await (const page of sourceSync(context)) {
            yield page;
            interruption.abort();
          }
        },
      });
      await expect(
        firstRun.runSync({ mode: 'init', signal: interruption.signal }),
      ).rejects.toHaveProperty('name', 'AbortError');
      expect(await store.count()).toBe(1000);
      expect(await firstRun.ready()).toBe(false);

      const resumed = defineMirror({ name: 'de_ww1_casualties', store, sync: sourceSync });
      await resumed.runSync({ mode: 'init', signal: new AbortController().signal });
      expect(await store.count()).toBe(1002);
      expect(await resumed.ready()).toBe(true);
      expect(verifiedFileStats((await store.readState()).checkpoint)).toEqual([
        { input: 1002, accepted: 1002 },
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await store.close();
    }
  });

  it('strips Germany and Deutschland via search-records DE country handling', async () => {
    const { recordProviders } = await import('../../src/services/genealogy/record-providers.js');
    const alreadyWired = recordProviders.some((provider) =>
      provider.sources.some((source) => source.descriptor.id === 'de_ww1_casualties'),
    );

    const assertDeResolution = (
      resolve: (
        source: typeof deWw1Source,
        place: string,
      ) => { place: string | undefined; notice?: string } | undefined,
    ) => {
      expect(resolve(deWw1Source, 'Sennheim, Germany')).toEqual({ place: 'Sennheim' });
      expect(resolve(deWw1Source, 'Sennheim, Deutschland')).toEqual({ place: 'Sennheim' });
      expect(resolve(deWw1Source, 'Groß Lindenau, Königsberg, Germany')).toEqual({
        place: 'Groß Lindenau, Königsberg',
      });
      expect(resolve(deWw1Source, 'Germany')).toEqual({
        place: undefined,
        notice:
          'Germany covers every de_ww1_casualties record, so the search ran without a place filter.',
      });
      expect(resolve(deWw1Source, 'Deutschland')).toEqual({
        place: undefined,
        notice:
          'Deutschland covers every de_ww1_casualties record, so the search ran without a place filter.',
      });
    };

    if (alreadyWired) {
      const { resolveRecordPlace } = await import('../../src/services/genealogy/search-records.js');
      assertDeResolution(resolveRecordPlace);
      return;
    }

    vi.resetModules();
    vi.doMock('../../src/services/genealogy/record-providers.js', () => ({
      recordProviders: [
        {
          provider: 'mirror',
          sources: [{ descriptor: deWw1Source, ...deWw1Traits }],
          search: vi.fn(),
        },
      ],
    }));
    try {
      const { resolveRecordPlace } = await import('../../src/services/genealogy/search-records.js');
      assertDeResolution(resolveRecordPlace);
    } finally {
      vi.doUnmock('../../src/services/genealogy/record-providers.js');
      vi.resetModules();
    }
  });

  it('matches German ß and ss bidirectionally across names and places through searchMirror (#55)', async () => {
    const entries: readonly (readonly string[])[] = [
      [
        '15000',
        'Weiss',
        'Hans',
        '1170',
        '1916-09-22',
        'Gross Lindenau',
        'Preußen 641',
        'Infanterie-Regiment 41',
        'verwundet',
        '',
        '',
        '',
        '',
        '10',
        '20',
        '600001',
        'aaaaaaaa-6072-11ef-b615-0242ac104001',
      ],
      [
        '15000',
        'Haß',
        'Friedrich',
        '1170',
        '1916-09-22',
        'Groß Lindenau, Königsberg',
        'Preußen 641',
        'Infanterie-Regiment 41',
        'tot',
        '',
        '',
        '',
        '',
        '11',
        '21',
        '600002',
        'bbbbbbbb-6072-11ef-b615-0242ac104001',
      ],
      [
        '15000',
        'von Gross',
        'Otto',
        '1170',
        '1916-09-22',
        'Berlin',
        'Preußen 641',
        '',
        'verwundet',
        '',
        '',
        '',
        '',
        '12',
        '22',
        '600003',
        'cccccccc-6072-11ef-b615-0242ac104001',
      ],
      [
        '15000',
        'vonGross',
        'Karl',
        '1170',
        '1916-09-22',
        'Berlin',
        'Preußen 641',
        '',
        'verwundet',
        '',
        '',
        '',
        '',
        '13',
        '23',
        '600004',
        'dddddddd-6072-11ef-b615-0242ac104001',
      ],
      [
        '15000',
        'Weis',
        'Paul',
        '1170',
        '1916-09-22',
        'Lindenau',
        'Preußen 641',
        '',
        'verwundet',
        '',
        '',
        '',
        '',
        '14',
        '24',
        '600005',
        'eeeeeeee-6072-11ef-b615-0242ac104001',
      ],
    ];
    const archive = buildFixtureZip(fixturePagesRows, entries);
    const file = asMirrorFile(archive);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Response(new Uint8Array(archive))),
    );

    const mirrorDir = await mkdtemp(join(tmpdir(), 'genealogy-de-ww1-sz-'));
    tempDirs.push(mirrorDir);
    const gen = 'generation-00000000-0000-4000-8000-000000000001';
    const root = join(mirrorDir, 'protected');
    const genDir = join(root, gen);
    await mkdir(genDir, { recursive: true });
    const dbPath = join(genDir, 'de_ww1_casualties.sqlite');
    const store = sourceStore(dbPath);
    const signal = new AbortController().signal;
    try {
      const sync = mirrorSync([file], deWw1Source.kind, undefined, {
        readFileRows: deWw1Hook.readFileRows,
        store,
      });
      await defineMirror({ name: 'de_ww1_casualties', store, sync }).runSync({
        mode: 'init',
        signal,
      });
      await verifyStore(store, 'de_ww1_casualties', 5, true);
    } finally {
      await store.close();
    }

    await writeFile(join(root, 'active.json'), JSON.stringify(gen));
    await writeFile(
      join(genDir, 'manifest.json'),
      JSON.stringify({
        version: schemaVersion,
        policyVersion,
        withholdLiving: true,
        cutoff: 1926,
        publishedAt: '2026-06-15T12:00:00.000Z',
        sources: {
          de_ww1_casualties: {
            storage: gen,
            total: 5,
            asOf: file.date,
            nameIndexVersion,
            files: [
              {
                source: file.source,
                item: file.item,
                date: file.date,
                name: file.name,
                bytes: file.bytes,
                md5: file.md5,
                layout: file.layout,
                page: file.page,
              },
            ],
            fileCounts: [{ input: 5, accepted: 5, excluded: 0 }],
          },
        },
      }),
    );

    vi.stubEnv('GENEALOGY_MIRROR_PATH', mirrorDir);
    vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
    vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');

    // Stored ASCII `Weiss` matches `Weiß`, `WEIẞ`, and `Weiss` — never `Weis`.
    const weissQueries = ['Weiß', 'WEIẞ', 'Weiss'] as const;
    const weissPages = await Promise.all(
      weissQueries.map((last_name) =>
        searchMirror({ source: 'de_ww1_casualties', last_name, limit: 10, offset: 0 }, signal),
      ),
    );
    for (const [idx, page] of weissPages.entries()) {
      expect(page.total, weissQueries[idx]).toBe(1);
      expect(page.records[0]?.persons[0]?.name).toBe('Hans Weiss');
    }

    // Stored `Haß` matches both `Hass` and `Haß`.
    const hassQueries = ['Hass', 'Haß'] as const;
    const hassPages = await Promise.all(
      hassQueries.map((last_name) =>
        searchMirror({ source: 'de_ww1_casualties', last_name, limit: 10, offset: 0 }, signal),
      ),
    );
    for (const [idx, page] of hassPages.entries()) {
      expect(page.total, hassQueries[idx]).toBe(1);
      expect(page.records[0]?.persons[0]?.name).toBe('Friedrich Haß');
    }

    // Both `Groß Lindenau` and `Gross Lindenau` match BOTH stored `Gross Lindenau` and `Groß Lindenau` (and NOT bare `Lindenau`).
    const placeQueries = ['Groß Lindenau', 'Gross Lindenau'] as const;
    const [placePages, multiPart] = await Promise.all([
      Promise.all(
        placeQueries.map((place) =>
          searchMirror({ source: 'de_ww1_casualties', place, limit: 10, offset: 0 }, signal),
        ),
      ),
      // Multi-word and joined surnames containing `ß` match both split `von Gross` and joined `vonGross`.
      searchMirror(
        { source: 'de_ww1_casualties', last_name: 'von Groß', limit: 10, offset: 0 },
        signal,
      ),
    ]);
    for (const [idx, page] of placePages.entries()) {
      expect(page.total, placeQueries[idx]).toBe(2);
      expect(page.records.map((r) => r.persons[0]?.name).sort()).toEqual([
        'Friedrich Haß',
        'Hans Weiss',
      ]);
    }
    expect(multiPart.total).toBe(2);
    expect(multiPart.records.map((r) => r.persons[0]?.name).sort()).toEqual([
      'Karl vonGross',
      'Otto von Gross',
    ]);
  }, 15_000);

  it('throws typed InternalError on incomplete stores and parses 100+ file checkpoints', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'genealogy-store-err-'));
    tempDirs.push(dir);
    const store = sourceStore(join(dir, 'incomplete.sqlite'));
    try {
      let caught: unknown;
      try {
        await verifyStore(store, 'de_ww1_casualties', 1, false);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(McpError);
      expect((caught as McpError).code).toBe(JsonRpcErrorCode.InternalError);
    } finally {
      await store.close();
    }

    const manyStats = Array.from({ length: 105 }, (_, i) => ({ input: i + 1, accepted: i }));
    const checkpoint = formatFileCheckpoint(manyStats);
    expect(checkpoint.startsWith('105/[')).toBe(true);
    expect(verifiedFileStats(checkpoint)).toEqual(manyStats);

    // Corrupt duplicate_file_index in mirror-service throws typed InternalError (not Conflict).
    const dupRoot = join(dir, 'protected');
    const gen = 'generation-00000000-0000-4000-8000-000000000002';
    const genDir = join(dupRoot, gen);
    await mkdir(genDir, { recursive: true });
    const dupDbPath = join(genDir, 'de_ww1_casualties.sqlite');
    const dupStore = sourceStore(dupDbPath);
    const archive = buildFixtureZip(fixturePagesRows, fixtureEntriesRows.slice(0, 1));
    const file = asMirrorFile(archive);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Response(new Uint8Array(archive))),
    );
    try {
      const sync = mirrorSync([file], deWw1Source.kind, undefined, {
        readFileRows: deWw1Hook.readFileRows,
        store: dupStore,
      });
      await defineMirror({ name: 'de_ww1_casualties', store: dupStore, sync }).runSync({
        mode: 'init',
        signal: new AbortController().signal,
      });
      await verifyStore(dupStore, 'de_ww1_casualties', 1, true);
    } finally {
      await dupStore.close();
    }
    {
      using db = new DatabaseSync(dupDbPath);
      db.prepare('UPDATE records SET duplicate_file_index = 99').run();
    }
    await writeFile(join(dupRoot, 'active.json'), JSON.stringify(gen));
    await writeFile(
      join(genDir, 'manifest.json'),
      JSON.stringify({
        version: schemaVersion,
        policyVersion,
        withholdLiving: true,
        cutoff: 1926,
        publishedAt: '2026-06-15T12:00:00.000Z',
        sources: {
          de_ww1_casualties: {
            storage: gen,
            total: 1,
            asOf: file.date,
            nameIndexVersion,
            files: [
              {
                source: file.source,
                item: file.item,
                date: file.date,
                name: file.name,
                bytes: file.bytes,
                md5: file.md5,
                layout: file.layout,
                page: file.page,
              },
            ],
            fileCounts: [{ input: 1, accepted: 1, excluded: 0 }],
          },
        },
      }),
    );
    vi.stubEnv('GENEALOGY_MIRROR_PATH', dir);
    vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
    vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');

    let dupErr: unknown;
    try {
      await searchMirror(
        { source: 'de_ww1_casualties', last_name: 'Grabowski', limit: 10, offset: 0 },
        new AbortController().signal,
      );
    } catch (err) {
      dupErr = err;
    }
    expect(dupErr).toBeInstanceOf(McpError);
    expect((dupErr as McpError).code).toBe(JsonRpcErrorCode.InternalError);
  });
});
