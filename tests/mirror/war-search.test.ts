/**
 * @fileoverview War and New York records through isolated fixture stores, SQL and the tool contract.
 * @module tests/mirror/war-search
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
import { finnishFiles, finnishSources } from '../../src/services/mirror/finland/sources.js';
import { buildMirror } from '../../src/services/mirror/mirror-build.js';
import { executeSearchQuery } from '../../src/services/mirror/mirror-query-worker.js';
import * as reader from '../../src/services/mirror/mirror-reader.js';
import { mirrorStatus } from '../../src/services/mirror/mirror-service.js';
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
import { warCardFiles, warCardSources } from '../../src/services/mirror/nara/war-cards.js';
import { nyDeathFile } from '../../src/services/mirror/new-york/deaths.js';
import { expectInvalid, expectParity, search } from '../records/fixtures.js';
import { fixtureArchive, installFixtureSignatures, zip } from './archive-fixture.js';

import { warFixture } from './war-fixtures.js';

let root: string;
let restore: () => void;
let archive: ReturnType<typeof fixtureArchive>;
const sources = [
  'us_ww2_pows',
  'us_wra_internees',
  'ny_deaths_post1972',
  'fi_ww2_casualties',
  'fi_ww2_pows',
  'fi_war_victims_1914_1922',
];
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'genealogy-war-'));
  vi.stubEnv('GENEALOGY_MIRROR_PATH', root);
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  restore = installFixtureSignatures();
  archive = fixtureArchive(...sources);
  vi.spyOn(reader, 'readMirrorRows').mockImplementation(async (query) => executeSearchQuery(query));
  await buildMirror('refresh', new AbortController().signal);
});
afterAll(async () => {
  restore();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

it('returns distinct physical cards in report order and keeps the ship code together', async () => {
  const source = 'us_ww2_pows';
  const query = {
    source,
    last_name: 'Decker',
    first_name: 'Paul',
    year_from: 1942,
    year_to: 1942,
    place: 'Philippine Islands, Japan',
    limit: 1,
  };
  const first = await search(query);
  expect(first).toMatchObject({
    total: 2,
    next_offset: 1,
    records: [
      {
        event_date: { day: 7, month: 5, year: 1942 },
        details: {
          ship_sinking: 'EDS',
          status_code: '4',
          camp_code: '501',
          latest_report_date: { year: 1945 },
        },
      },
    ],
  });
  expect(first.records[0]?.details).not.toHaveProperty('repatriation_code');
  expect(await search({ ...query, offset: 1 })).toMatchObject({ total: 2, has_more: false });
  expect(await search({ ...query, offset: 2, limit: 3000 })).toMatchObject({
    total: 2,
    limit: 1100,
    records: [],
  });
  expect(await search({ source, last_name: 'Arey' })).toMatchObject({ total: 0, records: [] });
  expect(mirrorStatus(source)?.total).toBe(2);
});

it('searches a collection window without assigning an individual date', async () => {
  const source = 'us_wra_internees';
  const result = await search({
    source,
    last_name: 'Abe',
    first_name: 'Hisa',
    year_from: 1943,
    year_to: 1943,
    birth_year_to: 1899,
    place: 'King, Washington, Tule Lake',
  });
  expect(result).toMatchObject({
    total: 1,
    records: [
      {
        details: {
          birth_date: { year: 1899 },
          birth_place: 'Kyushu, Japan',
          family_number: '19668',
          individual_suffix: 'A',
          file_number: '405825',
        },
      },
    ],
  });
  expect(result.records[0]).not.toHaveProperty('event_date');
  expect(result.notices?.join(' ')).toContain('1942–1946');
  expect(await search({ source, last_name: 'Abe', birth_year_from: 1926 })).toMatchObject({
    total: 1,
  });
  expect(await search({ source, last_name: 'Aanagawa' })).toMatchObject({ total: 0 });
  expectInvalid(
    await runToolContract(searchRecordsTool, { source, last_name: 'Abe', year_from: 1947 }),
    'covers',
    'years_outside_coverage',
  );
});

it('keeps New York IDs, accented names and two-year estimates across archive boundaries', async () => {
  const source = 'ny_deaths_post1972';
  expect(mirrorStatus(source)?.total).toBe(45);
  for (const year of [1917, 1918]) {
    expect(
      await search({ source, last_name: 'Abar', birth_year_from: year, birth_year_to: year }),
    ).toMatchObject({
      total: 1,
      records: [
        {
          event_date: { year: 1973, month: 1, day: 1 },
          details: { estimated_birth_year: '1917–1918', state_file_number: '006140' },
        },
      ],
    });
  }
  expect(
    await search({ source, last_name: 'Abar', year_from: 1974, birth_year_to: 2017 }),
  ).toMatchObject({ total: 0 });
  expect(await search({ source, last_name: 'Abar', year_from: 1974, limit: 1 })).toMatchObject({
    total: 43,
    records: [{ persons: [{ name: 'ABAR' }] }],
  });
  expect(await search({ source, last_name: 'Gonzalez', first_name: 'Miguel' })).toMatchObject({
    total: 1,
    records: [{ persons: [{ name: 'MIGUEL GONZÁLEZ' }] }],
  });
});
it('indexes death, capture, linked episodes and the supplemental graph separately', async () => {
  expect(
    await search({
      source: 'fi_ww2_casualties',
      last_name: 'Peraniitty',
      year_from: 1982,
      place: 'Pertteli',
    }),
  ).toMatchObject({ total: 1, records: [{ details: { birth_place: 'Pertteli' } }] });
  const source = 'fi_ww2_pows';
  const result = await search({ source, last_name: 'Aalto', year_from: 1944, year_to: 1944 });
  expect(result).toMatchObject({
    total: 1,
    records: [
      {
        details: {
          birth_date: { year: 1920 },
          death_date: { year: 2014 },
          captivity: [{ location_literal: 'PP 10' }, { location_literal: 'Camp 2' }],
        },
      },
    ],
  });
  expect(JSON.stringify(result)).not.toContain('hidden');
  expect(await search({ source, last_name: 'Aalto', year_from: 2014 })).toMatchObject({ total: 0 });
  expect(mirrorStatus(source)?.total).toBe(1);
  const civil = 'fi_war_victims_1914_1922';
  expect(await search({ source: civil, last_name: 'Vinter', year_from: 1918 })).toMatchObject({
    total: 1,
    records: [{ event_date: { month: 4, day: 20, year: 1918 } }],
  });
  const extra = await search({
    source: civil,
    last_name: 'Tiihonen',
    birth_year_from: 1889,
    year_to: 1918,
  });
  expect(extra).toMatchObject({
    total: 1,
    records: [
      {
        event_date: { year: 1918, month: 1, raw: '?.01.1918' },
        details: { death_declaration_date: '12/02/1981' },
      },
    ],
  });
  expect(extra.records[0]?.event_date).not.toHaveProperty('day');
});
it('resumes at the final New York member by physical ordinal across years', async () => {
  const bytes = warFixture(nyDeathFile, zip);
  if (!bytes) throw new Error('Missing New York fixture');
  const file = {
    ...nyDeathFile,
    bytes: bytes.length,
    md5: createHash('md5').update(bytes).digest('hex'),
  };
  const signal = new AbortController().signal;
  const sync = mirrorSync([file], 'death');
  const accepted = [];
  for await (const page of sync({
    mode: 'init',
    signal,
    cursor: JSON.stringify({ file: 0, ordinal: 44, accepted: 44 }),
  })) {
    accepted.push(...page.records);
    if (page.checkpoint)
      expect(verifiedFileStats(page.checkpoint)).toEqual([{ input: 45, accepted: 45 }]);
  }
  expect(accepted).toMatchObject([{ ordinal: 45, year: 2017 }]);
});

it.each(['missing', 'changed'])('rejects a %s yearly member before publication', async (fault) => {
  const first = nyDeathFile.members?.[0];
  if (!first) throw new Error('Missing reviewed member');
  const bytes = zip({
    [fault === 'missing' ? `__MACOSX/${first}` : first]: Buffer.from('Name,Date\nAbar,1973\n'),
  });
  const file = {
    ...nyDeathFile,
    bytes: bytes.length,
    md5: createHash('md5').update(bytes).digest('hex'),
  };
  archive.setIntercept(() => new Response(new Uint8Array(bytes)));
  try {
    const pages = mirrorSync(
      [file],
      'death',
    )({ mode: 'init', signal: new AbortController().signal });
    await expect(pages.next()).rejects.toThrow(
      fault === 'missing' ? 'no readable member' : 'CSV header changed',
    );
  } finally {
    archive.setIntercept(undefined);
  }
});

it.each(sources)('enforces page bounds and unsupported filters on %s', async (source) => {
  const result = await search({ source, last_name: 'Absent', limit: 3000, offset: 500 });
  expect(result.total).toBe(0);
  expect(result.limit).toBeLessThan(3000);
  expectInvalid(
    await runToolContract(searchRecordsTool, { source, last_name: 'Absent', ship: 'Queen' }),
    'unsupported',
    'unsupported_filter',
  );
});

describe('end-to-end tool contract for #164/#165 across search_records and match_records', () => {
  let extraRoot: string;
  let privateRoot: string;
  let originalFetch: typeof globalThis.fetch;

  async function buildSubset(dir: string, withholdLiving: boolean) {
    vi.stubEnv('GENEALOGY_MIRROR_PATH', dir);
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', withholdLiving ? 'true' : 'false');
    const cutoff = withholdLiving ? 1927 : undefined;
    const generation = newGeneration(),
      mRoot = mirrorRoot(),
      folder = join(mRoot, generation);
    await mkdir(folder, { recursive: true });

    const sisoTtl = Buffer.from(`@prefix s: <http://ldf.fi/siso/schema/> .
@prefix r: <http://ldf.fi/siso/death_records/> .
r:p_b1015 a s:Death_record ; s:familyName "Aalto" ; s:givenName "Gustaf Nikolai" ; s:birth_day "13.6.1890" ; s:death_day "1.5.1918 - 31.5.1918" ; s:death_time_start "1.5.1918" ; s:death_time_end "31.5.1918" .
r:p_multi a s:Death_record ; s:familyName "Virtanen" ; s:givenName "Juho" ; s:death_day "1.6.1918 - 31.8.1918" .
r:p_nodot a s:Death_record ; s:familyName "Mäkinen" ; s:givenName "Kalle" ; s:death_day "3.3" ; s:death_year "1918" .
r:p_uncday a s:Death_record ; s:familyName "Nieminen" ; s:givenName "Otto" ; s:death_day "2?.12." ; s:death_year "1915" .`);

    const powBytes = Buffer.from(
      [
        ' 3808344SMITH RAYMOND JENNINGS  MM2C     2USN60010321           3028045152575   ',
        ' 3417994SMITH CHESTER MILLARD   5CIC     2USN60080331           3015125182      ',
        ' 3109669LESURF CLIFFORD STANLEY MM2C     2USN60070521K9         3010122 52611   ',
      ]
        .map((r) => `${r.padEnd(80)}\r\n`)
        .join(''),
    );

    const responses = new Map<string, Buffer>();
    const withHash = (file: MirrorFile, bytes: Buffer): MirrorFile => {
      responses.set(file.item, bytes);
      return { ...file, bytes: bytes.length, md5: createHash('md5').update(bytes).digest('hex') };
    };

    const sisoBase = finnishFiles.find(
      (f) => f.source === 'fi_war_victims_1914_1922' && f.name !== 'war-vistims.ttl',
    )!;
    const powBase = warCardFiles.find((f) => f.source === 'us_ww2_pows')!;
    const targets: Array<{
      id: string;
      file: MirrorFile;
      kind: string;
    }> = [
      {
        id: 'fi_war_victims_1914_1922',
        file: withHash(sisoBase, sisoTtl),
        kind: finnishSources.find((s) => s.id === 'fi_war_victims_1914_1922')!.kind,
      },
      {
        id: 'us_ww2_pows',
        file: withHash(powBase, powBytes),
        kind: warCardSources.find((s) => s.id === 'us_ww2_pows')!.kind,
      },
    ];

    vi.stubGlobal('fetch', async (url: URL) => {
      const bytes = responses.get(url.href);
      if (!bytes) throw new Error(url.hostname);
      return new Response(new Uint8Array(bytes));
    });

    const snapSources: Record<string, SourceSnapshot> = Object.create(null);
    for (const { id, file, kind } of targets) {
      const hook = getSourceHook(id);
      const store = sourceStore(join(folder, `${id}.sqlite`));
      try {
        const sync = mirrorSync([file], kind, cutoff, {
          store,
          readFileRows: hook?.readFileRows,
        });
        const mirror = defineMirror({ name: id, store, sync });
        await mirror.runSync({ mode: 'init', signal: new AbortController().signal });
        const total = await store.count();
        const fileCounts = verifiedFileStats((await store.readState()).checkpoint).map(
          ({ input, accepted }) => ({ input, accepted, excluded: input - accepted }),
        );
        await verifyStore(store, id, total, true);
        snapSources[id] = {
          storage: generation,
          total,
          files: [file],
          fileCounts,
          asOf: file.date,
        };
      } finally {
        await store.close();
      }
    }

    await publishJson(join(folder, 'manifest.json'), {
      version: schemaVersion,
      policyVersion,
      withholdLiving,
      ...(cutoff !== undefined && { cutoff }),
      publishedAt: new Date().toISOString(),
      sources: snapSources,
    });
    await publishJson(join(mRoot, 'active.json'), generation);
  }

  beforeAll(async () => {
    originalFetch = globalThis.fetch;
    extraRoot = await mkdtemp(join(tmpdir(), 'genealogy-lane3-war-pub-'));
    privateRoot = await mkdtemp(join(tmpdir(), 'genealogy-lane3-war-priv-'));
    await buildSubset(extraRoot, true);
    await buildSubset(privateRoot, false);
    vi.stubEnv('GENEALOGY_MIRROR_PATH', extraRoot);
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  });

  afterAll(async () => {
    vi.stubGlobal('fetch', originalFetch);
    vi.stubEnv('GENEALOGY_MIRROR_PATH', root);
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
    await rm(extraRoot, { recursive: true, force: true });
    await rm(privateRoot, { recursive: true, force: true });
  });

  it('finds single-year Finnish victims by year and matches without ±2-year approximate tolerance (#164, 164-A)', async () => {
    const page = await search({
      source: 'fi_war_victims_1914_1922',
      first_name: 'Gustaf',
      last_name: 'Aalto',
      year_from: 1918,
      year_to: 1918,
      birth_year_from: 1890,
      birth_year_to: 1890,
    });
    expect(page.total).toBe(1);
    expect(page.records[0]?.event_date).toEqual({
      raw: '1.5.1918 - 31.5.1918',
      year: 1918,
      month: 5,
      status: 'partial',
    });

    for (const [death_date, expectedStatus] of [
      ['1918', 'agrees'],
      ['1918-05', 'agrees'],
      ['1918-05-15', 'agrees'],
      ['1917', 'conflicts'],
      ['1919', 'conflicts'],
      ['1918-06', 'conflicts'],
    ] as const) {
      const matched = await runToolContract(matchRecordsTool, {
        sources: ['fi_war_victims_1914_1922'],
        person: { first_name: 'Gustaf', last_name: 'Aalto', birth_date: '1890', death_date },
      });
      expectParity(matched);
      expect(matched.structuredContent, death_date).toMatchObject({
        matches: [
          {
            comparison: expect.arrayContaining([
              expect.objectContaining({ field: 'death_date', status: expectedStatus }),
            ]),
          },
        ],
      });
    }

    const nodot = await search({
      source: 'fi_war_victims_1914_1922',
      last_name: 'Mäkinen',
      year_from: 1918,
      year_to: 1918,
    });
    expect(nodot.records[0]?.event_date).toEqual({
      raw: '3.3.1918',
      year: 1918,
      month: 3,
      day: 3,
    });
  });

  it('finds Guam and Canada POWs by place under historical privacy and private opt-out (#165, 165-A)', async () => {
    const pubSmith = await search({ source: 'us_ww2_pows', last_name: 'Smith', place: 'Guam' });
    expect(pubSmith.total).toBe(1);
    expect(pubSmith.records[0]?.persons[0]?.name).toBe('SMITH RAYMOND JENNINGS');
    expect(pubSmith.records[0]?.details).toMatchObject({
      capture_area_code: '30',
      capture_area: 'Guam',
      capture_theater: 'Pacific',
    });

    const lesurf = await search({
      source: 'us_ww2_pows',
      last_name: 'Lesurf',
      place: 'Canada, Guam',
    });
    expect(lesurf.total).toBe(1);
    expect(lesurf.records[0]?.details).toMatchObject({
      home_state_code: 'K9',
      home_state: 'Canada',
      capture_area_code: '30',
      capture_area: 'Guam',
      capture_theater: 'Pacific',
    });

    vi.stubEnv('GENEALOGY_MIRROR_PATH', privateRoot);
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
    try {
      const privSmith = await search({ source: 'us_ww2_pows', last_name: 'Smith', place: 'Guam' });
      expect(privSmith.total).toBe(2);
    } finally {
      vi.stubEnv('GENEALOGY_MIRROR_PATH', extraRoot);
      vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
    }
  });
});
