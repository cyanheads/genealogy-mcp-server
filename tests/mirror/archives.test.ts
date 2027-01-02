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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { archiveAliases } from '../../src/services/mirror/archives/aliases.js';
import {
  archiveFiles,
  archiveSources,
  sessionsFile,
} from '../../src/services/mirror/archives/manifest.js';
import { wabiHook } from '../../src/services/mirror/archives/wabi.js';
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

describe('characterization of existing archive alias and WABI parsing', () => {
  it('characterizes archiveAliases for transportation, MEPO6/1-7 RHC, Middlesex, and Léonore', () => {
    expect([
      ...archiveAliases('uk_transportation_registers', 'William, Caleb | Thomas, Atkins Bishop '),
    ]).toEqual([
      { first: 'Caleb', last: 'William' },
      { first: 'Atkins Bishop', last: 'Thomas' },
    ]);
    expect([...archiveAliases('uk_habitual_criminals', 'Murphy, Thomas')]).toEqual([
      { first: 'Thomas', last: 'Murphy' },
    ]);
    expect([
      ...archiveAliases('uk_habitual_criminals', 'Barr, Andrew ; Junks, William and Thomas, John'),
    ]).toEqual([
      { first: 'Andrew', last: 'Barr' },
      { first: 'William', last: 'Junks' },
      { first: 'John', last: 'Thomas' },
    ]);
    expect([...archiveAliases('uk_middlesex_prisoners', '(alias) JOHN COOK')]).toEqual([
      { first: 'JOHN', last: 'COOK' },
    ]);
    expect([...archiveAliases('fr_leonore', 'Georges DELAHACHE')]).toEqual([
      { first: 'Georges', last: 'DELAHACHE' },
    ]);
    expect([...archiveAliases('fr_leonore', 'chevalier de la Légion d’honneur')]).toEqual([]);
  });

  it('characterizes duplicate WABI card numbers, A2491/A2492 privacy, and A2538 exclusion', async () => {
    const { Readable } = await import('node:stream');
    const wabiFile = archiveFiles.find((file) => file.source === 'wa_biographical_index');
    if (!wabiFile?.members) throw new Error('Missing WABI manifest entry');
    const members: Record<string, Buffer> = Object.create(null);
    for (const member of wabiFile.members) {
      const padding = member === 'L-final_edited.csv' ? ',,,,,,,' : '';
      const rows =
        member === 'A-final.csv'
          ? [
              'A2491,"AYLING William Albert b 18.8.1900 (London) d 26.1.1972 (Bassenden) m. 25.3.1933 (Norseman) Evelyn Eleanor HUMPHRIES b 1907.",http://slwa.wa.gov.au/data/wabi/A/A2491.jpg',
              'A2492,"Eleanor Ivy b 1937- m. Ernest COLE. Lorraine Frances 1942- m. Edwin BARRINGTON",http://slwa.wa.gov.au/data/wabi/A/A2492.jpg',
              'A2538,"GENERAL INFORMATION/ Information from WABI files.",http://slwa.wa.gov.au/data/wabi/A/A2538.jpg',
            ]
          : member === 'B-final.csv'
            ? [
                'B5339,"BROUN Amelia 1834 - . dtr of Richard & Ann. m. 1854 William Henry LeMESURIER.",http://slwa.wa.gov.au/data/wabi/B/B5339.jpg',
                'B5339,"BRAYSHAW, J. York. Employed 2 T/L servants 1865 & 1870",http://slwa.wa.gov.au/data/wabi/B/B5339.jpg',
              ]
            : [];
      members[member] = Buffer.from(
        [`Card number,Card text,URL${padding}`, ...rows, ''].join('\n'),
      );
    }
    const bytes = zip(members);
    const file = {
      ...wabiFile,
      bytes: bytes.length,
      md5: createHash('md5').update(bytes).digest('hex'),
    };
    const projected = [];
    for await (const row of wabiHook.readFileRows!(file, Readable.from([bytes]), {
      auxiliaryFiles: [],
      cutoff: 1926,
      fileIndex: 0,
      kind: 'biographical index',
      signal: new AbortController().signal,
      store: undefined as never,
    })) {
      if (row) projected.push(row);
    }
    expect(projected.map((row) => row.record.details.card_number)).toEqual([
      'A2491',
      'B5339',
      'B5339',
    ]);
    expect(projected[0]?.record.details.continuations).toBeUndefined();
    expect(projected[1]?.record.url).toBeUndefined();
    expect(projected[2]?.record.url).toBeUndefined();
  });
});

