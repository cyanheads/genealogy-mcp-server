/** @fileoverview Mirror builds, publication and MCP searches against disposable SQLite stores. */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import { buildMirror, verifyMirror } from '../../src/services/mirror/mirror-build.js';
import { mirrorRoot, readJson } from '../../src/services/mirror/mirror-snapshot.js';
import { expectInvalid, expectParity, resultText } from '../records/fixtures.js';
import {
  csv,
  fixtureArchive,
  installFixtureSignatures,
  omittedMarkers,
} from './archive-fixture.js';

let directory: string;
let restoreSignatures: () => unknown;
const signal = () => new AbortController().signal;
const ohio = { source: 'oh_births', last_name: "O'North" };

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'genealogy-mirror-test-'));
  vi.stubEnv('GENEALOGY_MIRROR_PATH', directory);
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
  vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
  restoreSignatures = installFixtureSignatures();
});

afterEach(async () => {
  restoreSignatures();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

it.each([
  ['false', 'mirror_disabled', 'Select an available live source'],
  ['true', 'mirror_not_ready', 'Initialize a compatible mirror'],
])(
  'reports a typed recovery when enabled=%s and no snapshot exists',
  async (enabled, reason, hint) => {
    vi.stubEnv('GENEALOGY_MIRROR_ENABLED', enabled);
    const result = await runToolContract(searchRecordsTool, ohio);
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.ServiceUnavailable,
          data: { reason, recovery: { hint: expect.stringContaining(hint) } },
        },
      },
    });
    expect(resultText(result)).toContain(reason);
    expect(resultText(result)).toContain(hint);
  },
);

it('publishes all stores and applies FTS, policy, exact count and stable pagination before formatting', async () => {
  const archive = fixtureArchive();
  const manifest = await buildMirror('refresh', signal());
  expect(Object.keys(manifest.sources)).toHaveLength(18);
  expect(manifest.sources.oh_births).toMatchObject({
    total: 10,
    fileCounts: expect.arrayContaining([{ input: 10, accepted: 7, excluded: 3 }]),
  });
  expect(manifest.sources.va_birls).toMatchObject({
    total: 8,
    overlap: {
      collapsed: 1,
      cross_file_candidates: 3,
      unequal_public_rows: 1,
      same_file_multiplicity: 1,
      missing_keys: 2,
      input_rows: 9,
      retained: 8,
    },
  });
  const verified = await verifyMirror(signal());
  expect(verified.sources.va_birls?.total).toBe(8);
  const files = await readdir(mirrorRoot(), { recursive: true });
  for (const file of files.filter(
    (name) => name.endsWith('.sqlite') || name.endsWith('.sqlite-wal'),
  )) {
    const persisted = await readFile(join(mirrorRoot(), file));
    for (const marker of omittedMarkers) expect(persisted.includes(marker)).toBe(false);
  }

  const references = await runToolContract(listReferenceTool, { topic: 'sources' });
  expectParity(references);
  expect(references.structuredContent).toMatchObject({
    data: expect.arrayContaining([
      expect.objectContaining({ id: 'oh_births', ready: true, loaded_rows: 10 }),
    ]),
  });
  const query = {
    ...ohio,
    first_name: 'marie EVA',
    year_from: 1924,
    year_to: 1925,
    place: 'new town',
  };
  const downloadsBeforeSearch = archive.downloads.length;
  for (const [offset, name] of [
    [0, "Éva-Marie O'North"],
    [1, 'Marie Éva O’North'],
  ] as const) {
    const result = await runToolContract(searchRecordsTool, { ...query, limit: 1, offset });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      total: 2,
      limit: 1,
      offset,
      has_more: offset === 0,
      records: [
        {
          persons: [{ name, role: 'child' }],
          details: {
            release: {
              url: expect.stringContaining('archive.org/details/'),
              date: expect.any(String),
            },
          },
        },
      ],
    });
    if (offset === 0) expect(result.structuredContent).toHaveProperty('next_offset', 1);
    else expect(result.structuredContent).not.toHaveProperty('next_offset');
  }
  const past = await runToolContract(searchRecordsTool, { ...query, offset: 4, limit: 3000 });
  expectParity(past);
  expect(past.structuredContent).toMatchObject({
    total: 2,
    offset: 4,
    limit: 1300,
    has_more: false,
    records: [],
  });
  expect(resultText(past)).toContain('The oh_births source returns up to 1300 rows per page.');
  const empty = await runToolContract(searchRecordsTool, { ...query, last_name: 'Northw' });
  expectParity(empty);
  expect(empty.structuredContent).toMatchObject({ total: 0, records: [], has_more: false });
  expect(resultText(empty)).toContain('widening the year range');
  expectInvalid(
    await runToolContract(searchRecordsTool, { ...ohio, last_name: '---' }),
    'letter or number',
  );
  expectInvalid(await runToolContract(searchRecordsTool, { ...ohio, offset: -1 }), 'offset');
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'va_birls',
      last_name: 'Pair',
      place: 'Town',
    }),
    'unsupported',
    'unsupported_filter',
  );
  const birls = await runToolContract(searchRecordsTool, { source: 'va_birls', last_name: 'Pair' });
  expectParity(birls);
  expect(birls.structuredContent).toMatchObject({
    total: 1,
    records: [{ details: { also_in_release: { file: expect.stringContaining('update') } } }],
  });
  expect(resultText(birls)).not.toContain('BIRLS-HIDDEN');
  const separateParties = await runToolContract(searchRecordsTool, {
    source: 'hi_marriages',
    first_name: 'First',
    last_name: 'Groom',
  });
  expectParity(separateParties);
  expect(separateParties.structuredContent).toMatchObject({ total: 0, records: [] });
  expect(archive.downloads).toHaveLength(downloadsBeforeSearch);
}, 15_000);

