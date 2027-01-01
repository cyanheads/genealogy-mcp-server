/**
 * @fileoverview Reviewed CSV files through the actual sync, SQLite search and MCP surfaces.
 * @module tests/mirror/archives
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineMirror } from '@cyanheads/mcp-ts-core/mirror';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import {
  archiveFiles,
  archiveSources,
  sessionsFile,
} from '../../src/services/mirror/archives/manifest.js';
import { executeSearchQuery } from '../../src/services/mirror/mirror-query-worker.js';
import * as reader from '../../src/services/mirror/mirror-reader.js';
import {
  getSourceHook,
  mirrorRoot,
  newGeneration,
  policyVersion,
  publishJson,
  type SourceSnapshot,
  schemaVersion,
} from '../../src/services/mirror/mirror-snapshot.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { sourceStore, verifyStore } from '../../src/services/mirror/mirror-store.js';
import { mirrorSync, verifiedFileStats } from '../../src/services/mirror/mirror-sync.js';
import { expectInvalid, expectParity, search } from '../records/fixtures.js';
import { archivalFixture } from './archival-fixtures.js';
import { zip } from './archive-fixture.js';
import { read, words } from './row-fixture.js';

let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'genealogy-csv-'));
  vi.stubEnv('GENEALOGY_MIRROR_PATH', directory);
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  const generation = newGeneration(),
    root = mirrorRoot(),
    folder = join(root, generation);
  await mkdir(folder, { recursive: true });
  const responses = new Map<string, Buffer>();
  function sample(file: MirrorFile) {
    const bytes = archivalFixture(file, zip);
    if (!bytes) throw Error(file.layout);
    responses.set(file.item, bytes);
    return { ...file, bytes: bytes.length, md5: createHash('md5').update(bytes).digest('hex') };
  }
  vi.stubGlobal('fetch', async (url: URL) => {
    const bytes = responses.get(url.href);
    if (!bytes) throw Error(url.hostname);
    return new Response(new Uint8Array(bytes));
  });
  vi.spyOn(reader, 'readMirrorRows').mockImplementation(async (query) => executeSearchQuery(query));
  const sources: Record<string, SourceSnapshot> = Object.create(null);
  const lookup = sample(sessionsFile);
  for (const file of archiveFiles.map(sample)) {
    const id = file.source;
    const hook = getSourceHook(id);
    const descriptor = archiveSources.find((s) => s.id === id);
    if (!descriptor) throw Error(id);
    const store = sourceStore(join(folder, `${id}.sqlite`));
    try {
      const sync = mirrorSync([file], descriptor.kind, 1926, {
        store,
        readFileRows: hook?.readFileRows,
        auxiliaryFiles: hook?.auxiliaryFiles ? [lookup] : [],
      });
      const mirror = defineMirror({ name: id, store, sync });
      await mirror.runSync({ mode: 'init', signal: new AbortController().signal });
      const total = await store.count();
      const fileCounts = verifiedFileStats((await store.readState()).checkpoint).map(
        ({ input, accepted }) => ({ input, accepted, excluded: input - accepted }),
      );
      if (id === 'wa_biographical_index')
        expect(fileCounts).toEqual([{ input: 7, accepted: 3, excluded: 4 }]);
      await verifyStore(store, id, total, true);
      sources[id] = { storage: generation, total, files: [file], fileCounts, asOf: file.date };
    } finally {
      await store.close();
    }
  }
  await publishJson(join(folder, 'manifest.json'), {
    version: schemaVersion,
    policyVersion,
    withholdLiving: true,
    cutoff: 1926,
    publishedAt: new Date().toISOString(),
    sources,
  });
  await publishJson(join(root, 'active.json'), generation);
});
afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (directory) await rm(directory, { recursive: true, force: true });
});

it.each([
  {
    source: 'uk_transportation_registers',
    params: { last_name: 'Thomas', first_name: 'Atkins', ship: 'Sea Park' },
    expected: { dp_id: 'btr1', license: 'CC BY 4.0', ajcp_tna: 'HO11' },
  },
  {
    source: 'uk_habitual_criminals',
    params: { last_name: 'Abbiss', year_from: 1881, year_to: 1881, place: 'Stafford' },
    expected: { event_type: 'liberation', license: 'CC BY-NC 4.0', birth_date: { year: 1864 } },
  },
  {
    source: 'uk_middlesex_prisoners',
    params: { last_name: 'Cook', place: 'Clerkenwell', birth_year_to: 1818 },
    expected: { prison: 'New Prison', estimated_birth_year: '1818–1819' },
  },
  {
    source: 'uk_middlesex_criminal_registers',
    params: { last_name: 'Aurobus', birth_year_from: 1755 },
    expected: { ll_image_ref: 'NAHOCR700000006', estimated_birth_year: '1754–1755' },
  },
  {
    source: 'uk_old_bailey_judges_reports',
    params: { last_name: 'Mercer', year_from: 1784 },
    expected: { recommendation: 'for mercy', estimated_birth_year: '1765–1766' },
  },
  {
    source: 'fr_leonore',
    params: { last_name: 'Delahache', place: 'Nancy', year_to: 1872, birth_year_from: 1872 },
    expected: { last_name: 'AARON', id_wikidata: 'Q55504196', event_type: 'birth' },
  },
  {
    source: 'ie_galway_burials',
    params: { first_name: 'Mary', place: 'Labane' },
    expected: { object_id: '27', inscription: 'IN MEMORY\nOF MARY' },
  },
  {
    source: 'se_sbl',
    params: { last_name: 'Sjoblom', place: 'Stockholm', year_from: 1989, birth_year_to: 1927 },
    expected: { article_id: '5980', last_name: 'Sjöblom' },
  },
  {
    source: 'wa_biographical_index',
    params: { first_name: 'Charles', last_name: 'Austin', place: 'York, WA', year_to: 1865 },
    expected: {
      event_type: 'baptism',
      card_number: 'A2417',
    },
  },
])(
  'reads $source with source filters and citations on both surfaces',
  async ({ source, params, expected }) => {
    const page = await search({ source, ...params });
    expect(page.total).toBe(1);
    expect(page.records[0]?.details).toMatchObject({
      ...expected,
      publisher: expect.any(String),
      release: { file: expect.any(String) },
    });
  },
);

it.each([
  ['uk_transportation_registers', 'Atkins', 'Thomas', 'Atkins Bishop Thomas'],
  ['uk_transportation_registers', 'Caleb', 'William', 'Caleb William'],
  ['uk_middlesex_prisoners', 'John', 'Cook', 'JOHN COOK'],
  ['fr_leonore', 'Georges', 'Delahache', 'Georges DELAHACHE'],
] as const)(
  'matches a complete recorded alias on %s for %s %s',
  async (source, first_name, last_name, record) => {
    const result = await runToolContract(matchRecordsTool, {
      sources: [source],
      person: { first_name, last_name },
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      matches: [
        {
          comparison: expect.arrayContaining([
            expect.objectContaining({ field: 'name', record, status: 'agrees' }),
          ]),
        },
      ],
    });
  },
);

it('never combines the given name of one alias with the surname of another', async () => {
  const result = await runToolContract(matchRecordsTool, {
    sources: ['uk_transportation_registers'],
    person: { first_name: 'Atkins', last_name: 'William' },
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    matches: [
      {
        person_name: 'William Thomas',
        comparison: expect.arrayContaining([
          expect.objectContaining({ field: 'name', status: 'conflicts' }),
        ]),
      },
    ],
  });
});

it('reads English departure months and keeps partial dates partial', () => {
  const fields = {
    surname: 'Reeves',
    transported_year: '1853',
    transported_month: 'December',
    transported_day: '30',
    date_transported: '30 December 1853',
  };
  expect(read('uk_transportation_registers', fields)?.record.event_date).toEqual({
    raw: '30 December 1853',
    year: 1853,
    month: 12,
    day: 30,
  });
  expect(
    read('uk_transportation_registers', {
      ...fields,
      transported_month: '',
      date_transported: '1853',
    })?.record.event_date,
  ).toEqual({ raw: '1853', year: 1853 });
});

it('keeps unknown dates out of bounded queries, excludes reservations and respects the page cap', async () => {
  const source = 'ie_galway_burials';
  const result = await search({ source, last_name: 'Burke', limit: 2000 });
  expect(result.total).toBe(2);
  expect(result.limit).toBe(1000);
  expect(result.records[1]?.event_date).toBeUndefined();
  expect((await search({ source, last_name: 'Burke', year_to: 2020 })).total).toBe(1);
  expect((await search({ source, last_name: 'Connors' })).total).toBe(0);
  expectInvalid(
    await runToolContract(searchRecordsTool, { source, last_name: 'Burke', ship: 'Sea Park' }),
    'Filter ship',
    'unsupported_filter',
  );
});
it('pages dossiers in source order including non-ISO dates', async () => {
  const q = { source: 'fr_leonore', last_name: 'Aaron', limit: 1 };
  expect(await search(q)).toMatchObject({
    total: 2,
    next_offset: 1,
    records: [{ details: { id_legionnaire: '3' } }],
  });
  expect(await search({ ...q, offset: 1 })).toMatchObject({
    has_more: false,
    records: [{ event_date: { year: 1876, month: 6, day: 16 } }],
  });
  expect(await search({ ...q, offset: 3 })).toMatchObject({
    total: 2,
    records: [],
    has_more: false,
  });
});

it('withholds young descendants before indexing text, names or scan links', async () => {
  const source = 'wa_biographical_index';
  const page = await search({ source, last_name: 'Austin' });
  expect(page.total).toBe(2);
  expect(JSON.stringify(page)).not.toMatch(/Eleanor|COLE|A2420|HARRIS|A2418/u);
  expect((await search({ source, last_name: 'Austin', place: 'Harris' })).total).toBe(0);
  expect((await search({ source, last_name: 'Adams' })).records[0]?.details.continuations).toEqual([
    expect.objectContaining({ card_number: 'A2416' }),
  ]);
  expect(page.records[0]?.event_date?.status).toBe('uncertain');
  expect(page.records[0]?.details.birth_date).toBeUndefined();
  expect((await search({ source, first_name: 'Anne' })).total).toBe(0);
  expect((await search({ source, last_name: 'Austin', place: 'COLE' })).total).toBe(0);
  const card = { 'Card number': 'M0800', 'Card text': 'McCUSKER Catherine b. 1944' };
  expect(read(source, card, 1926)).toBeUndefined();
  expect(words(read(source, card)?.last)).toBe('mccusker');
  expect(read(source, { ...card, 'Card text': 'McCUSKER Catherine b1944' }, 1926)).toBeUndefined();
  expect(
    read(
      source,
      { ...card, 'Card text': 'McCUSKER Catherine b. 1877, child Mary b. 1937WA' },
      1926,
    ),
  ).toBeUndefined();
  expect(
    read(
      source,
      { ...card, 'Card text': 'GENERAL INFORMATION/ Information from WABI files.' },
      1926,
    ),
  ).toBeUndefined();
  expect(
    read(source, { ...card, 'Card text': 'BARRY Honora. Daughter of John b. 1842' }, 1926)?.record
      .event_date,
  ).toBeUndefined();
});

it.each(['m.', 'married', 'm (1) Smith (2)'])(
  'applies the marriage cutoff to nested %s dates',
  (label) => {
    const project = (year: number, cutoff?: number) =>
      read(
        'wa_biographical_index',
        {
          'Card number': 'M0800',
          'Card text': `McCUSKER Catherine b. 1880, child Mary ${label} 1.2.${year} John`,
        },
        cutoff,
      );
    expect(project(1942, 1927)).toBeDefined();
    expect(project(1943, 1927)).toBeUndefined();
    expect(project(1943, 1928)).toBeDefined();
    expect(project(1943)).toBeDefined();
  },
);

it('keeps birth evidence separate from an ambiguous release date or an activity period', () => {
  const release = { surname: 'Jones', liberation: '2/1/40' };
  expect(read('uk_habitual_criminals', release, 1926)).toBeUndefined();
  expect(
    read('uk_habitual_criminals', { ...release, yearBirth: '1852' }, 1926)?.record.event_date,
  ).toEqual({ raw: '2/1/40' });
  expect(
    read('uk_habitual_criminals', { ...release, liberation: '2/1/20', yearBirth: '1930' }, 1926),
  ).toBeUndefined();
  const person = {
    'Type of article': 'Person article',
    Surname: 'Cecilia',
    'Prefix to year of death': 'levde på',
    'Year of death': '1000',
    'Year of birth': '0000',
  };
  expect(read('se_sbl', person)?.record.event_date).toEqual({
    raw: 'levde på 1000',
    status: 'levde på',
  });
  expect(read('se_sbl', person, 1926)).toBeUndefined();
  const historical = read(
    'se_sbl',
    { ...person, 'Prefix to year of death': '', 'Year of death': '1607/08' },
    1926,
  );
  expect(historical?.record.event_date).toEqual({ raw: '1607/08', status: 'uncertain' });
  expect(
    read('se_sbl', { ...person, 'Year of birth': '1861' }, 1926)?.record.event_date?.year,
  ).toBeUndefined();
});

it('does not index a fragment, contradictory chronology, or shared words as a death date', () => {
  const source = 'ie_galway_burials';
  const row = {
    Surname: 'Connolly',
    'Date of Birth (Year)': '1979',
    'Date of Death (Year)': '1966',
    Inscription: 'IN MEMORY\nOF JOHN',
  };
  const conflict = read(source, row);
  expect(conflict?.record.event_date).toEqual({ raw: '1966', status: 'conflicting dates' });
  expect(conflict?.record.details.birth_date).toEqual({ raw: '1979' });
  expect(
    read(source, { ...row, 'Date of Death (Year)': '192', 'Age at Death': '1995' }),
  ).toBeUndefined();
  expect(
    read(source, { ...row, Surname: 'Unknown ', 'First Name': 'NOT RECORDED' }),
  ).toBeUndefined();
  expect(
    read(source, { ...row, 'Date of Death (Year)': '0', 'Age at Death': '76' })?.record.event_date,
  ).toBeUndefined();
});

it('uses independent names and dates from dossiers without inventing awards or deaths', () => {
  const row = { nom: 'ABADIE', prenoms: 'Barthélemy', date_naissance: '1781-01-29' };
  expect(read('fr_leonore', row, 1926)?.record.event_date?.year).toBe(1781);
  expect(
    read('fr_leonore', { ...row, date_naissance: '1935-11-10' }, 1926)?.record.event_date?.year,
  ).toBe(1935);
  expect(
    read('fr_leonore', { ...row, date_naissance: '' }, 1926)?.record.event_date,
  ).toBeUndefined();
});
