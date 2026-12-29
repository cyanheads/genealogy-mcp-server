/** @fileoverview Swedish court books (Medelstad, Västra härad) and Östersund prison & hospital mirror tests. */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { defineMirror } from '@cyanheads/mcp-ts-core/mirror';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getRecordTool } from '../../src/mcp-server/tools/definitions/get-record.tool.js';
import { recordSchema } from '../../src/services/genealogy/records.js';
import { formatData } from '../../src/services/genealogy/tool-fields.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import {
  executeRecordQuery,
  executeSearchQuery,
} from '../../src/services/mirror/mirror-query-worker.js';
import {
  mirrorRoot,
  newGeneration,
  policyVersion,
  schemaVersion,
} from '../../src/services/mirror/mirror-snapshot.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { sourceStore, verifyStore } from '../../src/services/mirror/mirror-store.js';
import { mirrorSync, verifiedFileStats } from '../../src/services/mirror/mirror-sync.js';
import { nameTokens } from '../../src/services/mirror/name-tokens.js';
import {
  courtRecordSources,
  medelstadFiles,
  medelstadHook,
  medelstadLayoutSignature,
  medelstadMaalSignature,
  medelstadPersonSignature,
  medelstadSource,
  medelstadTraits,
} from '../../src/services/mirror/sweden/medelstad.js';
import {
  ostersundHospital,
  ostersundHospitalDialect,
  ostersundHospitalFiles,
  ostersundHospitalHook,
  ostersundHospitalLayoutSignature,
  ostersundHospitalSource,
  ostersundHospitalTraits,
} from '../../src/services/mirror/sweden/ostersund-hospital.js';
import {
  ostersundPrison,
  ostersundPrisonColumns,
  ostersundPrisonDialect,
  ostersundPrisonFiles,
  ostersundPrisonHook,
  ostersundPrisonLayoutSignature,
  ostersundPrisonSource,
  ostersundPrisonTraits,
} from '../../src/services/mirror/sweden/ostersund-prison.js';
import {
  vastraHaradCategories,
  vastraHaradFiles,
  vastraHaradHook,
  vastraHaradLayoutSignature,
  vastraHaradParagrafSignature,
  vastraHaradPersonSignature,
  vastraHaradRoles,
  vastraHaradSource,
  vastraHaradTingSignature,
  vastraHaradTraits,
} from '../../src/services/mirror/sweden/vastra-harad.js';
import { expectParity, resultText } from '../records/fixtures.js';
import { zip } from './archive-fixture.js';

const signal = () => new AbortController().signal;

/** Encode Swedish text (ISO-8859-1 / Windows-1252 subset) as pure Windows-1252 bytes. */
const cp1252 = (lines: readonly string[]) => Buffer.from(`${lines.join('\r\n')}\r\n`, 'latin1');

function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function fixtureFile(template: Omit<MirrorFile, 'layout'> & { layout: string }, body: Buffer) {
  return {
    ...template,
    bytes: body.length,
    md5: createHash('md5').update(body).digest('hex'),
  } as unknown as MirrorFile;
}

function tokenMatch(field: 'first_name' | 'last_name' | 'place', term: string): string {
  const tokens = nameTokens(term);
  if (field === 'place') return `place : "${tokens.join(' ')}"`;
  const all = tokens.map((t) => `${field} : "${t}"`).join(' AND ');
  return field === 'last_name' && tokens.length > 1
    ? `((${all}) OR last_name : "${tokens.join('')}")`
    : all;
}