it('serves local opt-out only over stdio and marks provisional Missouri rows', async () => {
  fixtureArchive();
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
  await buildMirror('refresh', signal());
  const local = await runToolContract(searchRecordsTool, { ...ohio, first_name: 'OH HIDDEN' });
  expectParity(local);
  expect(local.structuredContent).toMatchObject({ total: 3 });
  for (const source of ['mo_births', 'mo_deaths']) {
    const provisional = await runToolContract(searchRecordsTool, {
      source,
      last_name: 'Person',
      year_from: 2022,
    });
    expectParity(provisional);
    expect(provisional.structuredContent).toMatchObject({
      total: 1,
      records: [{ details: { provisional: true } }],
    });
    expect(resultText(provisional)).toContain('may contain errors or omissions');
  }
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'http');
  const hosted = await runToolContract(searchRecordsTool, ohio);
  expect(hosted).toMatchObject({
    isError: true,
    structuredContent: { error: { data: { reason: 'mirror_not_ready' } } },
  });
  await buildMirror('refresh', signal());
  const suppressed = await runToolContract(searchRecordsTool, { ...ohio, first_name: 'OH HIDDEN' });
  expectParity(suppressed);
  expect(suppressed.structuredContent).toMatchObject({ total: 0, records: [] });
}, 15_000);

it('resumes an interrupted first generation and atomically replaces it only after identity checks', async () => {
  const archive = fixtureArchive();
  const [main, update] = archive.files.filter((file) => file.source === 'va_birls');
  if (!main || !update) throw new Error('Synthetic BIRLS files missing');
  const controller = new AbortController();
  archive.setIntercept((file) => {
    if (file.name !== update.name) return;
    controller.abort();
    return new Response(null, { status: 503 });
  });
  await expect(buildMirror('refresh', controller.signal)).rejects.toHaveProperty(
    'name',
    'AbortError',
  );
  const pointer = join(mirrorRoot(), 'active.json');
  expect(readJson(pointer)).toBeUndefined();
  const stage = readJson(join(mirrorRoot(), 'building.json'));
  expect(stage).toEqual(expect.stringMatching(/^generation-/));

  let attempts = 0;
  archive.setIntercept((file) => {
    if (file.name !== update.name || ++attempts !== 1) return;
    return new Response(null, { status: 429, headers: { 'Retry-After': '0' } });
  });
  await buildMirror('refresh', signal());
  expect(attempts).toBe(2);
  expect(archive.downloads.filter((file) => file === main.name)).toHaveLength(1);
  expect(readJson(pointer)).toBe(stage);

  const changed = csv('birls_update', [['Fixture', 'Changed', '', '1880', '1950', '', 'F']]);
  archive.bytes.set(update.name, changed);
  let pointerDuringFailure: unknown;
  archive.setIntercept((file) => {
    if (file.name !== update.name) return;
    pointerDuringFailure = readJson(pointer);
    return new Response(changed.replace('Changed', 'Corrupt'));
  });
  await expect(buildMirror('refresh', signal())).rejects.toThrow(SourceIdentityError);
  expect(pointerDuringFailure).toBe(stage);
  expect(readJson(pointer)).toBe(stage);
  expect(await verifyMirror(signal())).toMatchObject({ sources: { va_birls: { total: 8 } } });

  archive.setIntercept();
  await buildMirror('refresh', signal());
  expect(readJson(pointer)).not.toBe(stage);
  const newest = await runToolContract(searchRecordsTool, {
    source: 'va_birls',
    last_name: 'Changed',
  });
  expectParity(newest);
  expect(newest.structuredContent).toMatchObject({ total: 1 });
}, 15_000);

