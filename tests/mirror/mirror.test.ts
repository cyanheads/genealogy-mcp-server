/** @fileoverview Mirror builds, publication and MCP searches against disposable SQLite stores. */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { defineMirror } from '@cyanheads/mcp-ts-core/mirror';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { getRecordTool } from '../../src/mcp-server/tools/definitions/get-record.tool.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import { buildMirror, verifyMirror } from '../../src/services/mirror/mirror-build.js';
import {
  executeSearchQuery,
  openImmutableDatabase,
} from '../../src/services/mirror/mirror-query-worker.js';
import * as reader from '../../src/services/mirror/mirror-reader.js';
import { getMirrorRecord } from '../../src/services/mirror/mirror-service.js';
import {
  mirrorRoot,
  readJson,
  registerSourceHook,
} from '../../src/services/mirror/mirror-snapshot.js';
import {
  sourceStore,
  verifyStore,
  writeCaseRecords,
} from '../../src/services/mirror/mirror-store.js';
import { formatFileCheckpoint, toRecordRow } from '../../src/services/mirror/mirror-sync.js';
import { manifestTokens, nameTokens, surnameIndex } from '../../src/services/mirror/name-tokens.js';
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
/** Runs the worker's query in this process. The other tests here and reader.test.ts start the real subprocess. */
const queryInProcess = () =>
  vi.spyOn(reader, 'readMirrorRows').mockImplementation(async (query) => executeSearchQuery(query));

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
  vi.restoreAllMocks();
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
  expect(Object.keys(manifest.sources)).toHaveLength(54);
  expect(manifest.sources.us_army_enlistments).toMatchObject({
    cutoff: 1926,
    fileCounts: [{ input: 8, accepted: 3, excluded: 5 }],
  });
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

  const references = await runToolContract(listReferenceTool, {
    topic: 'sources',
    filter: 'oh_births',
  });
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
  // Exercise the actual worker once, then run the same FTS queries without repeated process startup.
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
    if (offset === 0) {
      expect(result.structuredContent).toHaveProperty('next_offset', 1);
      queryInProcess();
    } else expect(result.structuredContent).not.toHaveProperty('next_offset');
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
    'at least one letter or digit',
    'empty_term',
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

  // Spot-check newly wired Wave 3 mirror sources end-to-end through MCP search and get_record.
  const naraManifest = await runToolContract(searchRecordsTool, {
    source: 'us_german_arrivals',
    manifest_id: '41662',
  });
  expectParity(naraManifest);
  expect(naraManifest.structuredContent).toMatchObject({
    total: 1,
    records: [{ persons: [{ name: 'JOHANN SCHMIDT', role: 'passenger' }] }],
  });

  const opgaafCrossParty = await runToolContract(searchRecordsTool, {
    source: 'za_cape_opgaaf',
    first_name: 'Izaak',
    last_name: 'Botha',
  });
  expectParity(opgaafCrossParty);
  expect(opgaafCrossParty.structuredContent).toMatchObject({ total: 0, records: [] });

  const courtCase = await runToolContract(getRecordTool, {
    record_id: 'se_medelstad_court:668002',
  });
  expectParity(courtCase);
  expect(getRecordTool.output.parse(courtCase.structuredContent)).toMatchObject({
    source: 'se_medelstad_court',
    found: true,
  });

  vi.mocked(reader.readMirrorRows).mockRestore();
  const ssdiHit = await runToolContract(searchRecordsTool, {
    source: 'us_ssdi',
    last_name: 'Doe',
    place: 'New York',
  });
  expectParity(ssdiHit);
  expect(ssdiHit.structuredContent).toMatchObject({
    total: 1,
    records: [{ persons: [{ name: 'JOHN DOE', role: 'decedent' }] }],
  });
  expect(resultText(ssdiHit)).not.toContain('123456789');

  for (const [year, total] of [
    [1916, 0],
    [1917, 1],
    [1918, 1],
    [1919, 0],
  ] as const) {
    const result = await runToolContract(searchRecordsTool, {
      source: 'ny_deaths_post1972',
      last_name: 'Abar',
      year_from: 1973,
      year_to: 1973,
      birth_year_from: year,
      birth_year_to: year,
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({ total });
    expect(resultText(result)).toContain('estimated');
  }

  expect(archive.downloads).toHaveLength(downloadsBeforeSearch);
}, 30_000);

