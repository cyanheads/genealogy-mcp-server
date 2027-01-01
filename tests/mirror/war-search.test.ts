/**
 * @fileoverview War and New York records through isolated fixture stores, SQL and the tool contract.
 * @module tests/mirror/war-search
 */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { buildMirror } from '../../src/services/mirror/mirror-build.js';
import { executeSearchQuery } from '../../src/services/mirror/mirror-query-worker.js';
import * as reader from '../../src/services/mirror/mirror-reader.js';
import { mirrorStatus } from '../../src/services/mirror/mirror-service.js';
import { mirrorSync, verifiedFileStats } from '../../src/services/mirror/mirror-sync.js';
import { nyDeathFile } from '../../src/services/mirror/new-york/deaths.js';
import { expectInvalid, search } from '../records/fixtures.js';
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