it('verifies a reviewed heading even when a UTF-8 BOM precedes the first quoted column', async () => {
  const archive = fixtureArchive();
  const main = archive.files.find((file) => file.layout === 'birls_main');
  if (!main) throw new Error('Synthetic BIRLS main file missing');
  archive.bytes.set(
    main.name,
    csv(
      'birls_main',
      [['BIRLS-HIDDEN-MAIN', 'Fixture', 'Comma, "Quoted"', '1880-01-02', '1950-03-04', 'F']],
      true,
    ),
  );
  await buildMirror('refresh', signal());
  const result = await runToolContract(searchRecordsTool, {
    source: 'va_birls',
    last_name: 'Comma Quoted',
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    total: 1,
    records: [{ persons: [{ name: 'Fixture Comma, "Quoted"', role: 'veteran' }] }],
  });
}, 15_000);

it('matches joined and split surnames, strips trailing state on mirror places, filters birth years, and upgrades v1 manifests (#34, #35, #45)', async () => {
  const archive = fixtureArchive();
  const manifest = await buildMirror('refresh', signal());
  expect(manifest.sources.oh_births?.nameIndexVersion).toBe(2);

  // #34 + #35: ONorth matches O'North / O’North, and 'New Town, OH' / 'New Town, Ohio' strip trailing state.
  for (const place of ['New Town, OH', 'New Town, Ohio']) {
    const joined = await runToolContract(searchRecordsTool, {
      source: 'oh_births',
      first_name: 'marie EVA',
      last_name: 'ONorth',
      year_from: 1924,
      year_to: 1925,
      place,
    });
    expectParity(joined);
    expect(joined.structuredContent).toMatchObject({ total: 2 });
  }

  // #35: ny_deaths_pre1957 and mn_deaths strip their own state while keeping out-of-state suffixes intact.
  const nyPlain = await runToolContract(searchRecordsTool, {
    source: 'ny_deaths_pre1957',
    last_name: 'Person',
    place: 'Albany',
  });
  const ny = await runToolContract(searchRecordsTool, {
    source: 'ny_deaths_pre1957',
    last_name: 'Person',
    place: 'Albany, New York',
  });
  expectParity(ny);
  expect(ny.structuredContent).toEqual(nyPlain.structuredContent);
  expect((ny.structuredContent as { total: number }).total).toBeGreaterThan(0);

  const mnPlain = await runToolContract(searchRecordsTool, {
    source: 'mn_deaths',
    last_name: 'Person',
    place: 'St. Paul',
  });
  const mn = await runToolContract(searchRecordsTool, {
    source: 'mn_deaths',
    last_name: 'Person',
    place: 'St. Paul, Minnesota',
  });
  expectParity(mn);
  expect(mn.structuredContent).toEqual(mnPlain.structuredContent);
  expect((mn.structuredContent as { total: number }).total).toBeGreaterThan(0);

  const mnOutOfState = await runToolContract(searchRecordsTool, {
    source: 'mn_deaths',
    last_name: 'Person',
    place: 'St. Paul, WI',
  });
  expectParity(mnOutOfState);
  expect(mnOutOfState.structuredContent).toMatchObject({ total: 0 });

  // #45: birth_year_from / birth_year_to on va_birls filters by recorded birth year and emits notice.
  const birlsHit = await runToolContract(searchRecordsTool, {
    source: 'va_birls',
    last_name: 'Pair',
    birth_year_from: 1879,
    birth_year_to: 1881,
  });
  expectParity(birlsHit);
  expect(birlsHit.structuredContent).toMatchObject({
    total: 1,
    notices: expect.arrayContaining([
      'Birth-year filtering excludes index rows without a recorded birth year.',
    ]),
  });
  const birlsMiss = await runToolContract(searchRecordsTool, {
    source: 'va_birls',
    last_name: 'Pair',
    birth_year_from: 1900,
    birth_year_to: 1910,
  });
  expectParity(birlsMiss);
  expect(birlsMiss.structuredContent).toMatchObject({ total: 0 });
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'oh_births',
      last_name: "O'North",
      birth_year_from: 1920,
    }),
    'birth_year_from',
    'unsupported_filter',
  );

  // #34: an older v1 snapshot (lacking nameIndexVersion: 2) remains readable until refresh rebuilds it to v2.
  const activeGen = readJson(join(mirrorRoot(), 'active.json')) as string;
  const manifestPath = join(mirrorRoot(), activeGen, 'manifest.json');
  const v1 = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    sources: Record<string, { nameIndexVersion?: number }>;
  };
  delete v1.sources.oh_births?.nameIndexVersion;
  await writeFile(manifestPath, `${JSON.stringify(v1, null, 2)}\n`);
  const readableV1 = await runToolContract(searchRecordsTool, {
    source: 'oh_births',
    last_name: "O'North",
  });
  expectParity(readableV1);
  expect((readableV1.structuredContent as { total: number }).total).toBeGreaterThan(0);

  const downloadsBeforeRefresh = archive.downloads.length;
  const upgraded = await buildMirror('refresh', signal());
  expect(upgraded.sources.oh_births?.nameIndexVersion).toBe(2);
  expect(archive.downloads.length).toBeGreaterThan(downloadsBeforeRefresh);
}, 20_000);