describe('issue #157 + 157-A: Panopticon alias styles, leading or, and indicted prefixes', () => {
  it('parses MEPO6/8+ whole-name lists, standalone surnames, embedded or, and shape fallback without cross-pairing', () => {
    expect([
      ...archiveAliases(
        'uk_habitual_criminals',
        'George Bracegirdle, James Burns and Lewis Burns',
        'MEPO6/23',
      ),
    ]).toEqual([
      { first: 'George', last: 'Bracegirdle' },
      { first: 'James', last: 'Burns' },
      { first: 'Lewis', last: 'Burns' },
    ]);
    expect([
      ...archiveAliases(
        'uk_habitual_criminals',
        'Trevellyn, Henry Roberts, John Price, and Saml. Turner',
        'MEPO6/8',
      ),
    ]).toEqual([
      { first: undefined, last: 'Trevellyn' },
      { first: 'Henry', last: 'Roberts' },
      { first: 'John', last: 'Price' },
      { first: 'Saml.', last: 'Turner' },
    ]);
    expect([
      ...archiveAliases('uk_habitual_criminals', 'CarricK, Seymour, and George Budd', 'MEPO6/8'),
    ]).toEqual([
      { first: undefined, last: 'CarricK' },
      { first: undefined, last: 'Seymour' },
      { first: 'George', last: 'Budd' },
    ]);
    expect([...archiveAliases('uk_habitual_criminals', 'Brennan, Logan', 'MEPO6/8')]).toEqual([
      { first: undefined, last: 'Brennan' },
      { first: undefined, last: 'Logan' },
    ]);
    expect([
      ...archiveAliases('uk_habitual_criminals', 'Sarah or Esther Williams', 'MEPO6/8'),
    ]).toEqual([
      { first: 'Sarah', last: 'Williams' },
      { first: 'Esther', last: 'Williams' },
    ]);
    expect([
      ...archiveAliases(
        'uk_habitual_criminals',
        'Edward Craig or Cragg and Arthur Smith',
        'MEPO6/8',
      ),
    ]).toEqual([
      { first: 'Edward', last: 'Craig' },
      { first: 'Edward', last: 'Cragg' },
      { first: 'Arthur', last: 'Smith' },
    ]);
    expect([
      ...archiveAliases('uk_habitual_criminals', 'Robert Baker or Peacock', 'MEPO6/19'),
    ]).toEqual([
      { first: 'Robert', last: 'Baker' },
      { first: 'Robert', last: 'Peacock' },
    ]);
    expect([
      ...archiveAliases('uk_habitual_criminals', 'Stella Jackson or Winnie Robbins', 'MEPO6/27'),
    ]).toEqual([
      { first: 'Stella', last: 'Jackson' },
      { first: 'Winnie', last: 'Robbins' },
    ]);
    // Shape fallback when TNA_reference is omitted
    expect([
      ...archiveAliases('uk_habitual_criminals', 'George Bracegirdle, James Burns and Lewis Burns'),
    ]).toEqual([
      { first: 'George', last: 'Bracegirdle' },
      { first: 'James', last: 'Burns' },
      { first: 'Lewis', last: 'Burns' },
    ]);
    expect([
      ...archiveAliases('uk_habitual_criminals', 'Louis Burns and George Bracegirdle'),
    ]).toEqual([
      { first: 'Louis', last: 'Burns' },
      { first: 'George', last: 'Bracegirdle' },
    ]);
  });

  it('parses MEPO6/1-7 surname-first aliases, colons, embedded or, and leading or as given-only', () => {
    expect([...archiveAliases('uk_habitual_criminals', 'or Elizabeth', 'MEPO6/1')]).toEqual([
      { first: 'Elizabeth', last: undefined },
    ]);
    expect([...archiveAliases('uk_habitual_criminals', 'or Elizabeth')]).toEqual([
      { first: 'Elizabeth', last: undefined },
    ]);
    expect([
      ...archiveAliases('uk_habitual_criminals', 'or Sarah; Simpson, Ellen', 'MEPO6/2'),
    ]).toEqual([
      { first: 'Sarah', last: undefined },
      { first: 'Ellen', last: 'Simpson' },
    ]);
    expect([...archiveAliases('uk_habitual_criminals', 'or Francis or Frank', 'MEPO6/1')]).toEqual([
      { first: 'Francis', last: undefined },
      { first: 'Frank', last: undefined },
    ]);
    expect([
      ...archiveAliases(
        'uk_habitual_criminals',
        "Gardine, Emile; Scott, James: O'Donell, Roger; Thompson, Jas. or Henry",
        'MEPO6/1',
      ),
    ]).toEqual([
      { first: 'Emile', last: 'Gardine' },
      { first: 'James', last: 'Scott' },
      { first: 'Roger', last: "O'Donell" },
      { first: 'Jas.', last: 'Thompson' },
      { first: 'Henry', last: 'Thompson' },
    ]);
    expect([
      ...archiveAliases('uk_habitual_criminals', 'Johnson, Frederick or Alfred', 'MEPO6/1'),
    ]).toEqual([
      { first: 'Frederick', last: 'Johnson' },
      { first: 'Alfred', last: 'Johnson' },
    ]);
    expect([...archiveAliases('uk_transportation_registers', 'Groom, James or Thomas')]).toEqual([
      { first: 'James', last: 'Groom' },
      { first: 'Thomas', last: 'Groom' },
    ]);
  });

  it('parses Middlesex leading or/(or), comma lists, embedded or, and Indicted prefixes (157-A)', () => {
    expect([...archiveAliases('uk_middlesex_prisoners', 'or Fraser')]).toEqual([
      { first: undefined, last: 'Fraser' },
    ]);
    expect([...archiveAliases('uk_middlesex_prisoners', '(or) MORRIS')]).toEqual([
      { first: undefined, last: 'MORRIS' },
    ]);
    expect([...archiveAliases('uk_middlesex_prisoners', 'or George Cooke')]).toEqual([
      { first: 'George', last: 'Cooke' },
    ]);
    expect([
      ...archiveAliases('uk_middlesex_prisoners', 'Alias Jones, Newton, and Armstrong'),
    ]).toEqual([
      { first: undefined, last: 'Jones' },
      { first: undefined, last: 'Newton' },
      { first: undefined, last: 'Armstrong' },
    ]);
    expect([
      ...archiveAliases('uk_middlesex_prisoners', 'otherwise Nicolai Mavro or Mavrocordato'),
    ]).toEqual([
      { first: 'Nicolai', last: 'Mavro' },
      { first: 'Nicolai', last: 'Mavrocordato' },
    ]);
    expect([...archiveAliases('uk_middlesex_prisoners', 'Indicted as James Thompson')]).toEqual([
      { first: 'James', last: 'Thompson' },
    ]);
    expect([...archiveAliases('uk_middlesex_prisoners', 'Indicted as Edness')]).toEqual([
      { first: undefined, last: 'Edness' },
    ]);
    expect([
      ...archiveAliases('uk_middlesex_prisoners', 'Indicted in the name of George Glenny'),
    ]).toEqual([{ first: 'George', last: 'Glenny' }]);
  });

  it('indexes RHC leading or only in first (not last) and guards alias.last in panopticon identity()', () => {
    const row = read(
      'uk_habitual_criminals',
      {
        dp_id: 'rhc3147',
        TNA_reference: 'MEPO6/1',
        given: 'Mary Ann',
        surname: 'Royce',
        aliases: 'or Elizabeth',
        yearBirth: '1855',
        liberation: '1/2/82',
      },
      1926,
    );
    expect(words(row?.first)).toContain('elizabeth');
    expect(words(row?.last)).toBe('royce');
    expect(words(row?.last)).not.toContain('elizabeth');
    expect(row?.record.details.aliases).toBe('or Elizabeth');
  });
});