/** Merge stored `case_records` body the exact way `getMirrorRecord` does, then validate against `getRecordTool.output`. */
function parseGetRecordPayload(source: string, publisher: string, recordId: string, body: string) {
  const parsed = JSON.parse(body) as Record<string, unknown>;
  const citation =
    parsed.citation && typeof parsed.citation === 'object' && !Array.isArray(parsed.citation)
      ? { publisher, ...(parsed.citation as Record<string, unknown>) }
      : undefined;
  const result = {
    ...parsed,
    source,
    record_id: recordId,
    found: true,
    ...(citation && { citation }),
  };
  const validated = getRecordTool.output.parse(result);
  // Assert exact schema parity (no unknown top-level keys silently stripped).
  expect(Object.keys(result).sort()).toEqual(Object.keys(validated).sort());
  const text = formatData(validated)[0]!.text;
  const block = /^(`{3,})json\n([\s\S]*?)\n\1(?:\n|$)/u.exec(text);
  expect(JSON.parse(block?.[2] ?? '')).toEqual(validated);
  return validated;
}

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'genealogy-sweden-courts-test-'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(tempDir, { recursive: true, force: true });
});

it('exports exact Swedish court & Östersund metadata, signatures, traits, and courtRecordSources', () => {
  expect(courtRecordSources).toEqual(['se_medelstad_court', 'se_vastra_harad_court']);

  expect(medelstadSource).toMatchObject({
    id: 'se_medelstad_court',
    country: ['SE'],
    year_from: 1668,
    year_to: 1750,
    access: 'mirror',
  });
  expect(medelstadFiles[0]).toMatchObject({
    bytes: 2_965_750,
    md5: '0354421963e522ecf88a4e86c8a6e052',
    date: '2023-03-29',
  });
  expect(medelstadTraits).toEqual({
    pageLimit: 700,
    group: 'court',
    window: 'lifetime',
    historical: false,
  });
  expect(medelstadLayoutSignature).toBe(
    sha256Json({
      'csv/maal.csv': medelstadMaalSignature,
      'csv/personposter.csv': medelstadPersonSignature,
    }),
  );

  expect(vastraHaradSource).toMatchObject({
    id: 'se_vastra_harad_court',
    country: ['SE'],
    year_from: 1611,
    year_to: 1730,
    access: 'mirror',
  });
  expect(vastraHaradFiles[0]).toMatchObject({
    bytes: 1_986_856,
    md5: 'df81284adad9fa699aa88841d7d92559',
    date: '2025-12-11',
  });
  expect(vastraHaradTraits).toEqual({
    pageLimit: 900,
    group: 'court',
    window: 'lifetime',
    historical: false,
  });
  expect(vastraHaradRoles.size).toBe(11);
  expect(vastraHaradCategories.size).toBe(3);
  expect(vastraHaradLayoutSignature).toBe(
    sha256Json({
      'Csv/Paragraf.csv': vastraHaradParagrafSignature,
      'Csv/Person.csv': vastraHaradPersonSignature,
      'Csv/Ting.csv': vastraHaradTingSignature,
    }),
  );

  expect(ostersundPrisonSource).toMatchObject({
    id: 'se_ostersund_prison',
    country: ['SE'],
    year_from: 1810,
    year_to: 1900,
    access: 'mirror',
  });
  expect(ostersundPrisonFiles[0]).toMatchObject({
    bytes: 766_050,
    md5: 'dd94d4ad8affbab53dc9fac74f5586e3',
    date: '2024-11-28',
  });
  expect(ostersundPrisonTraits).toEqual({
    pageLimit: 1200,
    group: 'court',
    window: 'lifetime',
    historical: false,
  });
  expect(ostersundPrisonDialect.columns).toEqual(ostersundPrisonColumns);
  expect(ostersundPrisonLayoutSignature).toBe(sha256Json(ostersundPrisonColumns));

  expect(ostersundHospitalSource).toMatchObject({
    id: 'se_ostersund_hospital',
    country: ['SE'],
    year_from: 1817,
    year_to: 1866,
    access: 'mirror',
  });
  expect(ostersundHospitalFiles[0]).toMatchObject({
    bytes: 442_943,
    md5: '829875b60300ed71b200e1e0390cfea7',
    date: '2024-11-28',
  });
  expect(ostersundHospitalTraits).toEqual({
    pageLimit: 800,
    group: 'other',
    window: 'lifetime',
    historical: false,
  });
  expect(ostersundHospitalDialect).toEqual({ delimiter: ';', encoding: 'windows-1252' });
  expect(ostersundHospitalLayoutSignature).toBe(
    'a3d747cecfa47e78b2ae111d65645a9c71558e489592297d7a74d6be1f04db67',
  );
});

it('joins Medelstad personposter.csv -> maal.csv, indexes standardized + recorded spellings, keeps place-only rows in case_records only, and validates get_record output', async () => {
  const maalCsv = cp1252([
    'Loepnr;Maal_referat',
    '668002;(Tingdag något osäker) 1 ting. Måns Buesson i Tolsebo paa Suend Monnsson i Suenstorp om 74 dr.',
    '668010;(Tingdag något osäker) 1 ting. Per Swenson i Langkierr till Hans Suenson i Anglemaale.',
    '680423;Syn och gränsgång över Hasslö, Vagnö och Karlskrona.',
  ]);
  const personposterCsv = cp1252([
    'Löpnr;FEnamnTitel;PlatsFörsamling;Norm_förnamn;Normefternamn;Norm_titel;Normplats;Norm_församling;Ting_dag;Ting_typ;Mål_nr;Mål_typ',
    // Multi-person case 668002 with differing recorded and standardized spellings + typo Mål_typ.
    '668002;Måns Buesson;Tolsebo Edestad;Måns;Börjesson;Bonde;Tolsebo;Edestad;1668-02-14;VT;(2);Ertsättning',
    '668002;Suend Monnsson;Suenstorp Ronneby;Sven;Månsson;;Svenstorp;Ronneby;1668-02-14;VT;(2);Ertsättning',
    // Place-only row inside a mixed case (668002): omitted from FTS search, kept in case_records!
    '668002;  ;Breager Förkärla;;;;Bredåker;Förkärla;1668-02-14;VT;(2);Ertsättning',
    // Case 668010: one standardized+recorded row and one FEnamnTitel-only fallback row (blank Norm_*).
    '668010;Per Swenson;Langkierr Listerby;Per;Svensson;;Långkärr;Listerby;1668-06-18;ST;(10);Mark',
    '668010;Kierchevergen Trölss i Holte;Holte Ronneby;;;;Holte;Ronneby;1668-06-18;ST;(10);Mark',
    // Pure place-only case 680423 directly from capture: omitted from name search, preserved in case_records!
    '680423;  ;Hasslö Förkärla;;;;Hasslö;Förkärla;1680-12-14;HT;(31);Mark',
    '680423;  ;Vangnö Listerby;;;;Vagnö;Listerby;1680-12-14;HT;(31);Mark',
  ]);
  const archive = zip({ 'csv/maal.csv': maalCsv, 'csv/personposter.csv': personposterCsv });
  const file = fixtureFile(medelstadFiles[0]!, archive);
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(archive)),
  );

  const dbPath = join(tempDir, 'medelstad.sqlite');
  const store = sourceStore(dbPath, { caseRecords: medelstadHook.caseRecords });
  try {
    const mirror = defineMirror({
      name: 'se_medelstad_court',
      store,
      sync: mirrorSync([file], 'court case', undefined, {
        readFileRows: medelstadHook.readFileRows,
        store,
      }),
    });
    await mirror.runSync({ mode: 'init', signal: signal() });
    // 7 input rows: 3 place-only rows excluded -> 4 named rows accepted!
    expect(verifiedFileStats((await store.readState()).checkpoint)).toEqual([
      { input: 7, accepted: 4 },
    ]);
    await verifyStore(store, 'se_medelstad_court', 4, true);
  } finally {
    await store.close();
  }

  // Standardized spelling AND recorded spelling both match!
  for (const query of [
    `${tokenMatch('first_name', 'Sven')} AND ${tokenMatch('last_name', 'Mansson')}`,
    `${tokenMatch('first_name', 'Suend')} AND ${tokenMatch('last_name', 'Monnsson')}`,
  ]) {
    const res = executeSearchQuery({ path: dbPath, match: query, limit: 10, offset: 0 });
    expect(res.total).toBe(1);
    const rec = recordSchema.parse(JSON.parse(res.rows[0]!.body));
    expect(rec.record_id).toBe('se_medelstad_court:668002');
    expect(rec.event_date).toEqual({ raw: '1668-02-14', year: 1668, month: 2, day: 14 });
    expect(rec.details).toMatchObject({
      recorded_name: 'Suend Monnsson',
      session_type: 'spring session',
      session_type_code: 'VT',
      case_type: 'debt / compensation',
      case_type_original: 'Ertsättning',
      case_id: '668002',
      case_summary: expect.stringContaining('Måns Buesson i Tolsebo'),
    });
  }

  // Fallback FEnamnTitel-only row (no Norm_förnamn / Normefternamn) is searchable!
  const fallback = executeSearchQuery({
    path: dbPath,
    match: `${tokenMatch('first_name', 'Trolss')} AND ${tokenMatch('place', 'Ronneby')}`,
    limit: 10,
    offset: 0,
  });
  expect(fallback.total).toBe(1);
  expect(JSON.parse(fallback.rows[0]!.body)).toMatchObject({
    record_id: 'se_medelstad_court:668010',
    persons: [{ name: 'Kierchevergen Trölss i Holte', role: 'party' }],
  });

  // Place-only rows (Hasslö, Bredåker) do NOT appear in FTS records search.
  expect(
    executeSearchQuery({
      path: dbPath,
      match: tokenMatch('place', 'Hasslo'),
      limit: 10,
      offset: 0,
    }).total,
  ).toBe(0);

  // Full multi-person case 668002 in case_records contains BOTH people AND the place-only row!
  const case668002 = executeRecordQuery({
    mode: 'record',
    dbPath,
    recordId: 'se_medelstad_court:668002',
  });
  expect(case668002.found).toBe(true);
  if (case668002.found) {
    const validated = parseGetRecordPayload(
      'se_medelstad_court',
      medelstadSource.publisher,
      'se_medelstad_court:668002',
      case668002.body,
    );
    expect(validated.persons).toHaveLength(2);
    expect(validated.event).toMatchObject({
      summary: expect.stringContaining('74 dr'),
      type: { value: 'Ertsättning', label_en: 'debt / compensation' },
      session_type: { value: 'VT', label_en: 'spring session' },
      places: [{ place: 'Bredåker', parish: 'Förkärla', recorded: 'Breager Förkärla' }],
    });
  }

  // Pure place-only case 680423 is still retrievable in full via case_records!
  const case680423 = executeRecordQuery({
    mode: 'record',
    dbPath,
    recordId: 'se_medelstad_court:680423',
  });
  expect(case680423.found).toBe(true);
  if (case680423.found) {
    const validated = parseGetRecordPayload(
      'se_medelstad_court',
      medelstadSource.publisher,
      'se_medelstad_court:680423',
      case680423.body,
    );
    expect(validated.persons).toEqual([]);
    expect((validated.event as { places: unknown[] }).places).toHaveLength(2);
  }

  // Missing record returns found: false.
  expect(
    executeRecordQuery({ mode: 'record', dbPath, recordId: 'se_medelstad_court:999999' }),
  ).toEqual({
    found: false,
  });

  // Broken join (zero matching Loepnr) throws SourceIdentityError.
  const brokenArchive = zip({
    'csv/maal.csv': cp1252(['Loepnr;Maal_referat', '111111;Unmatched']),
    'csv/personposter.csv': personposterCsv,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(brokenArchive)),
  );
  const brokenStore = sourceStore(join(tempDir, 'medelstad-broken.sqlite'), { caseRecords: true });
  try {
    const gen = mirrorSync(
      [fixtureFile(medelstadFiles[0]!, brokenArchive)],
      'court case',
      undefined,
      {
        readFileRows: medelstadHook.readFileRows,
        store: brokenStore,
      },
    )({ mode: 'init', signal: signal() });
    await expect(gen.next()).rejects.toThrow(SourceIdentityError);
  } finally {
    await brokenStore.close();
  }
});

it('joins Västra härad Person.ParagrafId -> Paragraf.Id (not Paragraf.ParagrafId), left-joins Ting, parses loose quotes, translates all 11 Roll & 3 Kategori values, and serves case_records', async () => {
  const tingCsv = cp1252([
    'Nyckel;Volym;Ting;ADVolym;Sakore;Paragraf',
    '3000;E VII AAAC:85;Ordinarie vinterting i Vrigstad i Vrigstads socken.;190362;710;True',
    '3002;E VII AAAC:85;Ordinarie sommarting i Vrigstad i Vrigstads socken.;190362;710;True',
  ]);
  const paragrafCsv = cp1252([
    'Id;Datum;Nr;Arende;ParagrafId;ADSida;Nyckel',
    '1700-01-22_10;1700-01-22;1;Ingress;10;900;3000',
    // Note Paragraf.ParagrafId is "801" while Paragraf.Id is "1700-01-22_30" (proves join is on Paragraf.Id!).
    '1700-01-22_30;1700-01-22;3;Beskyllning för stöld;801;950;3000',
    // Missing Ting.Nyckel ("9999") tests LEFT JOIN resilience.
    '1700-06-11_510;1700-06-11;51;Tvist diverse;51;1210;9999',
  ]);
  const personCsv = cp1252([
    'Id;Nr;Roll;Kategori;Titel;Fnamn;Enamn;Socken;Plats;Anteckning;ParagrafId',
    // Nameless agenda row: omitted from FTS records, preserved in case_records event.notes!
    '1;1;;;;;;;;Pålysning av tinget och förmaningar.;1700-01-22_10',
    // All 11 Roll values + all 3 Kategori values + unescaped interior quote (looseQuotes: true)!
    '3;1;Kärande;M;Soldat;Per;Andersson;Hultsjö;Böllingetorp;"Avliden ca 1658. Skrivet "Herr". Skrivit attest 1644.";1700-01-22_30',
    '4;2;Svarande;;Bonde;Nils;Nilsson;Hultsjö;Ammatorp;;1700-01-22_30',
    '5;3;Vittne;K;Kyrkoherde;Jonas (Jon);Jonsson;Norra Sandsjö;Ulvstorp;Gift med Sara.;1700-01-22_30',
    '6;4;Omnämnd;T;Länsman;Sven;Svensson Lövman d.y;Hultsjö;Lövshult;;1700-01-22_30',
    '7;1;Säljare;;;Anders;Klemensson;Norra Sandsjö;Mo;;1700-06-11_510',
    '8;2;Köpare;;;Jöns;Larsson;Norra Sandsjö;Rössby;;1700-06-11_510',
    '9;3;Åklagare;T;Kronofogde;Erik;Berg;Vrigstad;Kyrkby;;1700-06-11_510',
    '10;4;Fullmäktig för kärande;;;Olof;Ek;Hultsjö;Eketorp;;1700-06-11_510',
    '11;5;Fullmäktig för svarande;;;Lars;Lind;Hultsjö;Lindås;;1700-06-11_510',
    '12;6;Fullmäktig;;;Mats;Holm;Hylletofta;Holma;;1700-06-11_510',
    '13;7;Klagande;;;Karin;Jonsdotter;Hylletofta;Bjärkaryd;;1700-06-11_510',
  ]);
  const archive = zip({
    'Csv/Ting.csv': tingCsv,
    'Csv/Paragraf.csv': paragrafCsv,
    'Csv/Person.csv': personCsv,
  });
  const file = fixtureFile(vastraHaradFiles[0]!, archive);
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(archive)),
  );

  const dbPath = join(tempDir, 'vastra-harad.sqlite');
  const store = sourceStore(dbPath, { caseRecords: vastraHaradHook.caseRecords });
  try {
    const mirror = defineMirror({
      name: 'se_vastra_harad_court',
      store,
      sync: mirrorSync([file], 'court case', undefined, {
        readFileRows: vastraHaradHook.readFileRows,
        store,
      }),
    });
    await mirror.runSync({ mode: 'init', signal: signal() });
    // 12 Person rows: 1 nameless agenda row omitted -> 11 named rows accepted!
    expect(verifiedFileStats((await store.readState()).checkpoint)).toEqual([
      { input: 12, accepted: 11 },
    ]);
    await verifyStore(store, 'se_vastra_harad_court', 11, true);
  } finally {
    await store.close();
  }

  // Verify looseQuotes unescaped interior quote, Paragraf.Id + Ting join, and military category.
  const perHit = executeSearchQuery({
    path: dbPath,
    match: `${tokenMatch('first_name', 'Per')} AND ${tokenMatch('last_name', 'Andersson')} AND ${tokenMatch('place', 'Hultsjo')}`,
    yearFrom: 1700,
    yearTo: 1700,
    limit: 10,
    offset: 0,
  });
  expect(perHit.total).toBe(1);
  const perRec = recordSchema.parse(JSON.parse(perHit.rows[0]!.body));
  expect(perRec).toMatchObject({
    record_type: 'court case',
    record_id: 'se_vastra_harad_court:1700-01-22_30',
    persons: [{ name: 'Per Andersson', role: 'plaintiff' }],
    event_date: { raw: '1700-01-22', year: 1700, month: 1, day: 22 },
    event_place: 'Böllingetorp, Hultsjö',
    details: {
      role_original: 'Kärande',
      category: 'military',
      category_code: 'M',
      title: 'Soldat',
      note: 'Avliden ca 1658. Skrivet "Herr". Skrivit attest 1644.',
      subject: 'Beskyllning för stöld',
      court_session: 'Ordinarie vinterting i Vrigstad i Vrigstads socken.',
      volume: 'E VII AAAC:85',
      paragraph_number: '3',
      arkivdigital_volume: '190362',
      arkivdigital_page: '950',
      fines_page: '710',
    },
  });

  // Parenthesized given name Jonas (Jon) matches both spellings and translates Kategori K -> clergy.
  for (const given of ['Jonas', 'Jon']) {
    const hit = executeSearchQuery({
      path: dbPath,
      match: `${tokenMatch('first_name', given)} AND ${tokenMatch('last_name', 'Jonsson')}`,
      limit: 10,
      offset: 0,
    });
    expect(hit.total, given).toBe(1);
    expect(JSON.parse(hit.rows[0]!.body)).toMatchObject({
      persons: [{ name: 'Jonas (Jon) Jonsson', role: 'witness' }],
      details: { role_original: 'Vittne', category: 'clergy', category_code: 'K' },
    });
  }

  // All 11 translated roles exist in the indexed records, including the left-joined missing-Ting case!
  const all11 = executeSearchQuery({
    path: dbPath,
    match: 'year_placeholder_unused',
    limit: 20,
    offset: 0,
  });
  expect(all11.total).toBe(0);
  const expectedRoles = new Set(vastraHaradRoles.values());
  const observedRoles = new Set<string>();
  for (const surname of [
    'Andersson',
    'Nilsson',
    'Jonsson',
    'Lovman',
    'Klemensson',
    'Larsson',
    'Berg',
    'Ek',
    'Lind',
    'Holm',
    'Jonsdotter',
  ]) {
    const res = executeSearchQuery({
      path: dbPath,
      match: tokenMatch('last_name', surname),
      limit: 10,
      offset: 0,
    });
    expect(res.total, surname).toBe(1);
    const rec = recordSchema.parse(JSON.parse(res.rows[0]!.body));
    observedRoles.add(rec.persons[0]!.role);
  }
  expect(observedRoles).toEqual(expectedRoles);

  // Left-joined case 1700-06-11_510 (missing Ting.Nyckel 9999) has Paragraf fields without Ting volume.
  const leftJoined = executeSearchQuery({
    path: dbPath,
    match: tokenMatch('last_name', 'Klemensson'),
    limit: 10,
    offset: 0,
  });
  const leftRec = recordSchema.parse(JSON.parse(leftJoined.rows[0]!.body));
  expect(leftRec).toMatchObject({
    record_id: 'se_vastra_harad_court:1700-06-11_510',
    event_date: { raw: '1700-06-11', year: 1700, month: 6, day: 11 },
    details: { subject: 'Tvist diverse', arkivdigital_page: '1210' },
  });
  expect(leftRec.details).not.toHaveProperty('volume');

  // case_records hit for multi-person case 1700-01-22_30 passes getRecordTool.output!
  const fullCase = executeRecordQuery({
    mode: 'record',
    dbPath,
    recordId: 'se_vastra_harad_court:1700-01-22_30',
  });
  expect(fullCase.found).toBe(true);
  if (fullCase.found) {
    const validated = parseGetRecordPayload(
      'se_vastra_harad_court',
      vastraHaradSource.publisher,
      'se_vastra_harad_court:1700-01-22_30',
      fullCase.body,
    );
    expect(validated.persons).toHaveLength(4);
    expect(validated.persons?.[0]).toMatchObject({
      name: 'Per Andersson',
      roles: [{ value: 'Kärande', label_en: 'plaintiff' }],
      category: { value: 'M', label_en: 'military' },
      note: 'Avliden ca 1658. Skrivet "Herr". Skrivit attest 1644.',
    });
    expect(validated.citation).toMatchObject({
      publisher: vastraHaradSource.publisher,
      volume: 'E VII AAAC:85',
      arkivdigital_volume: '190362',
      arkivdigital_page: '950',
    });
  }

  // Nameless agenda case 1700-01-22_10 is omitted from search yet retrievable with its note in case_records!
  const agendaCase = executeRecordQuery({
    mode: 'record',
    dbPath,
    recordId: 'se_vastra_harad_court:1700-01-22_10',
  });
  expect(agendaCase.found).toBe(true);
  if (agendaCase.found) {
    const validated = parseGetRecordPayload(
      'se_vastra_harad_court',
      vastraHaradSource.publisher,
      'se_vastra_harad_court:1700-01-22_10',
      agendaCase.body,
    );
    expect(validated.persons).toEqual([]);
    expect(validated.event).toMatchObject({
      notes: ['Pålysning av tinget och förmaningar.'],
    });
  }

  // Miss returns found: false.
  expect(
    executeRecordQuery({ mode: 'record', dbPath, recordId: 'se_vastra_harad_court:missing' }),
  ).toEqual({
    found: false,
  });

  // Broken join (Person.ParagrafId only matches Paragraf.ParagrafId, NOT Paragraf.Id) throws SourceIdentityError!
  const wrongJoinPerson = cp1252([
    'Id;Nr;Roll;Kategori;Titel;Fnamn;Enamn;Socken;Plats;Anteckning;ParagrafId',
    '3;1;Kärande;M;Soldat;Per;Andersson;Hultsjö;Böllingetorp;;801',
  ]);
  const brokenArchive = zip({
    'Csv/Ting.csv': tingCsv,
    'Csv/Paragraf.csv': paragrafCsv,
    'Csv/Person.csv': wrongJoinPerson,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(brokenArchive)),
  );
  const brokenStore = sourceStore(join(tempDir, 'vastra-broken.sqlite'), { caseRecords: true });
  try {
    const gen = mirrorSync(
      [fixtureFile(vastraHaradFiles[0]!, brokenArchive)],
      'court case',
      undefined,
      {
        readFileRows: vastraHaradHook.readFileRows,
        store: brokenStore,
      },
    )({ mode: 'init', signal: signal() });
    await expect(gen.next()).rejects.toThrow(SourceIdentityError);
  } finally {
    await brokenStore.close();
  }
});

it('reads headerless 7-column Faangrullor.csv, indexes surname aliases, clamps roll years to [1810, 1900], and rejects wrong widths', async () => {
  const prisonCsv = cp1252([
    'Abrahamsson el Hägglund;Marcus;47;Lidens sn. V-norrland  ;Stöld;79;1868',
    'Abelsen;Reinert Elert Olai;28;Bergen, Norge;Försvarslös;22;1877',
    'Andersdotter;Stina Lucia;75;Orrviken, Sunne sn;Kringstrykande;10-08;1842',
    'Afvelsson se Svensson;Carl Gustaf Se svensson;;;;;',
    // Typo year 1990 and malformed years (185, 0) stay in raw only!
    'Typoansson;Per;30;Ströms sn;Stöld;14;1990',
    'Malformedsson;Olof;25;Offerdals sn.;Fylleri;5;185',
    'Zerosson;Nils;40;Hallens sn.;Fylleri;9;0',
  ]);
  const file = fixtureFile(ostersundPrisonFiles[0]!, prisonCsv);
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(prisonCsv)),
  );

  const dbPath = join(tempDir, 'prison.sqlite');
  const store = sourceStore(dbPath);
  try {
    const mirror = defineMirror({
      name: 'se_ostersund_prison',
      store,
      sync: mirrorSync([file], 'prison register', undefined, {
        readFileRows: ostersundPrisonHook.readFileRows,
        store,
      }),
    });
    await mirror.runSync({ mode: 'init', signal: signal() });
    // Row 0 is NOT eaten as a header -> all 7 rows ingested!
    expect(verifiedFileStats((await store.readState()).checkpoint)).toEqual([
      { input: 7, accepted: 7 },
    ]);
    await verifyStore(store, 'se_ostersund_prison', 7, true);
  } finally {
    await store.close();
  }

  // Row 0 alias surname "Abrahamsson el Hägglund" matches both Abrahamsson and Hägglund!
  for (const surname of ['Abrahamsson', 'Hagglund']) {
    const hit = executeSearchQuery({
      path: dbPath,
      match: `${tokenMatch('first_name', 'Marcus')} AND ${tokenMatch('last_name', surname)}`,
      yearFrom: 1868,
      yearTo: 1868,
      limit: 10,
      offset: 0,
    });
    expect(hit.total, surname).toBe(1);
    expect(recordSchema.parse(JSON.parse(hit.rows[0]!.body))).toEqual({
      record_type: 'prison register',
      persons: [{ name: 'Marcus Abrahamsson el Hägglund', role: 'prisoner' }],
      event_date: { raw: '1868', year: 1868 },
      event_place: 'Östersund',
      details: {
        age: '47',
        residence: 'Lidens sn. V-norrland',
        offence: 'Stöld',
        date_or_number: '79',
        archive: 'Landsarkivet i Östersund (Riksarkivet)',
      },
    });
  }

  // Blank roll year row (Afvelsson se Svensson) omits event_date and indexes both surnames.
  const crossRef = executeSearchQuery({
    path: dbPath,
    match: tokenMatch('last_name', 'Svensson'),
    limit: 10,
    offset: 0,
  });
  expect(crossRef.total).toBe(1);
  expect(JSON.parse(crossRef.rows[0]!.body)).not.toHaveProperty('event_date');

  // Typo year 1990 and malformed years (185, 0) stay in raw only (no year, excluded by year filter).
  for (const [surname, raw] of [
    ['Typoansson', '1990'],
    ['Malformedsson', '185'],
    ['Zerosson', '0'],
  ] as const) {
    const byName = executeSearchQuery({
      path: dbPath,
      match: tokenMatch('last_name', surname),
      limit: 10,
      offset: 0,
    });
    expect(byName.total, surname).toBe(1);
    expect(JSON.parse(byName.rows[0]!.body).event_date).toEqual({ raw });
    expect(
      executeSearchQuery({
        path: dbPath,
        match: tokenMatch('last_name', surname),
        yearFrom: 1,
        yearTo: 2100,
        limit: 10,
        offset: 0,
      }).total,
      surname,
    ).toBe(0);
  }

  // Wrong column width in headerless CSV fails loudly with SourceIdentityError.
  const badWidth = cp1252(['Only;Six;Columns;In;This;Row']);
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(badWidth)),
  );
  const badStore = sourceStore(join(tempDir, 'prison-bad.sqlite'));
  try {
    const gen = mirrorSync(
      [fixtureFile(ostersundPrisonFiles[0]!, badWidth)],
      'prison register',
      undefined,
      {
        readFileRows: ostersundPrisonHook.readFileRows,
        store: badStore,
      },
    )({ mode: 'init', signal: signal() });
    await expect(gen.next()).rejects.toThrow(SourceIdentityError);
  } finally {
    await badStore.close();
  }

  // Direct RowReader sanity check on boundary years 1810 and 1900.
  expect(
    ostersundPrison.project(
      {
        EFTERNAMN: 'A',
        FOERNAMN: 'B',
        AALDER: '',
        BONINGORT: '',
        BROTT: '',
        DATUM_NUMMER: '',
        RULLANS_AAR: '1810',
      },
      undefined,
    )?.record.event_date,
  ).toEqual({ raw: '1810', year: 1810 });
  expect(
    ostersundPrison.project(
      {
        EFTERNAMN: 'A',
        FOERNAMN: 'B',
        AALDER: '',
        BONINGORT: '',
        BROTT: '',
        DATUM_NUMMER: '',
        RULLANS_AAR: '1900',
      },
      undefined,
    )?.record.event_date,
  ).toEqual({ raw: '1900', year: 1900 });
});

it('reads Kurhuset kurhuset.csv with admission date, illness/discharge/archive details, non-ISO discharge raw fallback, and nameless filtering', async () => {
  const hospitalCsv = cp1252([
    'NUMMER;INSKRIVNINGSDATUM;FÖRNAMN;EFTERNAMN;ÅLDER;TITEL;FAMILJ;HEMORT, BY;HEMORT, SOCKEN;SJUKDOM;SJUKDOMSBESKRIVNING;SJUKDOMSBEHANDLING;UTSKRIVNINGSDATUM;UTSKRIVNINGSSTATUS;VÅRDTID;ANMÄRKNING;ARKIV;VOLYM',
    '1;1817-08-28;Kerstin;Jonsdotter;18 år;;;Mårdsjön;Stugun;Syfilis;Stora sårnader på kroppen.;Kvicksilverkur;1818-01-08;Frisk;133 dagar;Tidigare vårdad;ÖLA/11198;48',
    '11;1817-08-30;Johan;Jonasson;16 år;;;Trusta;Rödön;Syfilis;Stora sår på högra låret.;;1818-02-16;Förbättrad;170 dagar;;ÖLA/11198;48',
    '13;1817-10-16;Anna;;33 år;Torparen Anders Anderssons hustru.;;Slotte ;Alsen;Syfilis;Veneriska sårnader i halsen.;;Förbättrad;Förbättrad;36 dagar;;ÖLA/11198;48',
    '15;1820------;Anders;Eriksson;51 år;Torpare;Dottern Anna 6 år;Krokom;Rödön;Syfilis;Veneriska chancer i halsen.;;DDD?-DD-DD;Obotad;47 dagar;;ÖLA/11198;48',
    // Nameless row (52 exist in full file): omitted from records!
    '99;1818-01-01;;;20 år;;;Mårdsjön;Stugun;Syfilis;;;1818-02-01;Frisk;31 dagar;;ÖLA/11198;48',
  ]);
  const file = fixtureFile(ostersundHospitalFiles[0]!, hospitalCsv);
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(hospitalCsv)),
  );

  const dbPath = join(tempDir, 'hospital.sqlite');
  const store = sourceStore(dbPath);
  try {
    const mirror = defineMirror({
      name: 'se_ostersund_hospital',
      store,
      sync: mirrorSync([file], 'hospital register', undefined, {
        readFileRows: ostersundHospitalHook.readFileRows,
        store,
      }),
    });
    await mirror.runSync({ mode: 'init', signal: signal() });
    // 5 rows input: 1 nameless omitted -> 4 accepted!
    expect(verifiedFileStats((await store.readState()).checkpoint)).toEqual([
      { input: 5, accepted: 4 },
    ]);
    await verifyStore(store, 'se_ostersund_hospital', 4, true);
  } finally {
    await store.close();
  }

  // Full admission record with all fields + translated Frisk -> recovered.
  const kerstin = executeSearchQuery({
    path: dbPath,
    match: `${tokenMatch('first_name', 'Kerstin')} AND ${tokenMatch('last_name', 'Jonsdotter')} AND ${tokenMatch('place', 'Mardsjon')} AND ${tokenMatch('place', 'Stugun')}`,
    yearFrom: 1817,
    yearTo: 1817,
    limit: 10,
    offset: 0,
  });
  expect(kerstin.total).toBe(1);
  const kerstinRec = recordSchema.parse(JSON.parse(kerstin.rows[0]!.body));
  expect(kerstinRec).toEqual({
    record_type: 'hospital register',
    persons: [{ name: 'Kerstin Jonsdotter', role: 'patient' }],
    event_date: { raw: '1817-08-28', year: 1817, month: 8, day: 28 },
    event_place: 'Östersund',
    details: {
      entry_number: '1',
      age: '18 år',
      residence: 'Mårdsjön, Stugun',
      illness: 'Syfilis',
      illness_description: 'Stora sårnader på kroppen.',
      treatment: 'Kvicksilverkur',
      discharge_date: { raw: '1818-01-08', year: 1818, month: 1, day: 8 },
      discharge_status: 'recovered',
      discharge_status_original: 'Frisk',
      length_of_stay: '133 dagar',
      remarks: 'Tidigare vårdad',
      archive: 'ÖLA/11198',
      volume: '48',
    },
  });

  // Given-name-only row (Anna) and non-ISO discharge date "Förbättrad" preserved in raw.
  const anna = executeSearchQuery({
    path: dbPath,
    match: `${tokenMatch('first_name', 'Anna')} AND ${tokenMatch('place', 'Alsen')}`,
    limit: 10,
    offset: 0,
  });
  expect(anna.total).toBe(1);
  expect(JSON.parse(anna.rows[0]!.body)).toMatchObject({
    persons: [{ name: 'Anna', role: 'patient' }],
    details: {
      title: 'Torparen Anders Anderssons hustru.',
      discharge_date: { raw: 'Förbättrad' },
      discharge_status: 'improved',
      discharge_status_original: 'Förbättrad',
    },
  });

  // Partial admission date `1820------` parses year 1820; `DDD?-DD-DD` stays in raw only; Obotad -> not cured.
  const anders = executeSearchQuery({
    path: dbPath,
    match: `${tokenMatch('last_name', 'Eriksson')} AND ${tokenMatch('place', 'Rodon')}`,
    yearFrom: 1820,
    yearTo: 1820,
    limit: 10,
    offset: 0,
  });
  expect(anders.total).toBe(1);
  expect(JSON.parse(anders.rows[0]!.body)).toMatchObject({
    event_date: { raw: '1820------', year: 1820 },
    details: {
      family: 'Dottern Anna 6 år',
      discharge_date: { raw: 'DDD?-DD-DD' },
      discharge_status: 'not cured',
      discharge_status_original: 'Obotad',
    },
  });

  // Pagination & offset past end on Rödön (2 patients: Johan and Anders).
  const page1 = executeSearchQuery({
    path: dbPath,
    match: tokenMatch('place', 'Rodon'),
    limit: 1,
    offset: 0,
  });
  expect(page1.total).toBe(2);
  expect(page1.rows).toHaveLength(1);
  expect(
    executeSearchQuery({
      path: dbPath,
      match: tokenMatch('place', 'Rodon'),
      limit: 1,
      offset: 5,
    }),
  ).toEqual({ total: 2, rows: [] });

  // Direct RowReader rejects blank names.
  expect(
    ostersundHospital.project(
      Object.fromEntries([...ostersundHospital.columns].map((c) => [c, ''])),
      undefined,
    ),
  ).toBeUndefined();
});

it('routes se_medelstad_court and se_vastra_harad_court through genealogy_get_record with full contract parity and typed errors (#66)', async () => {
  vi.stubEnv('GENEALOGY_MIRROR_PATH', tempDir);
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);

  const root = mirrorRoot();
  const generation = newGeneration();
  const genDir = join(root, generation);
  await mkdir(genDir, { recursive: true });

  // Build published Medelstad and Västra härad SQLite stores with case_records.
  const medelstadArchive = zip({
    'csv/maal.csv': cp1252([
      'Loepnr;Maal_referat',
      '668002;1 ting. Måns Börjesson mot Sven Månsson om 74 dr.',
    ]),
    'csv/personposter.csv': cp1252([
      'Löpnr;FEnamnTitel;PlatsFörsamling;Norm_förnamn;Normefternamn;Norm_titel;Normplats;Norm_församling;Ting_dag;Ting_typ;Mål_nr;Mål_typ',
      '668002;Måns Buesson;Tolsebo Edestad;Måns;Börjesson;Bonde;Tolsebo;Edestad;1668-02-14;VT;(2);Ersättning',
      '668002;Suend Monnsson;Suenstorp Ronneby;Sven;Månsson;;Svenstorp;Ronneby;1668-02-14;VT;(2);Ersättning',
    ]),
  });
  const medelstadFile = fixtureFile(medelstadFiles[0]!, medelstadArchive);
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(medelstadArchive)),
  );
  const medStore = sourceStore(join(genDir, 'se_medelstad_court.sqlite'), { caseRecords: true });
  try {
    await defineMirror({
      name: 'se_medelstad_court',
      store: medStore,
      sync: mirrorSync([medelstadFile], 'court case', undefined, {
        readFileRows: medelstadHook.readFileRows,
        store: medStore,
      }),
    }).runSync({ mode: 'init', signal: signal() });
  } finally {
    await medStore.close();
  }

  const vastraArchive = zip({
    'Csv/Ting.csv': cp1252([
      'Nyckel;Volym;Ting;ADVolym;Sakore;Paragraf',
      '3000;E VII AAAC:85;Ordinarie vinterting i Vrigstad.;190362;710;True',
    ]),
    'Csv/Paragraf.csv': cp1252([
      'Id;Datum;Nr;Arende;ParagrafId;ADSida;Nyckel',
      '1700-01-22_30;1700-01-22;3;Beskyllning för stöld;801;950;3000',
    ]),
    'Csv/Person.csv': cp1252([
      'Id;Nr;Roll;Kategori;Titel;Fnamn;Enamn;Socken;Plats;Anteckning;ParagrafId',
      '3;1;Kärande;M;Soldat;Per;Andersson;Hultsjö;Böllingetorp;Notis;1700-01-22_30',
    ]),
  });
  const vastraFile = fixtureFile(vastraHaradFiles[0]!, vastraArchive);
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(vastraArchive)),
  );
  const vastraStore = sourceStore(join(genDir, 'se_vastra_harad_court.sqlite'), {
    caseRecords: true,
  });
  try {
    await defineMirror({
      name: 'se_vastra_harad_court',
      store: vastraStore,
      sync: mirrorSync([vastraFile], 'court case', undefined, {
        readFileRows: vastraHaradHook.readFileRows,
        store: vastraStore,
      }),
    }).runSync({ mode: 'init', signal: signal() });
  } finally {
    await vastraStore.close();
  }

  const manifest = {
    version: schemaVersion,
    policyVersion,
    withholdLiving: true,
    cutoff: 1926,
    publishedAt: '2026-06-15T12:00:00.000Z',
    sources: {
      se_medelstad_court: {
        storage: generation,
        total: 2,
        asOf: medelstadFile.date,
        files: [medelstadFile],
        fileCounts: [{ input: 2, accepted: 2, excluded: 0 }],
      },
      se_vastra_harad_court: {
        storage: generation,
        total: 1,
        asOf: vastraFile.date,
        files: [vastraFile],
        fileCounts: [{ input: 1, accepted: 1, excluded: 0 }],
      },
    },
  };
  await writeFile(join(genDir, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(root, 'active.json'), JSON.stringify(generation));

  // 1. Valid hits for both court prefixes pass output schema and content[]/structuredContent parity.
  const medHit = await runToolContract(getRecordTool, { record_id: 'se_medelstad_court:668002' });
  expectParity(medHit);
  const medParsed = getRecordTool.output.parse(medHit.structuredContent);
  expect(medParsed).toMatchObject({
    source: 'se_medelstad_court',
    record_id: 'se_medelstad_court:668002',
    found: true,
    citation: { publisher: medelstadSource.publisher, case_id: '668002' },
    persons: [
      expect.objectContaining({ name: 'Måns Börjesson' }),
      expect.objectContaining({ name: 'Sven Månsson' }),
    ],
  });

  const medPage = await runToolContract(getRecordTool, {
    record_id: 'se_medelstad_court:668002',
    limit: 1,
    offset: 1,
  });
  expectParity(medPage);
  expect(medPage.structuredContent).toMatchObject({
    persons_total: 2,
    links_total: 0,
    persons: [{ name: 'Sven Månsson' }],
  });

  const vastraHit = await runToolContract(getRecordTool, {
    record_id: 'se_vastra_harad_court:1700-01-22_30',
  });
  expectParity(vastraHit);
  const vastraParsed = getRecordTool.output.parse(vastraHit.structuredContent);
  expect(vastraParsed).toMatchObject({
    source: 'se_vastra_harad_court',
    record_id: 'se_vastra_harad_court:1700-01-22_30',
    found: true,
    citation: { publisher: vastraHaradSource.publisher, volume: 'E VII AAAC:85' },
    persons: [expect.objectContaining({ name: 'Per Andersson' })],
  });

  // 2. Misses return `{ found: false, guidance }` with parity.
  for (const [source, id] of [
    ['se_medelstad_court', 'se_medelstad_court:999999'],
    ['se_vastra_harad_court', 'se_vastra_harad_court:missing'],
  ] as const) {
    const miss = await runToolContract(getRecordTool, { record_id: id });
    expectParity(miss);
    expect(getRecordTool.output.parse(miss.structuredContent)).toMatchObject({
      source,
      record_id: id,
      found: false,
      guidance: expect.stringContaining(`source=${source}`),
    });
  }

  // 3. Malformed court IDs fail with `invalid_identifier` before touching the mirror.
  for (const badId of [
    'se_medelstad_court:',
    'se_medelstad_court:   ',
    'se_medelstad_court:668 002',
    'se_medelstad_court:668\x00002',
    'se_vastra_harad_court:',
    'se_vastra_harad_court:../etc',
    'se_vastra_harad_court:1700:30',
  ]) {
    const bad = await runToolContract(getRecordTool, { record_id: badId });
    expect(bad, badId).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.InvalidParams,
          data: { reason: 'invalid_identifier' },
        },
      },
    });
  }

  // 4. `mirror_disabled` returns ServiceUnavailable with declared recovery hint.
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'false');
  const disabled = await runToolContract(getRecordTool, {
    record_id: 'se_medelstad_court:668002',
  });
  expect(disabled).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: {
          reason: 'mirror_disabled',
          recovery: { hint: expect.stringContaining('Select an available live source') },
        },
      },
    },
  });
  expect(resultText(disabled)).toContain('mirror_disabled');

  // 5. `mirror_not_ready` returns ServiceUnavailable when snapshot is missing.
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.stubEnv('GENEALOGY_MIRROR_PATH', join(tempDir, 'empty-mirror'));
  const notReady = await runToolContract(getRecordTool, {
    record_id: 'se_vastra_harad_court:1700-01-22_30',
  });
  expect(notReady).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: {
          reason: 'mirror_not_ready',
          recovery: { hint: expect.stringContaining('Initialize a compatible mirror') },
        },
      },
    },
  });
  expect(resultText(notReady)).toContain('mirror_not_ready');
}, 20_000);