it('keeps published sources searchable when one is missing, and builds only that one (#80)', async () => {
  const archive = fixtureArchive();
  const original = await buildMirror('refresh', signal());
  const generation = readJson(join(mirrorRoot(), 'active.json'));
  if (typeof generation !== 'string') throw new Error('Missing published generation');
  const path = join(mirrorRoot(), generation, 'manifest.json');
  const { vt_deaths: _absent, ...older } = original.sources;
  await writeFile(path, JSON.stringify({ ...original, sources: older }));

  const kept = await runToolContract(searchRecordsTool, ohio);
  expectParity(kept);
  expect((kept.structuredContent as { total: number }).total).toBeGreaterThan(0);
  const vermont = { source: 'vt_deaths', last_name: 'Person' };
  expect(await runToolContract(searchRecordsTool, vermont)).toMatchObject({
    isError: true,
    structuredContent: { error: { data: { reason: 'mirror_not_ready' } } },
  });
  await expect(verifyMirror(signal())).rejects.toThrow('not built yet: vt_deaths.');

  const downloaded = archive.downloads.length;
  const completed = await buildMirror('init', signal());
  expect(archive.downloads.slice(downloaded)).toEqual(
    archive.files.filter(({ source }) => source === 'vt_deaths').map(({ name }) => name),
  );
  expect(completed.sources.oh_births).toEqual(original.sources.oh_births);
  expect((await runToolContract(searchRecordsTool, vermont)).structuredContent).toMatchObject({
    total: 1,
  });
  await verifyMirror(signal());
}, 15_000);