describe('issue #158 + 158-A: WABI headings, variants, periods, initials, and crossed-out prefixes', () => {
  it('parses prefixed-caps, parenthesized variants, period-after-surname, and crossed-out prefixes', () => {
    const adams = read(
      'wa_biographical_index',
      { 'Card number': 'A0252', 'Card text': 'ADAM(S) Mary b. 1809. Arr. 30.2.1830.' },
      1926,
    );
    expect(adams?.record.details.first_name).toBe('Mary');
    expect(words(adams?.last).split(' ')).toEqual(expect.arrayContaining(['adam', 'adams']));

    const ashcroft = read(
      'wa_biographical_index',
      { 'Card number': 'A2106', 'Card text': 'AS(H)CROFT James (John). b.1833.' },
      1926,
    );
    expect(ashcroft?.record.details.first_name).toBe('James');
    expect(words(ashcroft?.last).split(' ')).toEqual(
      expect.arrayContaining(['ascroft', 'ashcroft']),
    );

    const anketell = read(
      'wa_biographical_index',
      { 'Card number': 'A1477', 'Card text': 'ANKE(A)TELL John b. 1840.' },
      1926,
    );
    expect(anketell?.record.details.first_name).toBe('John');
    expect(words(anketell?.last).split(' ')).toEqual(
      expect.arrayContaining(['anketell', 'ankeatell']),
    );

    const mcdonnell = read(
      'wa_biographical_index',
      { 'Card number': 'M1080', 'Card text': 'McDON(N)ELL John c. 1838 - 17.4.1884.' },
      1926,
    );
    expect(mcdonnell?.record.details.first_name).toBe('John');
    expect(words(mcdonnell?.last).split(' ')).toEqual(
      expect.arrayContaining(['mcdonell', 'mcdonnell']),
    );

    // Multi-group nested variant expansion
    const johnstone = read(
      'wa_biographical_index',
      { 'Card number': 'IJ1548', 'Card text': 'JOHNS(T)ON(E) James. m. Hannah MURPHY.' },
      1926,
    );
    expect(johnstone?.record.details.first_name).toBe('James');
    expect(words(johnstone?.last).split(' ')).toEqual(
      expect.arrayContaining(['johnson', 'johnsone', 'johnston', 'johnstone']),
    );

    const barras = read(
      'wa_biographical_index',
      { 'Card number': 'B1157', 'Card text': 'BARRAS(?) Charles. Employed a T/L Servant 1866.' },
      1926,
    );
    expect(barras?.record.details.first_name).toBe('Charles');
    expect(barras?.record.details.last_name).toBe('BARRAS');
    expect(barras?.record.persons[0]?.name).toBe('Charles BARRAS');
    expect(words(barras?.last)).toBe('barras');

    const clewlow = read(
      'wa_biographical_index',
      { 'Card number': 'C3511', 'Card text': 'CLEWLOW(CLULOW) Charles 1817 - 14.4.1853.' },
      1926,
    );
    expect(clewlow?.record.details.first_name).toBe('Charles');
    expect(words(clewlow?.last).split(' ')).toEqual(expect.arrayContaining(['clewlow', 'clulow']));

    const teede = read(
      'wa_biographical_index',
      { 'Card number': 'T0613', 'Card text': 'TEEDE. Charles Bird 31.1.1848 - 20.7.1920.' },
      1926,
    );
    expect(teede?.record.details.first_name).toBe('Charles Bird');
    expect(teede?.record.details.last_name).toBe('TEEDE');

    // Non-name lead words after period keep first_name empty
    expect(
      read(
        'wa_biographical_index',
        { 'Card number': 'A1731', 'Card text': 'ARMSTRONG. To SA per C. W. Bradley 3.7.1857.' },
        1926,
      )?.record.details.first_name,
    ).toBeUndefined();
    expect(
      read(
        'wa_biographical_index',
        { 'Card number': 'A2026', 'Card text': '[crossed out]  SHIPTON. Arr. "TARTAR" 27.20.1862' },
        1926,
      )?.record.details.first_name,
    ).toBeUndefined();
    expect(
      read(
        'wa_biographical_index',
        { 'Card number': 'A2172', 'Card text': 'ASHWICK. Lost in bush near Port Lambert.' },
        1926,
      )?.record.details.first_name,
    ).toBeUndefined();

    // Prefixed-caps surnames
    for (const [text, expectedFirst, expectedLastToken] of [
      ['MacDONALD, John. Son of John Harford.', 'John', 'macdonald'],
      ['De VRIES J.... Dep for Singapore 31.7.1861.', 'J', 'devries'],
      ['Mc DONALD Toodyay 1380 Daniel Davenport.', undefined, 'mcdonald'],
      ['Du BOULAY Arthur Houssemayne 11.3.1843.', 'Arthur Houssemayne', 'duboulay'],
      ['LeGRAND Henry arr. 1860.', 'Henry', 'legrand'],
      ['Le MERCIER Marie Louise b. 1911.', 'Marie Louise', 'lemercier'],
      ['La MOTT Alexander Theodore.', 'Alexander Theodore', 'lamott'],
      ['Van HOESEN George Arr. 2.1844.', 'George', 'vanhoesen'],
    ] as const) {
      const row = read('wa_biographical_index', { 'Card number': 'X1', 'Card text': text }, 1926);
      expect(row?.record.details.first_name).toBe(expectedFirst);
      expect(words(row?.last).split(' ')).toContain(expectedLastToken);
    }

    // Non-list TitleCase, Given headings vs multi-comma child lists
    expect(
      read(
        'wa_biographical_index',
        { 'Card number': 'A1243', 'Card text': 'Anderson, Oscar. m. 29.8.1889 Louisa BRITTAIN.' },
        1926,
      )?.record.details,
    ).toMatchObject({ first_name: 'Oscar', last_name: 'Anderson' });
    expect(
      read(
        'wa_biographical_index',
        { 'Card number': 'A0437', 'Card text': 'Aher(n), Jeremiah b. 1844.' },
        1926,
      )?.record.details.first_name,
    ).toBe('Jeremiah');
    expect(
      read(
        'wa_biographical_index',
        { 'Card number': 'A1768', 'Card text': 'Elsie, Edward, Ethel. - m. K. G. WATSON' },
        1926,
      ),
    ).toBeUndefined();

    // Non-standard [crossed out] prefixes (Fold-in 158-A) without clipping prose
    expect(
      read(
        'wa_biographical_index',
        { 'Card number': 'G3293', 'Card text': 'Crossed out. WOOD Arthur Samuel c 1876.' },
        1926,
      )?.record.details,
    ).toMatchObject({ first_name: 'Arthur Samuel', last_name: 'WOOD' });
    expect(
      read(
        'wa_biographical_index',
        { 'Card number': 'A1596', 'Card text': '[crossedout] McVEIGH, Hugh. Perth.' },
        1926,
      )?.record.details,
    ).toMatchObject({ first_name: 'Hugh', last_name: 'McVEIGH' });
    expect(
      read(
        'wa_biographical_index',
        { 'Card number': 'A1865', 'Card text': '[crossed out} NORTH P. of Bunbury.' },
        1926,
      )?.record.details,
    ).toMatchObject({ first_name: 'P', last_name: 'NORTH' });
    expect(
      read(
        'wa_biographical_index',
        { 'Card number': 'X9', 'Card text': 'Crossed out to Perth 1860.' },
        1926,
      ),
    ).toBeUndefined();

    // Spaced apostrophe prefixes (O' NEIL, D' SUZA) and no-space-after-paren headings (BRYAN(T)John, BEARD(Y)Wm.)
    const oneil = read(
      'wa_biographical_index',
      {
        'Card number': 'O1117',
        'Card text':
          "O' NEIL Joseph son of John (labourer. m. 30.5.1881 (Frem C/E) Sarah Ann RILEY.",
      },
      1926,
    );
    expect(oneil?.record.details).toMatchObject({ first_name: 'Joseph', last_name: "O' NEIL" });
    expect(words(oneil?.last).split(' ')).toContain('oneil');

    const dsuza = read(
      'wa_biographical_index',
      {
        'Card number': 'D4039',
        'Card text': "D' SUZA Ranee Muriel Margaret (widow) b. 1895 (India)",
      },
      1926,
    );
    expect(dsuza?.record.details).toMatchObject({
      first_name: 'Ranee Muriel Margaret',
      last_name: "D' SUZA",
    });
    expect(words(dsuza?.last).split(' ')).toContain('dsuza');

    const bryant = read(
      'wa_biographical_index',
      {
        'Card number': 'B6152',
        'Card text': 'BRYAN(T)John. m. 5. 10. 1878 Cossack Margaret Agnes.',
      },
      1926,
    );
    expect(bryant?.record.details).toMatchObject({ first_name: 'John', last_name: 'BRYAN(T)' });
    expect(words(bryant?.last).split(' ')).toEqual(expect.arrayContaining(['bryan', 'bryant']));

    const beardy = read(
      'wa_biographical_index',
      {
        'Card number': 'L2634',
        'Card text':
          '[crossed out] BEARD(Y)Wm. TOODYAY 7313 Thomas Webster 13/12/66 Labr [crossed out]',
      },
      1926,
    );
    expect(beardy?.record.details).toMatchObject({ first_name: 'Wm', last_name: 'BEARD(Y)' });
    expect(words(beardy?.last).split(' ')).toEqual(expect.arrayContaining(['beard', 'beardy']));
  });

  it('does not treat uppercase initials B/D/M before a year as events while keeping genuine markers', () => {
    for (const [num, text] of [
      ['A2512', 'ELIOTT C.B. 1876 Medical officer, Geraldton.'],
      ['H1670', 'HARDY D.  1825-.  m. Perth 1,1845  A. STONER 1828-.'],
      ['C6456', '[crossed out]  LAWRENCE W. D.  1879 Irwin (Police Const)  [crossed out]'],
      ['F0669', '[crossed out]LOCKE E. C. B\n1884\nLockville 1888'],
      ['H4473', 'HERRING M 1834 (expiree). Arr " Lord Dalhousie" 28.12.1862.'],
      ['O0850', "[crossed out]O'KEEFE M. 1879 Albany (Pensioner)."],
      ['UVXYZ3828', '[crossed out]\nSTEIN B 1874 Perth bookbinder'],
    ] as const) {
      const row = read('wa_biographical_index', { 'Card number': num, 'Card text': text }, 1926);
      expect(row?.record.event_date, num).toBeUndefined();
      expect(row?.record.details.event_type, num).toBeUndefined();
    }

    const atkinson = read(
      'wa_biographical_index',
      {
        'Card number': 'A2326',
        'Card text': 'ATKINSON,  Reginald Cyril Everitt,   B. 4.12.1879 (New Zealand)',
      },
      1926,
    );
    expect(atkinson?.record.event_date).toEqual({
      raw: '4.12.1879',
      year: 1879,
      month: 12,
      day: 4,
    });
    expect(atkinson?.record.details.event_type).toBe('birth');

    const beach = read(
      'wa_biographical_index',
      { 'Card number': 'B2030', 'Card text': 'BEACH, Henry.  M.  24.6.1886  Maria English.' },
      1926,
    );
    expect(beach?.record.event_date).toEqual({
      raw: '24.6.1886',
      year: 1886,
      month: 6,
      day: 24,
    });
    expect(beach?.record.details.event_type).toBe('marriage');

    const lower = read(
      'wa_biographical_index',
      { 'Card number': 'X2', 'Card text': 'HARDY d. 1875 Perth.' },
      1926,
    );
    expect(lower?.record.event_date).toEqual({ raw: '1875', year: 1875 });
    expect(lower?.record.details.event_type).toBe('death');

    // ALL-CAPS multi-letter given name before uppercase B must still parse as birth (not initials)
    const beet = read(
      'wa_biographical_index',
      { 'Card number': 'B2447', 'Card text': 'BEET GEORGE B 1853 ARR "Fitzroy" 6.12.1876.' },
      1926,
    );
    expect(beet?.record.event_date).toEqual({ raw: '1853', year: 1853 });
    expect(beet?.record.details.event_type).toBe('birth');
  });
});