it('serves local opt-out only over stdio and marks provisional Missouri rows', async () => {
  fixtureArchive('oh_births', 'mo_births', 'mo_deaths');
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
}, 30_000);

it('resumes an interrupted first generation and atomically replaces it only after identity checks', async () => {
  const archive = fixtureArchive('va_birls');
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
  const archive = fixtureArchive('va_birls');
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
  queryInProcess();
  const archive = fixtureArchive('oh_births', 'ny_deaths_pre1957', 'mn_deaths', 'va_birls');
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
  const archive = fixtureArchive('oh_births', 'vt_deaths', 'ne_deaths');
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
  const archive = fixtureArchive('oh_births', 'ne_deaths', 'mn_deaths');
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
  queryInProcess();
  fixtureArchive('se_deaths', 'se_seafarers', 'se_soldiers');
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
  expect(
    await search({ ...olof, first_name: 'Øłøf', last_name: 'Jønsson', ship: 'Carł Jøhan' }),
  ).toEqual(ship);
  expect(
    (await search({ source: 'se_deaths', last_name: 'Perssøn', place: 'Øfferđal, Jämtland' }))
      .total,
  ).toBe(1);
  expect((await search({ ...olof, last_name: 'Jønsen', ship: 'Carł Jøhan' })).total).toBe(0);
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
  queryInProcess();
  fixtureArchive('african_names');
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
  queryInProcess();
  fixtureArchive('nsw_estates', 'nsw_convicts');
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

it('attaches details.publisher to mirrored search results on existing snapshots without rebuild (#87)', async () => {
  fixtureArchive('nsw_estates');
  await buildMirror('refresh', signal());
  const result = await runToolContract(searchRecordsTool, {
    source: 'nsw_estates',
    last_name: 'Smith',
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    total: 1,
    records: [
      {
        details: {
          publisher: 'Museums of History NSW',
          release: { file: 'deceased-estates.csv' },
        },
      },
    ],
  });
  expect(resultText(result)).toContain('Museums of History NSW');
}, 15_000);

it('keeps 0.4.2 snapshots readable with accurate hi_marriages privacy_year_to 1925 until selective rebuild (#50, #53, #85)', async () => {
  queryInProcess();
  const archive = fixtureArchive(
    'hi_marriages',
    'mn_deaths',
    'vt_deaths',
    'se_deaths',
    'va_birls',
    'oh_births',
    'mo_births',
    'se_seafarers',
  );
  await buildMirror('refresh', signal());
  // Simulate a 0.4.2 manifest: global cutoff 1926, no per-source cutoff/parentCutoff/sourceVersion.
  const activeGen = readJson(join(mirrorRoot(), 'active.json')) as string;
  const manifestPath = join(mirrorRoot(), activeGen, 'manifest.json');
  const legacy = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    cutoff?: number;
    sources: Record<string, Record<string, unknown>>;
  };
  legacy.cutoff = 1926;
  for (const entry of Object.values(legacy.sources)) {
    delete entry.cutoff;
    delete entry.parentCutoff;
    delete entry.sourceVersion;
  }
  await writeFile(manifestPath, `${JSON.stringify(legacy, null, 2)}\n`);

  // While on the 0.4.2 snapshot, hi_marriages reports privacy_year_to: 1925 & year_to: 1925, and rejects 1926.
  const refsBefore = await runToolContract(listReferenceTool, {
    topic: 'sources',
    filter: 'hi_marriages',
  });
  expectParity(refsBefore);
  expect(refsBefore.structuredContent).toMatchObject({
    data: [
      expect.objectContaining({
        id: 'hi_marriages',
        ready: true,
        year_to: 1925,
        privacy_year_to: 1925,
        published_year_to: 2023,
      }),
    ],
  });
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'hi_marriages',
      last_name: 'Bride',
      year_from: 1926,
    }),
    '1925',
    'years_outside_privacy',
  );

  // The four unchanged stores must be reused alongside the four selective rebuilds.
  const downloadsBefore = archive.downloads.length;
  const publisherReadsBefore = archive.publisherReads.length;
  const rebuilt = await buildMirror('init', signal());
  expect(rebuilt.sources.va_birls?.storage).toBe(legacy.sources.va_birls?.storage);
  expect(rebuilt.sources.oh_births?.storage).toBe(legacy.sources.oh_births?.storage);
  expect(rebuilt.sources.mo_births?.storage).toBe(legacy.sources.mo_births?.storage);
  expect(rebuilt.sources.se_seafarers?.storage).toBe(legacy.sources.se_seafarers?.storage);
  expect(rebuilt.sources.hi_marriages?.storage).not.toBe(legacy.sources.hi_marriages?.storage);
  expect(rebuilt.sources.mn_deaths?.storage).not.toBe(legacy.sources.mn_deaths?.storage);
  expect(rebuilt.sources.vt_deaths?.storage).not.toBe(legacy.sources.vt_deaths?.storage);
  expect(rebuilt.sources.se_deaths?.storage).not.toBe(legacy.sources.se_deaths?.storage);
  const redownloadedIa = archive.downloads.slice(downloadsBefore);
  expect(redownloadedIa.some((name) => name.includes('BIRLS'))).toBe(false);
  expect(redownloadedIa.some((name) => name.includes('Ohio_Birth'))).toBe(false);
  expect(redownloadedIa.some((name) => name.includes('Hawaii_marriage'))).toBe(true);
  expect(redownloadedIa.some((name) => name.includes('Minnesota_Death'))).toBe(true);
  expect(redownloadedIa.some((name) => name.includes('Vermont_Death'))).toBe(true);
  // Fixture publisher files are read once to hash in verifySourceFiles, and a second time ONLY for rebuilt se_deaths.
  const pubCounts = new Map<string, number>();
  for (const name of archive.publisherReads.slice(publisherReadsBefore)) {
    pubCounts.set(name, (pubCounts.get(name) ?? 0) + 1);
  }
  expect(pubCounts.get('Doda_csv.zip')).toBe(2);
  for (const [name, count] of pubCounts) {
    if (name !== 'Doda_csv.zip') expect(count, name).toBe(1);
  }

  // After rebuild, hi_marriages reports privacy_year_to: 1941, serves 1935, and still withholds 1942.
  const refsAfter = await runToolContract(listReferenceTool, {
    topic: 'sources',
    filter: 'hi_marriages',
  });
  expectParity(refsAfter);
  expect(refsAfter.structuredContent).toMatchObject({
    data: [
      expect.objectContaining({
        id: 'hi_marriages',
        ready: true,
        year_to: 1941,
        privacy_year_to: 1941,
        published_year_to: 2023,
      }),
    ],
  });
  const hi1935 = await runToolContract(searchRecordsTool, {
    source: 'hi_marriages',
    last_name: 'Bride',
    year_from: 1930,
    year_to: 1941,
  });
  expectParity(hi1935);
  expect(hi1935.structuredContent).toMatchObject({
    total: 1,
    records: [
      { persons: [{ name: 'MidCentury Bride', role: 'bride' }], event_date: { year: 1935 } },
    ],
  });

  // mn_deaths matches maiden name and projects parents + widowed spouse; vt_deaths projects father_surname.
  const mnMaiden = await runToolContract(searchRecordsTool, {
    source: 'mn_deaths',
    last_name: 'Maiden',
  });
  expectParity(mnMaiden);
  expect(mnMaiden.structuredContent).toMatchObject({
    total: 5,
    records: expect.arrayContaining([
      expect.objectContaining({
        persons: [
          { name: 'Fixture Person', role: 'decedent' },
          { name: 'Arthur Maiden', role: 'father' },
          { name: 'Late Spouse', role: 'spouse' },
        ],
        details: expect.objectContaining({
          publisher: 'Minnesota Department of Health; Reclaim the Records',
          maiden_name: 'Maiden',
        }),
      }),
    ]),
  });
  const vtHit = await runToolContract(searchRecordsTool, {
    source: 'vt_deaths',
    last_name: 'Person',
  });
  expectParity(vtHit);
  expect(vtHit.structuredContent).toMatchObject({
    total: 1,
    records: [
      {
        details: {
          publisher: 'Vermont Department of Health; Reclaim the Records',
          father_surname: 'St. George',
        },
      },
    ],
  });
}, 20_000);