it('rebuilds only the source whose store file is gone (#80)', async () => {
  const archive = fixtureArchive();
  const original = await buildMirror('refresh', signal());
  const lost = original.sources.ne_deaths;
  if (!lost) throw new Error('Synthetic Nebraska source missing');
  await rm(join(mirrorRoot(), lost.storage, 'ne_deaths.sqlite'));
  expect((await runToolContract(searchRecordsTool, ohio)).isError).not.toBe(true);
  const downloaded = archive.downloads.length;
  const repaired = await buildMirror('init', signal());
  expect(archive.downloads.slice(downloaded)).toEqual(['Nebraska death index 1956-1968.csv']);
  expect(repaired.sources.ne_deaths?.total).toBe(lost.total);
  await verifyMirror(signal());
}, 15_000);

it('searches the Swedish registers by either spelling, by county and by ship (#64, #65)', async () => {
  fixtureArchive();
  await buildMirror('refresh', signal());
  const search = async (input: { source: string } & Record<string, unknown>) => {
    const result = await runToolContract(searchRecordsTool, input);
    expectParity(result);
    return result.structuredContent as {
      total: number;
      as_of: string;
      records: Array<{ url: string; details: Record<string, unknown> }>;
    };
  };
  for (const names of [{ last_name: 'Persson' }, { first_name: 'per', last_name: 'Pehrsson' }]) {
    const found = await search({ source: 'se_deaths', ...names, place: 'Offerdal, Jämtland' });
    expect(found).toMatchObject({
      total: 1,
      as_of: '2026-03-11',
      records: [
        {
          persons: [{ name: 'Pehr Pehrsson', role: 'decedent' }],
          url: 'https://filer.riksarkivet.se/registerdata/DDS/Doda/',
          details: { release: { file: 'Doda_csv.zip', date: '2026-03-11' } },
        },
      ],
    });
  }
  // A child without a surname is filed under the father's.
  const child = await search({
    source: 'se_deaths',
    first_name: 'Elna',
    last_name: 'Jonsson',
    place: 'Skåne',
    year_from: 1857,
    year_to: 1857,
  });
  expect(child).toMatchObject({
    total: 1,
    records: [
      {
        persons: [
          { name: 'Elna', role: 'decedent' },
          { name: 'Nils Jönsson', role: 'father' },
        ],
        event_date: { raw: '1857-09-??', year: 1857, month: 9 },
        url: 'https://sok.riksarkivet.se/bildvisning/C0010864_00028',
      },
    ],
  });
  expect(
    (await search({ source: 'se_deaths', last_name: 'Jönsson', place: 'Gotland' })).total,
  ).toBe(0);

  const olof = { source: 'se_seafarers', first_name: 'Olof', last_name: 'Jönsson' };
  const all = await search(olof);
  expect(all.records.map(({ details }) => details.entry_id)).toEqual(['1', '2', '4']);
  const ship = await search({ ...olof, ship: 'carl JOHAN' });
  expect(ship.records.map(({ details }) => details.entry_id)).toEqual(['2']);
  // A ship's name never matches as a place, nor a place as a ship.
  expect((await search({ ...olof, place: 'Vestkust' })).total).toBe(0);
  expect((await search({ ...olof, ship: 'Visby' })).total).toBe(0);
  expect((await search({ ...olof, birth_year_from: 1911, birth_year_to: 1911 })).total).toBe(1);

  for (const last_name of ['Skytt', 'Persson'])
    expect(await search({ source: 'se_soldiers', last_name })).toMatchObject({
      total: 1,
      records: [{ persons: [{ name: 'Sven Persson Skytt', role: 'soldier' }] }],
    });

  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
  await buildMirror('refresh', signal());
  const local = await search(olof);
  expect(local.records.map(({ details }) => details.entry_id)).toEqual(['1', '2', '3', '4', '5']);
}, 20_000);