describe('end-to-end tool contract for #157/#158 across search_records and match_records', () => {
  let extraDir: string;
  let originalFetch: typeof globalThis.fetch;

  beforeAll(async () => {
    extraDir = await mkdtemp(join(tmpdir(), 'genealogy-lane3-arch-'));
    originalFetch = globalThis.fetch;
    vi.stubEnv('GENEALOGY_MIRROR_PATH', extraDir);
    const generation = newGeneration(),
      root = mirrorRoot(),
      folder = join(root, generation);
    await mkdir(folder, { recursive: true });

    const quote = (s: string) => `"${s.replaceAll('"', '\\"')}"`;
    const csv = (cols: string[], rows: Record<string, string>[]) =>
      Buffer.from(
        [cols, ...rows.map((r) => cols.map((c) => r[c] ?? ''))]
          .map((r) => r.map(quote).join(','))
          .join('\n'),
      );

    const rhcCols =
      'dp_id;TNA_reference;officeNo;given;surname;nameAdditional;aliases;gender;yearBirth;placeBirth;marital;height_inches;complexion;hair;eyes;build;face;marks;offence;placeLastOffence;placeConviction;dateConviction;sentence;policeSupervision;datePSexpiry;prison;liberation;destination;trade;addressOccupation;Remarks'.split(
        ';',
      );
    const lmaCols =
      'dp_id;prisoners_group_id;reference;session_date;prisoner_calendar_number;given_name;surname;age;trade_status;literacy;name_additions;aliases_alternative_names;prisoner_additional_status;prisoner_additional_info;prisoner_previous_convictions;committing_magistrate;warrant_date;custody_date;offence_tried;tried_date;before_whom;verdict;previous_convictions_in_indictment;sentence_order_outcome;calendar_entry_type'.split(
        ';',
      );
    const sessCols = 'reference;prison;session_location;session_type;session_date'.split(';');
    const sess = { reference: 'CP/B/001', session_date: '1850-01-01' };

    const rhcBytes = csv(rhcCols, [
      {
        dp_id: 'rhc74589',
        TNA_reference: 'MEPO6/17',
        given: 'Louis',
        surname: 'Burns',
        aliases: 'Louis Burns and George Bracegirdle',
        yearBirth: '1870',
        liberation: '1/2/05',
      },
      {
        dp_id: 'rhc93556',
        TNA_reference: 'MEPO6/21',
        given: 'George',
        surname: 'Bracegirdle',
        aliases: 'George Bracegirdle and Louis Burns',
        yearBirth: '1870',
        liberation: '1/2/09',
      },
      {
        dp_id: 'rhc106567',
        TNA_reference: 'MEPO6/23',
        given: 'Lewis',
        surname: 'Burns',
        aliases: 'George Bracegirdle, James Burns and Lewis Burns',
        yearBirth: '1870',
        liberation: '1/2/11',
      },
      {
        dp_id: 'rhc3147',
        TNA_reference: 'MEPO6/1',
        given: 'Mary Ann',
        surname: 'Royce',
        aliases: 'or Elizabeth',
        yearBirth: '1855',
        liberation: '1/2/82',
      },
      {
        dp_id: 'rhc9638',
        TNA_reference: 'MEPO6/2',
        given: 'Ellen',
        surname: 'Gore',
        aliases: 'or Sarah; Simpson, Ellen',
        yearBirth: '1856',
        liberation: '1/2/83',
      },
    ]);
    const lmaBytes = csv(lmaCols, [
      {
        ...sess,
        dp_id: 'cp_or_surname',
        given_name: 'Henry',
        surname: 'Archer',
        aliases_alternative_names: 'or Fraser',
      },
      {
        ...sess,
        dp_id: 'cp_or_full',
        given_name: 'George',
        surname: 'Cope',
        aliases_alternative_names: 'or George Cooke',
      },
      {
        ...sess,
        dp_id: 'cp_indicted',
        given_name: 'William',
        surname: 'Thompson',
        aliases_alternative_names: 'Indicted as James Thompson',
      },
      {
        ...sess,
        dp_id: 'cp_comma',
        given_name: 'Mary',
        surname: 'Williams',
        aliases_alternative_names: 'Alias Jones, Newton, and Armstrong',
      },
    ]);
    const sessBytes = csv(sessCols, [
      { ...sess, prison: 'Clerkenwell', session_location: 'Middlesex' },
    ]);

    const wabiFile = archiveFiles.find((f) => f.source === 'wa_biographical_index')!;
    const wabiMembers: Record<string, Buffer> = Object.create(null);
    for (const member of wabiFile.members ?? []) {
      const padding = member === 'L-final_edited.csv' ? ',,,,,,,' : '';
      const rows =
        member === 'A-final.csv'
          ? [
              'A0252,"ADAM(S) Mary b. 1809. Arr. 30.2.1830.",http://slwa.wa.gov.au/data/wabi/A/A0252.jpg',
              'A2106,"AS(H)CROFT James (John). b.1833.",http://slwa.wa.gov.au/data/wabi/A/A2106.jpg',
              'A2512,"ELIOTT C.B. 1876 Medical officer, Geraldton.",http://slwa.wa.gov.au/data/wabi/A/A2512.jpg',
            ]
          : member === 'B-final.csv'
            ? [
                'B1157,"BARRAS(?) Charles. Employed a T/L Servant 1866.",http://slwa.wa.gov.au/data/wabi/B/B1157.jpg',
                'B5792,"BROWN Mary Julia b. 1845.",http://slwa.wa.gov.au/data/wabi/B/B5792.jpg',
                'B5793,"Brown Matilda 1847 - 1920 dtr of Thomas & Eliza.",http://slwa.wa.gov.au/data/wabi/B/B5793.jpg',
              ]
            : member === 'DE-final.csv'
              ? [
                  'D2123,"DEVONSHIRE William 1831 (Eng). arr. 27.7.1850.",http://slwa.wa.gov.au/data/wabi/DE/D2123.jpg',
                  'D2124,"De VRIES J.... Dep for Singapore 31.7.1861 per ""Guyon"".",http://slwa.wa.gov.au/data/wabi/DE/D2124.jpg',
                ]
              : member === 'G-final.csv'
                ? [
                    'G3292,"GREAY Cecily b. 1870.",http://slwa.wa.gov.au/data/wabi/G/G3292.jpg',
                    'G3293,"Crossed out. WOOD Arthur Samuel c 1876.",http://slwa.wa.gov.au/data/wabi/G/G3293.jpg',
                  ]
                : member === 'M-final.csv'
                  ? [
                      'M0999,"MacDONALD, John. Son of John Harford.",http://slwa.wa.gov.au/data/wabi/M/M0999.jpg',
                    ]
                  : member === 'T-final.csv'
                    ? [
                        'T0613,"TEEDE. Charles Bird 31.1.1848 - 20.7.1920.",http://slwa.wa.gov.au/data/wabi/T/T0613.jpg',
                      ]
                    : member === 'UVXYZ-final.csv'
                      ? [
                          'UVXYZ1012,"WALLACE George (PTE) b c 1810 d 21/5/1859.",http://slwa.wa.gov.au/data/wabi/UVXYZ/UVXYZ1012.jpg',
                          'UVXYZ1013,"Wallace George b 1818 expiree. arr 1/6/1858.",http://slwa.wa.gov.au/data/wabi/UVXYZ/UVXYZ1013.jpg',
                          'UVXYZ1014,"Wallace George b 1861. at Albany 1881",http://slwa.wa.gov.au/data/wabi/UVXYZ/UVXYZ1014.jpg',
                        ]
                      : [];
      wabiMembers[member] = Buffer.from(
        [`Card number,Card text,URL${padding}`, ...rows, ''].join('\n'),
      );
    }
    const wabiBytes = zip(wabiMembers);

    const fixtureBySource = new Map<string, Buffer>([
      ['uk_habitual_criminals', rhcBytes],
      ['uk_middlesex_prisoners', lmaBytes],
      ['wa_biographical_index', wabiBytes],
    ]);
    const responses = new Map<string, Buffer>();
    const withHash = (file: MirrorFile, bytes: Buffer): MirrorFile => {
      responses.set(file.item, bytes);
      return { ...file, bytes: bytes.length, md5: createHash('md5').update(bytes).digest('hex') };
    };
    const lookup = withHash(sessionsFile, sessBytes);
    vi.stubGlobal('fetch', async (url: URL) => {
      const bytes = responses.get(url.href);
      if (!bytes) throw new Error(url.hostname);
      return new Response(new Uint8Array(bytes));
    });

    const sources: Record<string, SourceSnapshot> = Object.create(null);
    for (const [id, bytes] of fixtureBySource) {
      const baseFile = archiveFiles.find((f) => f.source === id)!;
      const file = withHash(baseFile, bytes);
      const hook = getSourceHook(id);
      const descriptor = archiveSources.find((s) => s.id === id)!;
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
    vi.stubGlobal('fetch', originalFetch);
    vi.stubEnv('GENEALOGY_MIRROR_PATH', directory);
    if (extraDir) await rm(extraDir, { recursive: true, force: true });
  });

  it('finds George Bracegirdle, Elizabeth Royce, and Middlesex aliases through search_records and match_records with content parity', async () => {
    const bracegirdle = await search({
      source: 'uk_habitual_criminals',
      first_name: 'George',
      last_name: 'Bracegirdle',
    });
    expect(bracegirdle.total).toBe(3);
    expect(bracegirdle.records.map((r) => r.details.dp_id).sort()).toEqual([
      'rhc106567',
      'rhc74589',
      'rhc93556',
    ]);
    expect(bracegirdle.records.find((r) => r.details.dp_id === 'rhc106567')?.details.aliases).toBe(
      'George Bracegirdle, James Burns and Lewis Burns',
    );

    const matched = await runToolContract(matchRecordsTool, {
      sources: ['uk_habitual_criminals'],
      person: { first_name: 'George', last_name: 'Bracegirdle' },
    });
    expectParity(matched);
    expect(matched.structuredContent).toMatchObject({
      matches: expect.arrayContaining([
        expect.objectContaining({
          comparison: expect.arrayContaining([
            expect.objectContaining({ field: 'name', status: 'agrees' }),
          ]),
        }),
      ]),
    });

    // Leading or <given> in MEPO6/1 indexes under primary surname, never as a surname
    const royce = await search({
      source: 'uk_habitual_criminals',
      first_name: 'Elizabeth',
      last_name: 'Royce',
    });
    expect(royce.total).toBe(1);
    expect(royce.records[0]?.details).toMatchObject({
      dp_id: 'rhc3147',
      aliases: 'or Elizabeth',
    });
    expect((await search({ source: 'uk_habitual_criminals', last_name: 'Elizabeth' })).total).toBe(
      0,
    );

    const gore = await search({
      source: 'uk_habitual_criminals',
      first_name: 'Sarah',
      last_name: 'Gore',
    });
    expect(gore.total).toBe(1);
    expect(gore.records[0]?.details.dp_id).toBe('rhc9638');

    expect((await search({ source: 'uk_middlesex_prisoners', last_name: 'Fraser' })).total).toBe(1);
    expect(
      (
        await search({
          source: 'uk_middlesex_prisoners',
          first_name: 'George',
          last_name: 'Cooke',
        })
      ).total,
    ).toBe(1);
    expect(
      (
        await search({
          source: 'uk_middlesex_prisoners',
          first_name: 'James',
          last_name: 'Thompson',
        })
      ).total,
    ).toBe(1);
    expect((await search({ source: 'uk_middlesex_prisoners', last_name: 'Newton' })).total).toBe(1);
  });

  it('splits WABI same-surname chains, prefixed-caps, variants, periods, and crossed-out headings through search_records with content parity', async () => {
    const wallace = await search({
      source: 'wa_biographical_index',
      first_name: 'George',
      last_name: 'Wallace',
    });
    expect(wallace.total).toBe(3);
    expect(wallace.records.map((r) => r.details.card_number).sort()).toEqual([
      'UVXYZ1012',
      'UVXYZ1013',
      'UVXYZ1014',
    ]);
    for (const r of wallace.records) expect(r.details.continuations).toBeUndefined();

    const devonshire = await search({
      source: 'wa_biographical_index',
      first_name: 'William',
      last_name: 'Devonshire',
    });
    expect(devonshire.total).toBe(1);
    expect(devonshire.records[0]?.details.continuations).toBeUndefined();
    expect(
      (await search({ source: 'wa_biographical_index', last_name: 'De Vries' })).records[0]?.details
        .card_number,
    ).toBe('D2124');

    expect(
      (await search({ source: 'wa_biographical_index', first_name: 'Matilda', last_name: 'Brown' }))
        .records[0]?.details.card_number,
    ).toBe('B5793');
    expect(
      (
        await search({
          source: 'wa_biographical_index',
          first_name: 'Arthur',
          last_name: 'Wood',
        })
      ).records[0]?.details.card_number,
    ).toBe('G3293');
    expect(
      (
        await search({
          source: 'wa_biographical_index',
          first_name: 'John',
          last_name: 'MacDonald',
        })
      ).records[0]?.details.card_number,
    ).toBe('M0999');
    expect(
      (
        await search({
          source: 'wa_biographical_index',
          first_name: 'Charles',
          last_name: 'Teede',
        })
      ).records[0]?.details.card_number,
    ).toBe('T0613');

    for (const [first_name, last_name, cardNumber] of [
      ['Mary', 'Adams', 'A0252'],
      ['Mary', 'Adam', 'A0252'],
      ['James', 'Ascroft', 'A2106'],
      ['James', 'Ashcroft', 'A2106'],
      ['Charles', 'Barras', 'B1157'],
    ] as const) {
      const res = await search({ source: 'wa_biographical_index', first_name, last_name });
      expect(res.total, `${first_name} ${last_name}`).toBe(1);
      expect(res.records[0]?.details.card_number).toBe(cardNumber);
    }

    const eliott = await search({ source: 'wa_biographical_index', last_name: 'Eliott' });
    expect(eliott.total).toBe(1);
    expect(eliott.records[0]?.event_date).toBeUndefined();
    expect(eliott.records[0]?.details.event_type).toBeUndefined();
  });
});