it('attaches details.publisher on mirrored outcomes in genealogy_find_person (#87)', async () => {
  fixtureArchive('nsw_estates');
  await buildMirror('refresh', signal());
  const discovery = await runToolContract(findPersonTool, {
    last_name: 'Smith',
    sources: ['nsw_estates'],
  });
  expectParity(discovery);
  expect(discovery.structuredContent).toMatchObject({
    records: [
      {
        source: 'nsw_estates',
        status: 'ok',
        rows: [
          {
            details: {
              publisher: 'Museums of History NSW',
              release: { file: 'deceased-estates.csv' },
            },
          },
        ],
      },
    ],
  });
  expect(resultText(discovery)).toContain('Museums of History NSW');
}, 15_000);

it('supports Wave 3 core primitives: manifest_id tokens, same-party FTS isolation, case_records lookup, and source hooks (#60, #66, #68, #70, #71)', async () => {
  queryInProcess();
  // 1. manifest_id tokens stay distinct from voyage_id and plain place tokens.
  const manifestHex = manifestTokens('M-1042');
  expect(manifestHex.every((token) => token.startsWith('m'))).toBe(true);
  expect(manifestHex).not.toEqual(nameTokens('M-1042'));

  // 2. Multi-party store (`record_parties` + `record_parties_fts`) enforces same-party isolation,
  // zero duplicate rows, pagination/total accuracy, upsert cleanup, and `case_records` reads.
  const dbPath = join(directory, 'multiparty.sqlite');
  const store = sourceStore(dbPath, { multiParty: true, caseRecords: true });
  try {
    const mirror = defineMirror({
      name: 'test_multiparty',
      store,
      async *sync() {
        const rows = [
          toRecordRow(
            0,
            1,
            {
              first: '',
              last: '',
              parties: [
                { first: nameTokens('Izaak').join(' '), last: surnameIndex('Delport') },
                { first: nameTokens('Maria').join(' '), last: surnameIndex('Botha') },
              ],
              place: [...nameTokens('Stellenbosch'), ...manifestTokens('M-1042')].join(' '),
              record: {
                record_type: 'tax census',
                persons: [
                  { name: 'Izaak Delport', role: 'head' },
                  { name: 'Maria Botha', role: 'wife' },
                ],
                event_date: { raw: '1750', year: 1750 },
                event_place: 'Stellenbosch',
                details: { birth_date: { raw: '1720', year: 1720 } },
              },
            },
            true,
          ),
          // Two matching parties in one row must count and return ONCE (zero duplicate rows).
          toRecordRow(
            0,
            2,
            {
              first: '',
              last: '',
              parties: [
                { first: nameTokens('Jan').join(' '), last: surnameIndex('Botha') },
                { first: nameTokens('Jan').join(' '), last: surnameIndex('Botha') },
              ],
              place: nameTokens('Stellenbosch').join(' '),
              record: {
                record_type: 'tax census',
                persons: [
                  { name: 'Jan Botha', role: 'head' },
                  { name: 'Jan Botha', role: 'son' },
                ],
                event_date: { raw: '1755', year: 1755 },
                event_place: 'Stellenbosch',
                details: {},
              },
            },
            true,
          ),
          // Single-party row without explicit `parties` auto-indexes into `record_parties`.
          toRecordRow(
            0,
            3,
            {
              first: nameTokens('Willem').join(' '),
              last: surnameIndex('Nel'),
              place: nameTokens('Paarl').join(' '),
              record: {
                record_type: 'tax census',
                persons: [{ name: 'Willem Nel', role: 'head' }],
                event_date: { raw: '1760', year: 1760 },
                event_place: 'Paarl',
                details: {},
              },
            },
            true,
          ),
        ];
        yield {
          records: rows,
          cursor: JSON.stringify({ file: 1, ordinal: 0, accepted: 0 }),
          checkpoint: formatFileCheckpoint([{ input: 3, accepted: 3 }]),
        };
      },
    });
    await mirror.runSync({ mode: 'init', signal: signal() });
    expect(
      await writeCaseRecords(store, [
        {
          recordId: 'test_court:42',
          body: {
            citation: { volume: 'A I:1' },
            persons: [{ name: 'Per Svensson', role: 'plaintiff' }],
          },
        },
      ]),
    ).toBe(1);
    await verifyStore(store, 'test_multiparty', 3, true);
  } finally {
    await store.close();
  }
  {
    using inspected = openImmutableDatabase(dbPath);
    const plan = inspected
      .prepare('EXPLAIN QUERY PLAN DELETE FROM record_parties WHERE record_rowid = ?')
      .all(1) as Array<{ detail: string }>;
    expect(
      plan.some((step) =>
        /USING (?:COVERING )?INDEX record_parties_record_rowid/u.test(step.detail),
      ),
    ).toBe(true);
  }

  const f = (value: string) => `first_name : "${nameTokens(value).join(' ')}"`;
  const l = (value: string) => `last_name : "${surnameIndex(value)}"`;
  const p = (tokens: string[]) => `place : "${tokens.join(' ')}"`;

  // Same-party hits: Izaak + Delport matches, Maria + Botha matches.
  expect(
    (
      await reader.readMirrorRows(
        { path: dbPath, partyMatch: `${f('Izaak')} AND ${l('Delport')}`, limit: 10, offset: 0 },
        signal(),
      )
    ).total,
  ).toBe(1);
  expect(
    (
      await reader.readMirrorRows(
        { path: dbPath, partyMatch: `${f('Maria')} AND ${l('Botha')}`, limit: 10, offset: 0 },
        signal(),
      )
    ).total,
  ).toBe(1);
  // Cross-party miss: Izaak (party 1) + Botha (party 2) MUST NOT match!
  expect(
    (
      await reader.readMirrorRows(
        { path: dbPath, partyMatch: `${f('Izaak')} AND ${l('Botha')}`, limit: 10, offset: 0 },
        signal(),
      )
    ).total,
  ).toBe(0);
  // Duplicate-party dedup: two Jan Bothas in row 2 returns total 1, 1 row.
  const dedup = await reader.readMirrorRows(
    { path: dbPath, partyMatch: `${f('Jan')} AND ${l('Botha')}`, limit: 10, offset: 0 },
    signal(),
  );
  expect(dedup.total).toBe(1);
  expect(dedup.rows).toHaveLength(1);
  // Combined partyMatch + place/manifest_id + year + birthYear + offset past end.
  expect(
    (
      await reader.readMirrorRows(
        {
          path: dbPath,
          partyMatch: `${f('Izaak')} AND ${l('Delport')}`,
          match: `${p(nameTokens('Stellenbosch'))} AND ${p(manifestHex)}`,
          yearFrom: 1749,
          yearTo: 1751,
          birthYearFrom: 1719,
          birthYearTo: 1721,
          limit: 10,
          offset: 0,
        },
        signal(),
      )
    ).total,
  ).toBe(1);
  expect(
    (
      await reader.readMirrorRows(
        {
          path: dbPath,
          partyMatch: `${f('Izaak')} AND ${l('Delport')}`,
          match: p(nameTokens('Paarl')),
          limit: 10,
          offset: 0,
        },
        signal(),
      )
    ).total,
  ).toBe(0);
  const pastEnd = await reader.readMirrorRows(
    { path: dbPath, partyMatch: `${f('Willem')} AND ${l('Nel')}`, limit: 1, offset: 2 },
    signal(),
  );
  expect(pastEnd).toEqual({ total: 1, rows: [] });

  // 3. `getMirrorRecord` through published snapshot: hit, miss, disabled, not_ready, plus `extraNotices` hook.
  fixtureArchive('vt_deaths');
  registerSourceHook('vt_deaths', {
    caseRecords: true,
    afterSync: async (s) => {
      await writeCaseRecords(s, [
        {
          recordId: 'vt_deaths:99',
          body: {
            citation: { archive: 'Vermont State Archives' },
            persons: [{ name: 'Fixture Person', role: 'decedent' }],
          },
        },
      ]);
      return;
    },
    extraNotices: (_input, records) => (records.length > 0 ? ['Hook notice attached.'] : []),
  });
  try {
    await buildMirror('refresh', signal());
    const found = await getMirrorRecord('vt_deaths', 'vt_deaths:99', signal());
    expect(found).toEqual({
      source: 'vt_deaths',
      record_id: 'vt_deaths:99',
      found: true,
      citation: {
        publisher: 'Vermont Department of Health; Reclaim the Records',
        archive: 'Vermont State Archives',
      },
      persons: [{ name: 'Fixture Person', role: 'decedent' }],
    });
    const missed = await getMirrorRecord('vt_deaths', 'vt_deaths:missing', signal());
    expect(missed).toMatchObject({
      source: 'vt_deaths',
      record_id: 'vt_deaths:missing',
      found: false,
      guidance: expect.stringContaining('source=vt_deaths'),
    });
    const searched = await runToolContract(searchRecordsTool, {
      source: 'vt_deaths',
      last_name: 'Person',
    });
    expectParity(searched);
    expect(searched.structuredContent).toMatchObject({
      notices: expect.arrayContaining(['Hook notice attached.']),
    });
    vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'false');
    await expect(getMirrorRecord('vt_deaths', 'vt_deaths:99', signal())).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'mirror_disabled' },
    });
  } finally {
    // Clear the test hook from the shared registry.
    registerSourceHook('vt_deaths', {});
  }
}, 20_000);