it('searches African names by sound and by voyage, with exact spellings first (#69)', async () => {
  fixtureArchive();
  await buildMirror('refresh', signal());
  const search = async (input: Record<string, unknown>) => {
    const result = await runToolContract(searchRecordsTool, { source: 'african_names', ...input });
    expectParity(result);
    const page = result.structuredContent as {
      total: number;
      notices?: string[];
      records: Array<{ url: string; details: { person_id: string; release: { url: string } } }>;
    };
    return { ...page, ids: page.records?.map(({ details }) => details.person_id) };
  };
  const ojoe = await search({ last_name: 'Ojoe' });
  expect(ojoe.ids).toEqual(['2', '4', '1']);
  expect(ojoe.notices?.[0]).toContain('come first');
  expect(ojoe.records[0]).toMatchObject({
    url: 'https://legacy.slavevoyages.org/voyage/3012/variables',
    details: { release: { url: 'https://legacy.slavevoyages.org/resources/names-database' } },
  });
  // Paging keeps the same order.
  expect((await search({ last_name: 'Ojoe', limit: 1, offset: 2 })).ids).toEqual(['1']);
  expect((await search({ first_name: 'Ojoe', year_from: 1829 })).ids).toEqual(['4']);

  const modern = await search({ first_name: 'Kossula' });
  expect(modern.ids).toEqual(['3']);
  expect(modern.notices?.[0]).toContain('weak leads');
  const absent = await search({ first_name: 'Adeyemi' });
  expect(absent.total).toBe(0);
  expect(absent.notices).toHaveLength(1);

  const voyage = await search({ voyage_id: '3012' });
  expect(voyage.ids).toEqual(['1', '2', '3']);
  expect(voyage).not.toHaveProperty('notices');
  // Voyage 30 isn't voyage 3012, and a number in another column isn't a voyage.
  expect((await search({ voyage_id: '30' })).ids).toEqual(['4']);
  expect((await search({ voyage_id: '1828' })).total).toBe(0);

  expect((await search({ last_name: 'Ojoe', place: 'Lagos, Nigeria' })).ids).toEqual(['2', '1']);
  expect((await search({ last_name: 'Ojoe', place: 'Cuba', ship: 'Si' })).ids).toEqual(['4']);
  const nameless = await runToolContract(searchRecordsTool, {
    source: 'african_names',
    ship: 'Vingador',
  });
  expect(nameless.structuredContent).toMatchObject({
    error: { message: 'Supply a name or a voyage_id.', data: { reason: 'name_required' } },
  });
}, 20_000);

it('searches the New South Wales indexes and discloses the surnames they lack (#74)', async () => {
  fixtureArchive();
  await buildMirror('refresh', signal());
  const search = async (input: Record<string, unknown> & { source: string }) => {
    const result = await runToolContract(searchRecordsTool, input);
    expectParity(result);
    return result.structuredContent as { total: number; notices?: string[] };
  };
  const estates = { source: 'nsw_estates' };
  expect(await search({ ...estates, last_name: 'Boehm', place: 'Wellington, NSW' })).toMatchObject({
    total: 1,
    records: [
      {
        persons: [{ name: 'E F C BOHME', role: 'decedent' }],
        event_date: { year: 1882, month: 12, day: 19 },
        url: 'https://data.nsw.gov.au/data/dataset/5d45437c-d07a-4977-95ab-e53fb86f02c1',
      },
    ],
  });
  const gap = expect.stringContaining('almost only for surnames A to M');
  expect((await search({ ...estates, last_name: 'Smith' })).notices).toEqual([gap]);
  expect(
    (await search({ ...estates, last_name: "o'Neil", year_from: 1930 })).notices,
  ).toContainEqual(gap);
  // An accented first letter files with its plain one: Öberg under O, Ångström under A.
  expect((await search({ ...estates, last_name: 'Öberg' })).notices).toContainEqual(gap);
  expect((await search({ ...estates, last_name: 'Ångström' })).notices ?? []).not.toContainEqual(
    gap,
  );
  expect(await search({ ...estates, last_name: 'Smith', year_to: 1923 })).not.toHaveProperty(
    'notices',
  );
  expect(await search({ ...estates, last_name: 'Bohme' })).not.toHaveProperty('notices');

  const convicts = { source: 'nsw_convicts' };
  const smith = { ...convicts, last_name: 'Smith' };
  expect((await search({ ...smith, ship: 'Asia', year_from: 1840, year_to: 1840 })).total).toBe(1);
  expect((await search({ ...smith, place: 'Cork' })).total).toBe(1);
  expect((await search({ ...smith, place: 'Asia' })).total).toBe(0);
  // Six of the seven files hold the fixture's other convict, all read under one source.
  expect((await search({ ...convicts, last_name: 'Mellor', ship: 'Surry' })).total).toBe(6);
}, 20_000);
