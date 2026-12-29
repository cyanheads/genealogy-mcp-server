/**
 * @fileoverview NARA fixed-width archives through an isolated SQLite snapshot and both tool surfaces.
 * @module tests/mirror/nara-fixed
 */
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
import * as sources from '../../src/services/mirror/mirror-sources.js';
import { armyFile, armySource, projectCard } from '../../src/services/mirror/nara/army.js';
import * as codes from '../../src/services/mirror/nara/army-codes.js';
import { irishFile, irishSource } from '../../src/services/mirror/nara/irish.js';
import { expectInvalid, expectParity } from '../records/fixtures.js';
import { fixtureArchive } from './archive-fixture.js';

const originalSources = [...sources.mirrorSources];
let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'genealogy-nara-'));
  vi.stubEnv('GENEALOGY_MIRROR_PATH', root);
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
  vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
  sources.mirrorSources.splice(0, originalSources.length, irishSource, armySource);
  vi.spyOn(sources, 'selectMirrorFiles').mockReturnValue([irishFile, armyFile]);
  // Exercise the real worker query in-process. Subprocess dispatch is covered in mirror.test.ts.
  vi.spyOn(reader, 'readMirrorRows').mockImplementation(async (query) => executeSearchQuery(query));
  fixtureArchive();
  await buildMirror('refresh', new AbortController().signal);
});
afterAll(async () => {
  sources.mirrorSources.splice(0, 2, ...originalSources);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it('joins the Famine Irish passengers by date and distinguishes the passenger’s embarkation port', async () => {
  const source = 'us_irish_famine_arrivals';
  const query = { source, manifest_id: '2483' };
  const voyages = await runToolContract(searchRecordsTool, query);
  expectParity(voyages);
  expect(voyages.structuredContent).toMatchObject({
    total: 2,
    records: [
      {
        event_date: { year: 1847, month: 5, day: 22 },
        details: { ship: 'ADAM WRIGHT', manifest_id: '00002483', relation: 'wife' },
      },
      { event_date: { year: 1848, month: 5, day: 25 }, details: { relation: 'son' } },
    ],
  });
  expect(voyages.structuredContent).not.toHaveProperty('records.1.details.ship');
  const mary = await runToolContract(searchRecordsTool, {
    ...query,
    manifest_id: '00002483',
    first_name: 'Mary',
    ship: 'Adam Wright',
    birth_year_from: 1813,
    birth_year_to: 1813,
  });
  expectParity(mary);
  expect(mary.structuredContent).toMatchObject({
    total: 1,
    records: [
      {
        details: { country_of_origin: 'IRELAND', birth_date: { year: 1813, status: 'estimated' } },
      },
    ],
  });
  const conflict = await runToolContract(searchRecordsTool, { source, manifest_id: '3420' });
  expectParity(conflict);
  expect(conflict.structuredContent).toMatchObject({
    records: [
      {
        event_date: { year: 1848 },
        details: { manifest_date_discrepancy: ['01-16-1849'], occupation: 'FARMER' },
      },
    ],
  });
  const ports = await runToolContract(searchRecordsTool, { source, manifest_id: '1019' });
  expectParity(ports);
  expect(ports.structuredContent).toMatchObject({
    records: [
      {
        details: {
          country_of_origin: 'GREAT BRITAIN',
          embarkation_port: 'PORT AU PRINCE, HAITI',
          ship_embarkation_port: 'HAITI',
        },
      },
    ],
  });
  const ages = await runToolContract(searchRecordsTool, { source, manifest_id: '771' });
  expectParity(ages);
  expect(ages.structuredContent).toMatchObject({
    total: 4,
    records: [
      { details: { age: 'born at sea', relation: 'daughter', occupation: 'FARMERS & LABORERS' } },
      { details: { age: '1 month', birth_date: { year: 1845, status: 'estimated' } } },
      { details: { relation: 'R', occupation: 'XXX' } },
      { details: { age_code: '912' } },
    ],
  });
  for (const index of [2, 3])
    expect(ages.structuredContent).not.toHaveProperty(`records.${index}.details.birth_date`);
});

it('decodes Irish occupations, transit and ages from the collection’s own lists', async () => {
  const listed = await runToolContract(searchRecordsTool, {
    source: 'us_irish_famine_arrivals',
    manifest_id: '906',
  });
  expectParity(listed);
  expect(listed.structuredContent).toMatchObject({
    total: 4,
    records: [
      { details: { occupation: 'CHANDLER', transit: 'Temporary visit' } },
      { details: { occupation: 'PLOUGHMAN', age_code: '144' } },
      { details: { occupation: 'IRON FOUNDER', transit: 'Staying in the US' } },
      { details: { occupation: 'CRR' } },
    ],
  });
  expect(listed.structuredContent).not.toHaveProperty('records.1.details.birth_date');
});

it('searches enlistment cards by residence, preserves repeated serials and withholds recent births before paging', async () => {
  const source = 'us_army_enlistments';
  const query = {
    source,
    first_name: 'Kurt',
    last_name: 'Vonnegut',
    birth_year_from: 1922,
    birth_year_to: 1922,
    year_from: 1942,
    year_to: 1942,
  };
  const kurt = await runToolContract(searchRecordsTool, { ...query, place: 'Marion, Indiana' });
  expectParity(kurt);
  expect(kurt.structuredContent).toMatchObject({
    total: 1,
    records: [
      {
        event_date: { year: 1942, month: 11, day: 5 },
        event_place: 'ITHACA NEW YORK',
        details: {
          serial_number: '12102964',
          birth_date: { year: 1922 },
          residence_county: 'MARION',
          residence_state: 'INDIANA',
          civilian_occupation: 'Student',
        },
      },
    ],
  });
  for (const last_name of ['Delacruz', 'De La Cruz']) {
    const doy = await runToolContract(searchRecordsTool, { source, first_name: 'Doy', last_name });
    expectParity(doy);
    expect(doy.structuredContent).toMatchObject({
      total: 1,
      records: [{ details: { serial_number: '12102964' } }],
    });
  }
  for (const input of [
    { ...query, place: 'Ithaca' },
    { source, last_name: 'Smith' },
    { source, last_name: 'Withheld' },
    { source, last_name: 'Desarro' },
    { source, last_name: 'Rutledge' },
  ]) {
    const empty = await runToolContract(searchRecordsTool, input);
    expectParity(empty);
    expect(empty.structuredContent).toMatchObject({ total: 0, records: [] });
  }
  // Only Vonnegut, De La Cruz and Smithy have a birth year the published snapshot may rely on.
  expect(mirrorStatus(source)).toMatchObject({ total: 3 });
  const past = await runToolContract(searchRecordsTool, { ...query, limit: 3000, offset: 10 });
  expectParity(past);
  expect(past.structuredContent).toMatchObject({
    total: 1,
    records: [],
    limit: 700,
    has_more: false,
  });
  expectInvalid(
    await runToolContract(searchRecordsTool, { ...query, ship: 'Queen' }),
    'unsupported',
    'unsupported_filter',
  );
});

const card =
  '12102964VONNEGUT KURT JR        510972348051142P5T 8   43  40330512216992674163300901.83 ';
const field = (column: number, text: string) =>
  card.slice(0, column - 1) + text + card.slice(column - 1 + text.length);
it('uses the exclusive snapshot cutoff, preserves sparse private evidence and rejects implausible births', () => {
  expect(projectCard(card, 1922, codes)).toBeUndefined();
  expect(projectCard(card, 1923, codes)?.record.details).toMatchObject({
    birth_place: 'INDIANA',
    grade: 'Private',
    education: '2 years of college',
    marital_status: 'Single, without dependents',
  });
  expect(projectCard(field(67, '26'), 1930, codes)).toBeUndefined();
  expect(projectCard(field(67, '25'), 1926, codes)?.record.details.birth_date).toMatchObject({
    year: 1925,
  });
  expect(projectCard(field(67, '98'), 1926, codes)?.record.details.birth_date).toMatchObject({
    year: 1898,
  });
  expect(projectCard(field(67, '  '), 1926, codes)).toBeUndefined();
  expect(projectCard(field(67, '  '), undefined, codes)?.record.details).not.toHaveProperty(
    'birth_date',
  );
  expect(projectCard(field(80, ' '), 1926, codes)).toBeUndefined();
  expect(projectCard(field(42, '320142'), 1926, codes)?.record.event_date).toEqual({
    raw: '320142',
    year: 1942,
  });
  expect(projectCard(field(42, '0101??'), 1926, codes)).toBeUndefined();
  expect(projectCard(field(71, 'xyz'), 1926, codes)?.record.details.civilian_occupation).toBe(
    'xyz',
  );
  expect(projectCard(field(65, 'K2'), 1926, codes)?.record.details.birth_place).toBe(
    'IRISH FREE STATE',
  );
  expect(projectCard(field(33, '98003'), 1926, codes)?.record.details.residence_county).toBe(
    'COCHISE',
  );
  expect(projectCard(field(33, '33039'), 1926, codes)?.record.details.residence_county).toBe(
    'CHESTERFIELD',
  );
  expect(projectCard(field(33, 'N1097'), 1926, codes)?.record.details).toMatchObject({
    residence_state: expect.stringContaining('DANZIG or GERMANY'),
    residence_county: '097',
  });
  expect(projectCard(field(53, 'WAC01'), 1926, codes)?.record.details).toMatchObject({
    branch: 'General Staff Corps',
    branch_from_abbreviation: "Women's Army Corps",
  });
  expect(projectCard(field(67, '99'), 1926, codes)?.record.details.birth_date).toMatchObject({
    year: 1899,
  });
  expect(projectCard(field(67, '99199999'), 1926, codes)).toBeUndefined();
  expect(projectCard(field(67, '26'), undefined, codes)?.record.details.birth_date).toMatchObject({
    year: 1926,
  });
  expect(
    projectCard('ONE OR MORE CARDS WERE UNREADABLE AT THIS LOCATION.'.padEnd(89), undefined, codes),
  ).toBeUndefined();
});

it('withholds personal fields from cards punched before those columns were in use', () => {
  const early =
    '06145932DESARRO JOSEPH          150070888020939        00 0    1500 00000000001 00251.25 ';
  const noisy =
    '06296323BROCK KIETH E           910715994270939        95 7    9155 45979789661 00291.29 ';
  expect(projectCard(early, 1926, codes)).toBeUndefined();
  for (const line of [early, noisy]) {
    const record = projectCard(line, undefined, codes)?.record;
    expect(record).toMatchObject({
      event_date: { year: 1939 },
      details: { serial_number: line.slice(0, 8), residence_state: expect.any(String) },
    });
    for (const key of [
      'birth_date',
      'birth_place',
      'education',
      'civilian_occupation',
      'marital_status',
      'grade',
      'branch',
    ])
      expect(record?.details).not.toHaveProperty(key);
  }
  // The same blank column on a later card doesn't discard the fields around it.
  expect(projectCard(field(69, ' '), 1926, codes)?.record.details.birth_date).toMatchObject({
    year: 1922,
  });
});

it('does not read a run of zeros as a birth in 1900', () => {
  const zeros =
    '13083774RUTLEDGE JAMES H        320213150150243PVT 8NO 02 5   5 000 09920001403 01231.123';
  expect(projectCard(zeros, 1926, codes)).toBeUndefined();
  expect(projectCard(zeros, undefined, codes)?.record.details).not.toHaveProperty('birth_date');
  expect(projectCard(field(67, '00'), 1926, codes)?.record.details.birth_date).toMatchObject({
    year: 1900,
  });
});
