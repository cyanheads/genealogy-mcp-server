/** @fileoverview End-to-end ZSTD Parquet streaming, surname restoration, OCR privacy guards, compact store, resume, and worker tests for 1940 US Census (#166). */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { defineMirror } from '@cyanheads/mcp-ts-core/mirror';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { historicalCutoffYear, recordSchema } from '../../src/services/genealogy/records.js';
import { formatData } from '../../src/services/genealogy/tool-fields.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import { readMirrorRows } from '../../src/services/mirror/mirror-reader.js';
import {
  nameIndexVersion,
  policyVersion,
  publishJson,
  schemaVersion,
  sourceVersion,
} from '../../src/services/mirror/mirror-snapshot.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { verifiedFileStats } from '../../src/services/mirror/mirror-sync.js';
import {
  CENSUS_PARQUET_COLUMNS,
  formatResidence1935,
  isProbablyBaby,
  parseCensusAge,
  restoreCensusName,
  shouldWithholdCensusRow,
} from '../../src/services/mirror/us-census-1940/census-codec.js';
import {
  buildCensusQuery,
  createCensusStore,
  createCensusSync,
  resolveCensusPlace,
} from '../../src/services/mirror/us-census-1940/census-store.js';
import { executeCensusSearchQuery } from '../../src/services/mirror/us-census-1940/census-worker.js';
import {
  CENSUS_HF_COMMIT,
  usCensus1940AuxiliaryFiles,
  usCensus1940Files,
  usCensus1940Hook,
  usCensus1940Source,
  usCensus1940Traits,
} from '../../src/services/mirror/us-census-1940/source.js';
import { expectInvalid, expectParity, resultText } from '../records/fixtures.js';
import { buildZstdParquetFixture, type FixtureCensusRow } from './census-fixture.js';

const sha256Hex = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
const md5Hex = (buf: Buffer) => createHash('md5').update(buf).digest('hex');

const dePage581 = 'population-schedules/de/kent-county/ed/1-24/m-t0627-00544-00581.jpg';
const dePage582 = 'population-schedules/de/kent-county/ed/1-24/m-t0627-00544-00582.jpg';
const dePageShifted = 'population-schedules/de/kent-county/ed/1-24/m-t0627-00544-00599.jpg';
const nvPage001 = 'population-schedules/nv/washoe-county/ed/16-14/m-t0627-02281-00399.jpg';

/**
 * Delaware fixture deliberately placed OUT OF ORDER (page 582 before page 581!) to prove
 * per-district `(page, line)` sorting before cross-page surname carry-down and household grouping.
 */
const deFixtureRows: FixtureCensusRow[] = [
  // Page 582 placed BEFORE page 581 in the Parquet file:
  // Line 1 continues Storey household from page 581 line 40!
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 1,
    name: '- margaret g',
    name_conf: -0.25,
    relation: 'wife',
    sex: 'f',
    race: 'w',
    race_repaired: 'w',
    age: '40',
    age_conf: 0.0,
    marital: 'm',
    birthplace: 'delaware',
    city1935: 'same house',
    county1935: '-',
    state1935: 'same house',
  },
  // Virgie Dill household (lines 2-5)
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 2,
    household: '32',
    name: 'dill herman',
    name_conf: -1.38,
    relation: 'head',
    sex: 'm',
    race: 'w',
    race_repaired: 'w',
    age: '65',
    age_conf: 0.0,
    marital: 'm',
    birthplace: 'delaware',
    city1935: 'same house',
    occupation: 'farmer',
    industry: 'agriculture',
  },
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 3,
    name: '- virgie',
    name_conf: -0.67,
    relation: 'wife',
    sex: 'f',
    race: 'w',
    race_repaired: 'w',
    age: '51',
    age_conf: 0.0,
    marital: 'm',
    birthplace: 'delaware',
    city1935: 'same house',
  },
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 4,
    name: '- edwin',
    name_conf: -0.4,
    relation: 'son',
    sex: 'm',
    race: 'w',
    race_repaired: 'w',
    age: '27',
    age_conf: 0.0,
    marital: 's',
    birthplace: 'delaware',
    city1935: 'same house',
  },
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 5,
    name: '- elva',
    name_conf: -0.35,
    relation: 'daughter',
    sex: 'f',
    race: 'w',
    race_repaired: 'w',
    age: '19',
    age_conf: 0.0,
    marital: 's',
    birthplace: 'delaware',
    city1935: 'same house',
  },
  // Tilden & Martha Hughes household (lines 11-14, 2 underage children withheld in protected mode!)
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 11,
    household: '34',
    name: 'hughes tilden',
    name_conf: -0.1,
    relation: 'head',
    sex: 'm',
    race: 'w',
    race_repaired: 'w',
    age: '38',
    age_conf: 0.0,
    marital: 'm',
    birthplace: 'delaware',
    city1935: 'same house',
    occupation: 'farmer',
    industry: 'agriculture',
  },
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 12,
    name: 'martha',
    name_conf: -1.08,
    relation: 'wife',
    sex: 'f',
    race: 'w',
    race_repaired: 'w',
    age: '35',
    age_conf: -0.08,
    marital: 'm',
    birthplace: 'maryland',
    city1935: 'same house',
  },
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 13,
    name: 'norma jean',
    name_conf: -0.2,
    relation: 'daughter',
    sex: 'f',
    race: 'w',
    race_repaired: 'w',
    age: '12',
    age_conf: 0.0,
    marital: 's',
    school: 'yes',
    grade: '6',
    birthplace: 'delaware',
    city1935: 'same house',
  },
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 14,
    name: 'samuel',
    name_conf: -0.15,
    relation: 'son',
    sex: 'm',
    race: 'w',
    race_repaired: 'w',
    age: '10',
    age_conf: 0.0,
    marital: 's',
    school: 'yes',
    grade: '4',
    birthplace: 'delaware',
    city1935: 'same house',
  },
  // Privacy guard test household (compound surname + 2-word kin + baby/over-110/low-conf/fraction withheld!)
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 20,
    household: '35',
    name: 'van winkle benjamin f',
    name_conf: -0.12,
    relation: 'head',
    sex: 'm',
    race: 'w', // raw race wrong; race_repaired must win!
    race_repaired: 'jp',
    age: '45',
    age_conf: 0.0,
    marital: 'm',
    birthplace: 'japan',
    city1935: 'same place',
    occupation: '-',
    industry: '-',
  },
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 21,
    name: 'mary l',
    name_conf: -0.3,
    relation: 'wife',
    sex: 'f',
    race: 'w',
    race_repaired: 'jp',
    age: '42',
    age_conf: 0.0,
    marital: 'm',
    birthplace: 'delaware',
    city1935: 'same place',
  },
  // Misread infant fraction (`age_probably_baby`: age=44, conf=0, son, no school, grade=0, no labor, no 1935)
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 22,
    name: '- babyvance',
    name_conf: -0.1,
    relation: 'son',
    sex: 'm',
    race: 'w',
    race_repaired: 'jp',
    age: '44',
    age_conf: 0.0,
    marital: 's',
    school: 'no',
    grade: '0',
    birthplace: 'delaware',
  },
  // Age > 110 withheld
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 23,
    name: '- oldghost',
    name_conf: -0.1,
    relation: 'father',
    sex: 'm',
    race: 'w',
    race_repaired: 'jp',
    age: '115',
    age_conf: 0.0,
    marital: 'wd',
    birthplace: 'delaware',
    city1935: 'same house',
  },
  // Low age_conf (< -1.0) withheld
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 24,
    name: '- lowconf',
    name_conf: -0.1,
    relation: 'brother',
    sex: 'm',
    race: 'w',
    race_repaired: 'jp',
    age: '30',
    age_conf: -1.25,
    marital: 's',
    birthplace: 'delaware',
    city1935: 'same house',
  },
  // Infant fraction 6/12 withheld under protected mode, admitted under unprotected mode
  {
    page: dePage582,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 25,
    name: '- infantfrac',
    name_conf: -0.1,
    relation: 'daughter',
    sex: 'f',
    race: 'w',
    race_repaired: 'jp',
    age: '6/12',
    age_conf: 0.0,
    marital: 's',
    birthplace: 'delaware',
  },
  // Page 581 placed AFTER page 582 in the Parquet file (must sort BEFORE page 582!)
  {
    page: dePage581,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 40,
    household: '31',
    name: 'storey william j',
    name_conf: -0.05,
    relation: 'head',
    sex: 'm',
    race: 'w',
    race_repaired: 'w',
    age: '44',
    age_conf: 0.0,
    marital: 'm',
    birthplace: 'delaware',
    city1935: 'same house',
  },
  // Column-shifted page (5 rows with age in {'w', 'neg'} plus 1 seemingly adult row -> ALL blocked!)
  ...[1, 2, 3, 4, 5].map((line) => ({
    page: dePageShifted,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line,
    household: String(90 + line),
    name: `shiftedperson p${line}`,
    name_conf: 0.0,
    relation: 'head',
    sex: 'm',
    race: 'w',
    race_repaired: 'w',
    age: line % 2 === 0 ? 'neg' : 'w',
    age_conf: 0.0,
    marital: 'm',
    birthplace: 'delaware',
    city1935: 'same house',
  })),
  {
    page: dePageShifted,
    state: 'de',
    county: 'kent-county',
    district: '1-24',
    line: 6,
    household: '96',
    name: 'shiftedadult sam',
    name_conf: 0.0,
    relation: 'head',
    sex: 'm',
    race: 'w',
    race_repaired: 'w',
    age: '40',
    age_conf: 0.0,
    marital: 'm',
    birthplace: 'delaware',
    city1935: 'same house',
  },
];

const nvFixtureRows: FixtureCensusRow[] = [
  {
    page: nvPage001,
    state: 'nv',
    county: 'washoe-county',
    district: '16-14',
    line: 1,
    household: '10',
    name: "o'brien patrick",
    name_conf: -0.2,
    relation: 'head',
    sex: 'm',
    race: 'w',
    race_repaired: 'w',
    age: '36',
    age_conf: 0.0,
    marital: 'm',
    birthplace: 'nevada',
    city1935: 'reno',
    county1935: 'washoe',
    state1935: 'nevada',
  },
  {
    page: nvPage001,
    state: 'nv',
    county: 'washoe-county',
    district: '16-14',
    line: 2,
    household: '11',
    name: 'weiss hans',
    name_conf: -0.15,
    relation: 'head',
    sex: 'm',
    race: 'w',
    race_repaired: 'w',
    age: '50',
    age_conf: 0.0,
    marital: 's',
    birthplace: 'germany',
    city1935: 'reno',
  },
];

const deMetadataJson = JSON.stringify({
  name: 'Delaware',
  abbreviation: 'DE',
  county: [
    {
      name: 'Kent County',
      'ed-summary': [
        {
          ed: '1-24',
          description:
            'REPRESENTATIVE DISTRICT 6 N OF HIGHWAY 57 VIA HUGHES CROSSROADS AND DILLS SCHOOL; WILLOW GROVE',
        },
      ],
    },
  ],
});

const nvMetadataJson = JSON.stringify({
  name: 'Nevada',
  abbreviation: 'NV',
  county: [
    {
      name: 'Washoe County',
      'ed-summary': [{ ed: '16-14', description: 'RENO CITY WARD 2' }],
    },
  ],
});

function makeFixtureState(
  st: string,
  rows: readonly FixtureCensusRow[],
  metadataJson: string,
  columns?: readonly string[],
): { auxBuf: Buffer; auxFile: MirrorFile; pqBuf: Buffer; pqFile: MirrorFile } {
  const pqBuf = buildZstdParquetFixture(rows, columns);
  const auxBuf = Buffer.from(metadataJson, 'utf8');
  return {
    pqBuf,
    auxBuf,
    pqFile: {
      source: 'us_census_1940',
      item: `https://huggingface.co/datasets/trans-co/us-census/resolve/${CENSUS_HF_COMMIT}/1940/people/`,
      page: 'https://huggingface.co/datasets/trans-co/us-census',
      name: `${st}.parquet`,
      date: '2027-01-02',
      bytes: pqBuf.length,
      sha256: sha256Hex(pqBuf),
      layout: 'us_census_1940',
    },
    auxFile: {
      source: 'us_census_1940',
      item: 'https://nara-1940-census.s3.us-east-2.amazonaws.com/metadata/json/',
      page: 'https://nara-1940-census.s3.us-east-2.amazonaws.com/?list-type=2&prefix=metadata/json/',
      name: `${st}.json`,
      date: '2021-03-17',
      bytes: auxBuf.length,
      md5: md5Hex(auxBuf),
      layout: 'us_census_1940_metadata',
    },
  };
}

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'genealogy-census1940-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('us_census_1940 manifest, codec, surname restoration, and privacy guards', () => {
  it('exposes verified 49-state HF Parquet + NARA S3 manifests, descriptor, and traits', () => {
    expect(usCensus1940Source.id).toBe('us_census_1940');
    expect(usCensus1940Source.kind).toBe('census');
    expect(usCensus1940Source.country).toEqual(['US']);
    expect(usCensus1940Source.year_from).toBe(1940);
    expect(usCensus1940Source.year_to).toBe(1940);
    expect(usCensus1940Source.searchable_year_from).toBe(1940);
    expect(usCensus1940Source.searchable_year_to).toBe(1940);
    expect(usCensus1940Source.description).toContain('unchecked by humans');
    expect(usCensus1940Source.description).toContain('race_repaired');
    expect(usCensus1940Source.description).toContain('CC BY 4.0');
    expect(usCensus1940Traits).toEqual({
      pageLimit: 600,
      group: 'census',
      window: 'lifetime',
      historical: false,
    });
    expect(usCensus1940Files).toHaveLength(49);
    expect(usCensus1940AuxiliaryFiles).toHaveLength(49);
    expect(usCensus1940Files.reduce((sum, f) => sum + f.bytes, 0)).toBe(5_318_872_240);
    expect(usCensus1940AuxiliaryFiles.reduce((sum, f) => sum + f.bytes, 0)).toBe(460_836_500);
    for (const file of usCensus1940Files) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(file.md5).toBeUndefined();
      expect(file.item).toContain(CENSUS_HF_COMMIT);
    }
    for (const file of usCensus1940AuxiliaryFiles) {
      expect(file.md5).toMatch(/^[0-9a-f]{32}$/);
    }
    expect(usCensus1940Files.map((f) => f.name.replace('.parquet', ''))).toEqual(
      usCensus1940AuxiliaryFiles.map((f) => f.name.replace('.json', '')),
    );
  });

  it('restores omitted surnames across dashes, single words, two-word kin, heads, and compound particles', () => {
    // Leading dashes inherit currentSurname (including leading-dash head)
    expect(restoreCensusName('- virgie', 'wife', 'dill')).toEqual({
      firstName: 'virgie',
      lastName: 'dill',
      inferred: true,
      nameAsRead: '- virgie',
      nextSurname: 'dill',
    });
    expect(restoreCensusName('— axel', 'head', 'nystrom')).toEqual({
      firstName: 'axel',
      lastName: 'nystrom',
      inferred: true,
      nameAsRead: '— axel',
      nextSurname: 'nystrom',
    });
    // Single-word head sets currentSurname, never inherits
    expect(restoreCensusName('washington', 'head', 'previous')).toEqual({
      firstName: '',
      lastName: 'washington',
      inferred: false,
      nameAsRead: null,
      nextSurname: 'washington',
    });
    // Single-word non-head inherits currentSurname
    expect(restoreCensusName('martha', 'wife', 'hughes')).toEqual({
      firstName: 'martha',
      lastName: 'hughes',
      inferred: true,
      nameAsRead: 'martha',
      nextSurname: 'hughes',
    });
    // Two-word non-head kin with initial/suffix inherits currentSurname
    expect(restoreCensusName('mary l', 'wife', 'collins')).toEqual({
      firstName: 'mary l',
      lastName: 'collins',
      inferred: true,
      nameAsRead: 'mary l',
      nextSurname: 'collins',
    });
    expect(restoreCensusName('george jr', 'son', 'collins')).toEqual({
      firstName: 'george jr',
      lastName: 'collins',
      inferred: true,
      nameAsRead: 'george jr',
      nextSurname: 'collins',
    });
    // Two-word non-kin lodger stays explicit surname + initial
    expect(restoreCensusName('barcus e', 'lodger', 'porter')).toEqual({
      firstName: 'e',
      lastName: 'barcus',
      inferred: false,
      nameAsRead: null,
      nextSurname: 'barcus',
    });
    // Compound surname particles match splitArmyName
    expect(restoreCensusName('van winkle benjamin f', 'head', '')).toEqual({
      firstName: 'benjamin f',
      lastName: 'van winkle',
      inferred: false,
      nameAsRead: null,
      nextSurname: 'van winkle',
    });
    expect(restoreCensusName('van der berg anna', 'head', '')).toEqual({
      firstName: 'anna',
      lastName: 'van der berg',
      inferred: false,
      nameAsRead: null,
      nextSurname: 'van der berg',
    });
    // Blank or dash-only lines return undefined
    expect(restoreCensusName('', 'son', 'dill')).toBeUndefined();
    expect(restoreCensusName('--', 'son', 'dill')).toBeUndefined();
  });

  it('enforces all four OCR privacy guards, baby heuristics, residence cleanup, and place parsing', () => {
    const baseRow = {
      page: dePage582,
      state: 'de',
      county: 'kent-county',
      district: '1-24',
      line: 1,
      household: null,
      name: '- test',
      nameConf: -0.1,
      relation: 'son',
      sex: 'm',
      raceRepaired: 'w',
      age: '14',
      ageConf: -1.0,
      marital: 's',
      school: 'no',
      grade: '0',
      birthplace: 'delaware',
      city1935: 'same house',
      county1935: null,
      state1935: null,
      atwork: null,
      emergency: null,
      seeking: null,
      hasjob: null,
      other: null,
      occupation: null,
      industry: null,
    };

    // Boundary age=14 under cutoff=1927 (1940 - 14 = 1926 < 1927) & ageConf=-1.0 passes!
    expect(shouldWithholdCensusRow(baseRow, false, 1927)).toBe(false);
    // age=13 (1940 - 13 = 1927 >= 1927) withheld!
    expect(shouldWithholdCensusRow({ ...baseRow, age: '13' }, false, 1927)).toBe(true);
    // age=110 passes, age=111 withheld!
    expect(shouldWithholdCensusRow({ ...baseRow, age: '110' }, false, 1927)).toBe(false);
    expect(shouldWithholdCensusRow({ ...baseRow, age: '111' }, false, 1927)).toBe(true);
    // ageConf < -1.0 or null/NaN withheld!
    expect(shouldWithholdCensusRow({ ...baseRow, ageConf: -1.01 }, false, 1927)).toBe(true);
    expect(shouldWithholdCensusRow({ ...baseRow, ageConf: null }, false, 1927)).toBe(true);
    // Shifted page withheld!
    expect(shouldWithholdCensusRow(baseRow, true, 1927)).toBe(true);
    // age_probably_baby: child with no school, grade=0, blank labor-force & 1935 residence withheld!
    const babyLike = { ...baseRow, age: '44', ageConf: 0.0, city1935: null };
    expect(isProbablyBaby(babyLike)).toBe(true);
    expect(shouldWithholdCensusRow(babyLike, false, 1927)).toBe(true);
    expect(isProbablyBaby({ ...babyLike, school: 'yes' })).toBe(false);
    expect(isProbablyBaby({ ...babyLike, grade: 'h-2' })).toBe(false);
    expect(isProbablyBaby({ ...babyLike, atwork: 'yes' })).toBe(false);
    // Unprotected mode admits all!
    expect(
      shouldWithholdCensusRow({ ...baseRow, age: '6/12', ageConf: -5.0 }, true, undefined),
    ).toBe(false);

    expect(parseCensusAge('6/12')).toEqual({ kind: 'fraction', raw: '6/12' });
    expect(parseCensusAge('38')).toEqual({ kind: 'int', value: 38 });
    expect(formatResidence1935('same house', '-', 'same house')).toBe('same house');
    expect(formatResidence1935('reno', 'washoe', 'nevada')).toBe('reno, washoe, nevada');
    expect(resolveCensusPlace('Kent County, Delaware')).toEqual({
      state: 'Delaware',
      placeMatch: '"kent" AND "county"',
    });
    expect(resolveCensusPlace('DE')).toEqual({ state: 'Delaware' });
    expect(resolveCensusPlace('Washington, DC')).toEqual({ state: 'District of Columbia' });
    expect(resolveCensusPlace('Washington, D.C.')).toEqual({ state: 'District of Columbia' });
    expect(resolveCensusPlace('D.C.')).toEqual({ state: 'District of Columbia' });
    expect(resolveCensusPlace('New York, N.Y.')).toEqual({
      state: 'New York',
      placeMatch: '"new" AND "york"',
    });
  });
});

describe('us_census_1940 end-to-end streaming build, privacy, resume, worker, and MCP tool parity', () => {
  it('streams ZSTD Parquet into compact SQLite, enforces privacy, hydrates households via worker + searchRecordsTool, and cleans staging', async () => {
    const de = makeFixtureState('de', deFixtureRows, deMetadataJson);
    const nv = makeFixtureState('nv', nvFixtureRows, nvMetadataJson);
    const bodyByName = new Map<string, Buffer>([
      [de.pqFile.name, de.pqBuf],
      [de.auxFile.name, de.auxBuf],
      [nv.pqFile.name, nv.pqBuf],
      [nv.auxFile.name, nv.auxBuf],
    ]);

    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string, init?: RequestInit) => {
        const url = input instanceof URL ? input : new URL(input);
        const name = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
        if (url.hostname === 'huggingface.co') {
          return new Response(null, {
            status: 302,
            headers: { location: `https://us.aws.cdn.hf.co/xet-bridge-us/test/${name}` },
          });
        }
        if (
          url.hostname !== 'us.aws.cdn.hf.co' &&
          url.hostname !== 'nara-1940-census.s3.us-east-2.amazonaws.com'
        ) {
          return new Response(null, { status: 404 });
        }
        const body = bodyByName.get(name);
        if (!body) return new Response(null, { status: 404 });
        // Stream in small chunks to exercise streaming write + SHA-256/MD5 checks.
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i < body.length; i += 257) {
              controller.enqueue(body.subarray(i, Math.min(i + 257, body.length)));
            }
            controller.close();
          },
        });
        return new Response(init?.method === 'HEAD' ? null : stream, {
          status: 200,
          headers: { 'content-length': String(body.length) },
        });
      }),
    );

    const mirrorDir = await makeTempDir();
    const generation = 'generation-11111111-2222-3333-4444-555555555555';
    const root = join(mirrorDir, 'protected');
    const genDir = join(root, generation);
    await mkdir(genDir, { recursive: true });
    const dbPath = join(genDir, 'us_census_1940.sqlite');

    const store = usCensus1940Hook.createStore!(dbPath);
    const cutoff = historicalCutoffYear('birth') + 1;
    const expectedKeptDe = 10; // Storey(2), Dill(4), Hughes(2), Van Winkle(2)
    const expectedKeptNv = 2; // O'Brien(1), Weiss(1)
    const expectedTotal = expectedKeptDe + expectedKeptNv;
    try {
      const sync = usCensus1940Hook.createSync!({
        files: [de.pqFile, nv.pqFile],
        auxiliaryFiles: [de.auxFile, nv.auxFile],
        cutoff,
        descriptor: usCensus1940Source,
        store,
      });
      await defineMirror({ name: 'us_census_1940', store, sync }).runSync({
        mode: 'init',
        signal: new AbortController().signal,
      });

      expect(await store.count()).toBe(expectedTotal);
      expect(verifiedFileStats((await store.readState()).checkpoint)).toEqual([
        { input: deFixtureRows.length, accepted: expectedKeptDe },
        { input: nvFixtureRows.length, accepted: expectedKeptNv },
      ]);
      await usCensus1940Hook.verifyStore!(store, 'us_census_1940', expectedTotal, true);
    } finally {
      await store.close();
    }

    // Staging directory and temporary .part files MUST be cleaned up immediately.
    const entries = await readdir(genDir);
    expect(entries.some((e) => e.includes('stage') || e.endsWith('.part'))).toBe(false);

    // Compact schema check: NO body JSON column, FTS5 + INTEGER PRIMARY KEY plan!
    {
      using db = new DatabaseSync(dbPath, { readOnly: true });
      const cols = (
        db.prepare("SELECT name FROM pragma_table_info('records')").all() as Array<{ name: string }>
      ).map((r) => r.name);
      expect(cols).not.toContain('body');
      expect(cols).toEqual([
        'id',
        'district_id',
        'page_id',
        'household_id',
        'line',
        'last_name',
        'first_name',
        'name_as_read',
        'flags',
        'name_conf_x100',
        'age',
        'rel_id',
        'bp_id',
        'res_1935',
        'occupation',
        'industry',
      ]);
      const plan = db
        .prepare(
          'EXPLAIN QUERY PLAN SELECT records.id FROM records_fts CROSS JOIN records ON records.id = records_fts.rowid WHERE records_fts MATCH ?',
        )
        .all('last_name : "hughes"') as Array<{ detail: string }>;
      const planText = plan.map((p) => p.detail).join('\n');
      expect(planText).toContain('records_fts');
      expect(planText).toContain('INTEGER PRIMARY KEY');
      expect(planText).not.toContain('json_extract');
    }

    // Publish snapshot manifest and exercise full MCP searchRecordsTool (structuredContent + format() parity!)
    await publishJson(join(genDir, 'manifest.json'), {
      version: schemaVersion,
      policyVersion,
      withholdLiving: true,
      cutoff,
      publishedAt: '2027-01-02T00:00:00.000Z',
      sources: {
        us_census_1940: {
          storage: generation,
          total: expectedTotal,
          asOf: '2027-01-02',
          nameIndexVersion,
          sourceVersion: sourceVersion('us_census_1940'),
          cutoff,
          files: [de.pqFile, nv.pqFile],
          auxiliaryFiles: [de.auxFile, nv.auxFile],
          fileCounts: [
            {
              input: deFixtureRows.length,
              accepted: expectedKeptDe,
              excluded: deFixtureRows.length - expectedKeptDe,
            },
            { input: nvFixtureRows.length, accepted: expectedKeptNv, excluded: 0 },
          ],
        },
      },
    });
    await publishJson(join(root, 'active.json'), generation);

    vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
    vi.stubEnv('GENEALOGY_MIRROR_PATH', mirrorDir);
    vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');

    // 1. Hughes in Kent County, Delaware via REAL census-worker subprocess + full MCP tool contract!
    const hughesResult = await runToolContract(searchRecordsTool, {
      source: 'us_census_1940',
      last_name: 'Hughes',
      place: 'Kent County, Delaware',
      birth_year_from: 1900,
      birth_year_to: 1906,
      limit: 10,
      offset: 0,
    });
    expectParity(hughesResult);
    const hughesPage = searchRecordsTool.output.parse(hughesResult.structuredContent);
    expect(hughesPage.total).toBe(2);
    expect(hughesPage.notices).toEqual(
      expect.arrayContaining([
        expect.stringContaining('unchecked by humans'),
        expect.stringContaining('estimated from the age in each entry'),
      ]),
    );
    const [tilden, martha] = hughesPage.records;
    expect(tilden).toMatchObject({
      record_type: 'census',
      persons: [{ name: 'tilden hughes', role: 'head' }],
      event_date: { raw: '1940', year: 1940 },
      event_place: 'Kent County, Delaware',
      url: `https://nara-1940-census.s3.us-east-2.amazonaws.com/${dePage582}`,
      details: {
        scan_url: `https://nara-1940-census.s3.us-east-2.amazonaws.com/${dePage582}`,
        name_as_read: 'hughes tilden',
        name_conf: -0.1,
        age: '38',
        estimated_birth_year: '1901–1902',
        birthplace: 'delaware',
        residence_1935: 'same house',
        occupation: 'farmer',
        industry: 'agriculture',
        sex: 'm',
        race: 'w',
        marital_status: 'm',
        district: '1-24',
        line: 11,
        withheld_household_members: 2,
        household: [
          { line: 11, name: 'tilden hughes', relation: 'head', age: '38' },
          {
            line: 12,
            name: 'martha hughes',
            surname_inferred: true,
            name_as_read: 'martha',
            relation: 'wife',
            age: '35',
          },
        ],
      },
    });
    expect(tilden?.details.surname_inferred).toBeUndefined();
    expect(martha).toMatchObject({
      persons: [{ name: 'martha hughes', role: 'wife' }],
      details: {
        name_as_read: 'martha',
        surname_inferred: true,
        name_conf: -1.08,
        age: '35',
        line: 12,
        withheld_household_members: 2,
      },
    });
    // Ensure withheld children NEVER appear in structuredContent OR rendered content[] text!
    const hughesText = resultText(hughesResult);
    expect(hughesText).toContain('tilden hughes');
    expect(hughesText).toContain('martha hughes');
    expect(hughesText).not.toContain('norma');
    expect(hughesText).not.toContain('samuel');

    // 2. Virgie Dill in Delaware
    const dillResult = await runToolContract(searchRecordsTool, {
      source: 'us_census_1940',
      first_name: 'Virgie',
      last_name: 'Dill',
      place: 'Delaware',
      limit: 10,
      offset: 0,
    });
    expectParity(dillResult);
    const dillPage = searchRecordsTool.output.parse(dillResult.structuredContent);
    expect(dillPage.total).toBe(1);
    expect(dillPage.records[0]).toMatchObject({
      persons: [{ name: 'virgie dill', role: 'wife' }],
      details: {
        name_as_read: '- virgie',
        surname_inferred: true,
        age: '51',
        line: 3,
        household: [
          { line: 2, name: 'herman dill', relation: 'head', age: '65' },
          {
            line: 3,
            name: 'virgie dill',
            surname_inferred: true,
            name_as_read: '- virgie',
            relation: 'wife',
            age: '51',
          },
          {
            line: 4,
            name: 'edwin dill',
            surname_inferred: true,
            name_as_read: '- edwin',
            relation: 'son',
            age: '27',
          },
          {
            line: 5,
            name: 'elva dill',
            surname_inferred: true,
            name_as_read: '- elva',
            relation: 'daughter',
            age: '19',
          },
        ],
      },
    });
    expect(dillPage.records[0]?.details.withheld_household_members).toBeUndefined();

    // 3. Cross-page surname carry-down from out-of-order page 581 -> page 582 line 1 + deduplicated residence_1935!
    const storey = executeCensusSearchQuery(
      buildCensusQuery(
        {
          source: 'us_census_1940',
          first_name: 'Margaret',
          last_name: 'Storey',
          limit: 10,
          offset: 0,
        },
        dbPath,
      ),
    );
    expect(storey.total).toBe(1);
    const margaretRec = recordSchema.parse(JSON.parse(storey.rows[0]!.body));
    expect(margaretRec.details).toMatchObject({
      name_as_read: '- margaret g',
      surname_inferred: true,
      residence_1935: 'same house',
      line: 1,
      page: dePage582,
      household: [
        { line: 40, name: 'william j storey', relation: 'head', age: '44' },
        {
          line: 1,
          name: 'margaret g storey',
          surname_inferred: true,
          name_as_read: '- margaret g',
          relation: 'wife',
          age: '40',
        },
      ],
    });

    // 4. Compound surname, two-word kin restoration, race_repaired (NEVER race!), blank dash occupation omitted, 4 withheld!
    const vanWinkle = executeCensusSearchQuery(
      buildCensusQuery(
        {
          source: 'us_census_1940',
          last_name: 'Van Winkle',
          place: 'Willow Grove, DE',
          limit: 10,
          offset: 0,
        },
        dbPath,
      ),
    );
    expect(vanWinkle.total).toBe(2);
    const vwRecs = vanWinkle.rows.map((r) => recordSchema.parse(JSON.parse(r.body)));
    expect(vwRecs[0]?.details.race).toBe('jp');
    expect(vwRecs[0]?.details.occupation).toBeUndefined();
    expect(vwRecs[0]?.details.industry).toBeUndefined();
    expect(vwRecs[0]?.details.withheld_household_members).toBe(4);
    expect(vwRecs[1]).toMatchObject({
      persons: [{ name: 'mary l van winkle', role: 'wife' }],
      details: { name_as_read: 'mary l', surname_inferred: true, race: 'jp' },
    });
    // Zero privacy leaks: none of the withheld rows exist in FTS or records!
    for (const forbidden of [
      'norma',
      'samuel',
      'babyvance',
      'oldghost',
      'lowconf',
      'infantfrac',
      'shiftedadult',
    ]) {
      const check = executeCensusSearchQuery(
        buildCensusQuery(
          { source: 'us_census_1940', first_name: forbidden, limit: 10, offset: 0 },
          dbPath,
        ),
      );
      expect(check.total, forbidden).toBe(0);
    }

    // 5. Second state (NV): file_index === 1, apostrophe surname, German ß folding, pagination & boundaries!
    const obrien = await readMirrorRows(
      buildCensusQuery(
        { source: 'us_census_1940', last_name: "O'Brien", place: 'Reno, NV', limit: 10, offset: 0 },
        dbPath,
      ),
      new AbortController().signal,
      usCensus1940Hook.workerPath,
    );
    expect(obrien.total).toBe(1);
    expect(obrien.rows[0]?.file_index).toBe(1);
    expect(formatData(recordSchema.parse(JSON.parse(obrien.rows[0]!.body)))[0]?.text).toContain(
      "patrick o'brien",
    );

    const weiss = executeCensusSearchQuery(
      buildCensusQuery(
        { source: 'us_census_1940', last_name: 'Weiß', place: 'NV', limit: 10, offset: 0 },
        dbPath,
      ),
    );
    expect(weiss.total).toBe(1);

    // Pagination cap + offset past end + empty result + out-of-range year + invalid input
    const page1 = await runToolContract(searchRecordsTool, {
      source: 'us_census_1940',
      last_name: 'Dill',
      limit: 2,
      offset: 0,
    });
    expectParity(page1);
    expect(page1.structuredContent).toMatchObject({
      total: 4,
      limit: 2,
      offset: 0,
      has_more: true,
      next_offset: 2,
    });
    const pagePast = await runToolContract(searchRecordsTool, {
      source: 'us_census_1940',
      last_name: 'Dill',
      limit: 2,
      offset: 10,
    });
    expectParity(pagePast);
    expect(pagePast.structuredContent).toMatchObject({ total: 4, has_more: false, records: [] });

    const alaskaEmpty = await runToolContract(searchRecordsTool, {
      source: 'us_census_1940',
      last_name: 'Hughes',
      place: 'Alaska',
      limit: 10,
      offset: 0,
    });
    expectParity(alaskaEmpty);
    expect(alaskaEmpty.structuredContent).toMatchObject({ total: 0, records: [] });

    expectInvalid(
      await runToolContract(searchRecordsTool, {
        source: 'us_census_1940',
        last_name: 'Hughes',
        year_to: 1939,
      }),
      '1940',
      'years_outside_coverage',
    );
    expectInvalid(
      await runToolContract(searchRecordsTool, {
        source: 'us_census_1940',
        last_name: '---',
      }),
      'letter or digit',
      'empty_term',
    );
    expect(() =>
      buildCensusQuery({ source: 'us_census_1940', limit: 10, offset: 0 }, dbPath),
    ).toThrow(/first_name or last_name/);
    expect(
      executeCensusSearchQuery(
        buildCensusQuery(
          { source: 'us_census_1940', last_name: 'Hughes', year_from: 1941, limit: 10, offset: 0 },
          dbPath,
        ),
      ),
    ).toEqual({ total: 0, rows: [] });

    // Declared error / recovery paths: mirror_disabled and mirror_not_ready
    vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'false');
    const disabled = await runToolContract(searchRecordsTool, {
      source: 'us_census_1940',
      last_name: 'Hughes',
    });
    expect(disabled).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.ServiceUnavailable,
          data: { reason: 'mirror_disabled' },
        },
      },
    });
    vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
    const notReady = await runToolContract(searchRecordsTool, {
      source: 'us_census_1940',
      last_name: 'Hughes',
    });
    expect(notReady).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.ServiceUnavailable,
          data: { reason: 'mirror_not_ready' },
        },
      },
    });
  }, 30_000);

  it('admits underage lines and infant fractions under local stdio opt-out (cutoff === undefined)', async () => {
    const de = makeFixtureState('de', deFixtureRows, deMetadataJson);
    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string) => {
        const url = input instanceof URL ? input : new URL(input);
        const name = url.pathname.split('/').at(-1) ?? '';
        if (url.hostname === 'huggingface.co') {
          return new Response(null, {
            status: 302,
            headers: { location: `https://us.aws.cdn.hf.co/xet-bridge-us/test/${name}` },
          });
        }
        return new Response(name === de.pqFile.name ? de.pqBuf : de.auxBuf, { status: 200 });
      }),
    );

    const dir = await makeTempDir();
    const dbPath = join(dir, 'us_census_1940_unprotected.sqlite');
    const store = createCensusStore(dbPath);
    try {
      const sync = createCensusSync([de.pqFile], [de.auxFile], store, undefined);
      await defineMirror({ name: 'us_census_1940', store, sync }).runSync({
        mode: 'init',
        signal: new AbortController().signal,
      });
      expect(await store.count()).toBe(deFixtureRows.length);
      await usCensus1940Hook.verifyStore!(store, 'us_census_1940', deFixtureRows.length, true);
    } finally {
      await store.close();
    }

    const tildenRes = executeCensusSearchQuery(
      buildCensusQuery(
        {
          source: 'us_census_1940',
          first_name: 'Tilden',
          last_name: 'Hughes',
          limit: 10,
          offset: 0,
        },
        dbPath,
      ),
    );
    expect(tildenRes.total).toBe(1);
    const tilden = recordSchema.parse(JSON.parse(tildenRes.rows[0]!.body));
    expect(tilden.details.withheld_household_members).toBeUndefined();
    expect(tilden.details.household).toHaveLength(4);

    // Infant fraction 6/12 admitted with estimated_birth_year 1939–1940 and birth_year_from=1939 match!
    const infantRes = executeCensusSearchQuery(
      buildCensusQuery(
        {
          source: 'us_census_1940',
          first_name: 'infantfrac',
          birth_year_from: 1939,
          birth_year_to: 1940,
          limit: 10,
          offset: 0,
        },
        dbPath,
      ),
    );
    expect(infantRes.total).toBe(1);
    const infant = recordSchema.parse(JSON.parse(infantRes.rows[0]!.body));
    expect(infant.details.age).toBe('6/12');
    expect(infant.details.estimated_birth_year).toBe('1939–1940');
  });

  it('resumes across state files and mid-file household checkpoints and rejects schema/metadata/integrity errors', async () => {
    const de = makeFixtureState('de', deFixtureRows, deMetadataJson);
    const nv = makeFixtureState('nv', nvFixtureRows, nvMetadataJson);
    const fetchedParquets: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string) => {
        const url = input instanceof URL ? input : new URL(input);
        const name = url.pathname.split('/').at(-1) ?? '';
        if (url.hostname === 'huggingface.co') {
          fetchedParquets.push(name);
          return new Response(null, {
            status: 302,
            headers: { location: `https://us.aws.cdn.hf.co/xet-bridge-us/test/${name}` },
          });
        }
        const map = new Map([
          [de.pqFile.name, de.pqBuf],
          [de.auxFile.name, de.auxBuf],
          [nv.pqFile.name, nv.pqBuf],
          [nv.auxFile.name, nv.auxBuf],
        ]);
        const body = map.get(name);
        return body ? new Response(body, { status: 200 }) : new Response(null, { status: 404 });
      }),
    );

    const dir = await makeTempDir();

    // 1. Cross-file checkpoint resume (abort immediately after state 0 commits)
    const resumePath = join(dir, 'resume.sqlite');
    const store = createCensusStore(resumePath);
    try {
      const baseSync = createCensusSync(
        [de.pqFile, nv.pqFile],
        [de.auxFile, nv.auxFile],
        store,
        1927,
      );
      const interrupt = new AbortController();
      await expect(
        defineMirror({
          name: 'us_census_1940',
          store,
          async *sync(ctx) {
            for await (const page of baseSync(ctx)) {
              yield page;
              if (page.checkpoint) interrupt.abort();
            }
          },
        }).runSync({ mode: 'init', signal: interrupt.signal }),
      ).rejects.toHaveProperty('name', 'AbortError');
      expect(await store.count()).toBe(10);
      expect(fetchedParquets).toEqual(['de.parquet']);

      // Resume finishes state 1 without re-fetching de.parquet!
      await defineMirror({ name: 'us_census_1940', store, sync: baseSync }).runSync({
        mode: 'init',
        signal: new AbortController().signal,
      });
      expect(fetchedParquets).toEqual(['de.parquet', 'nv.parquet']);
      expect(await store.count()).toBe(12);
      await usCensus1940Hook.verifyStore!(store, 'us_census_1940', 12, true);
    } finally {
      await store.close();
    }

    // 2. Intra-file household-boundary resume skips households <= cursor.ordinal
    const midStore = createCensusStore(join(dir, 'mid.sqlite'));
    try {
      const sync = createCensusSync([de.pqFile], [de.auxFile], midStore, 1927);
      const pages = [];
      for await (const page of sync({
        mode: 'init',
        cursor: JSON.stringify({ file: 0, ordinal: 6, accepted: 6 }),
        signal: new AbortController().signal,
      })) {
        pages.push(page);
      }
      const resumedRecords = pages.flatMap((p) => p.records);
      // Households 1 (Storey: 1-2) and 2 (Dill: 3-6) skipped; Hughes (7-8) + Van Winkle (9-10) yielded!
      expect(resumedRecords).toHaveLength(4);
      expect(resumedRecords.map((r) => r.last_name)).toEqual([
        'hughes',
        'hughes',
        'van winkle',
        'van winkle',
      ]);
      expect(pages.at(-1)?.checkpoint).toBe(`01/[{"input":${deFixtureRows.length},"accepted":10}]`);
    } finally {
      await midStore.close();
    }

    // 3. Missing required Parquet column fails with SourceIdentityError
    const badSchema = makeFixtureState(
      'de',
      deFixtureRows,
      deMetadataJson,
      CENSUS_PARQUET_COLUMNS.filter((c) => c !== 'race_repaired'),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string) => {
        const url = input instanceof URL ? input : new URL(input);
        const name = url.pathname.split('/').at(-1) ?? '';
        if (url.hostname === 'huggingface.co') {
          return new Response(null, {
            status: 302,
            headers: { location: `https://us.aws.cdn.hf.co/xet-bridge-us/test/${name}` },
          });
        }
        return new Response(name === badSchema.pqFile.name ? badSchema.pqBuf : badSchema.auxBuf, {
          status: 200,
        });
      }),
    );
    const badSchemaStore = createCensusStore(join(dir, 'bad-schema.sqlite'));
    try {
      const badSync = createCensusSync(
        [badSchema.pqFile],
        [badSchema.auxFile],
        badSchemaStore,
        1927,
      );
      await expect(
        defineMirror({ name: 'us_census_1940', store: badSchemaStore, sync: badSync }).runSync({
          mode: 'init',
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(SourceIdentityError);
    } finally {
      await badSchemaStore.close();
    }

    // 4. Incomplete store fails verifyCensusStore with typed InternalError
    const incompleteStore = createCensusStore(join(dir, 'incomplete.sqlite'));
    try {
      let caught: unknown;
      try {
        await usCensus1940Hook.verifyStore!(incompleteStore, 'us_census_1940', 1, false);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(McpError);
      expect((caught as McpError).code).toBe(JsonRpcErrorCode.InternalError);
    } finally {
      await incompleteStore.close();
    }
  });

  it('scopes institutional/group-quarters households over 40 visible lines to the matched scan page', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'genealogy-census-gq-'));
    tempDirs.push(dir);
    const page1 = 'population-schedules/de/kent-county/ed/1-24/m-t0627-00544-00010.jpg';
    const page2 = 'population-schedules/de/kent-county/ed/1-24/m-t0627-00544-00011.jpg';
    const gqRows: FixtureCensusRow[] = Array.from({ length: 50 }, (_, idx) => {
      const onPage2 = idx >= 30;
      const line = onPage2 ? idx - 29 : idx + 1;
      const isTarget = idx === 35;
      return {
        ...deFixtureRows[0]!,
        district: '1-24',
        page: onPage2 ? page2 : page1,
        line,
        household: idx === 0 ? '1' : '',
        relation: idx === 0 ? 'head' : 'inmate',
        name: isTarget ? 'Hospitalpatient Clara' : `Resident${idx} Sam`,
        age: '45',
        age_conf: -0.05,
      };
    });
    const gq = makeFixtureState('de', gqRows, deMetadataJson);
    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string) => {
        const url = input instanceof URL ? input : new URL(input);
        const name = url.pathname.split('/').at(-1) ?? '';
        if (url.hostname === 'huggingface.co') {
          return new Response(null, {
            status: 302,
            headers: { location: `https://us.aws.cdn.hf.co/xet-bridge-us/test/${name}` },
          });
        }
        return new Response(name === gq.pqFile.name ? gq.pqBuf : gq.auxBuf, { status: 200 });
      }),
    );

    const dbPath = join(dir, 'us_census_1940.sqlite');
    const store = createCensusStore(dbPath);
    try {
      const sync = createCensusSync([gq.pqFile], [gq.auxFile], store, 1927);
      await defineMirror({ name: 'us_census_1940', store, sync }).runSync({
        mode: 'init',
        signal: new AbortController().signal,
      });
    } finally {
      await store.close();
    }

    const query = buildCensusQuery(
      { source: 'us_census_1940', last_name: 'Hospitalpatient', offset: 0, limit: 10 },
      dbPath,
    );
    const result = executeCensusSearchQuery(query);
    expect(result.total).toBe(1);
    const record = JSON.parse(result.rows[0]!.body) as {
      details: {
        household: Array<{ line: number; name: string }>;
        household_page_only?: boolean;
        household_visible_total?: number;
        page: string;
      };
    };
    expect(record.details.page).toBe(page2);
    expect(record.details.household_page_only).toBe(true);
    expect(record.details.household_visible_total).toBe(50);
    expect(record.details.household).toHaveLength(20);
    expect(record.details.household.some((m) => m.name === 'Clara Hospitalpatient')).toBe(true);
    expect(
      usCensus1940Hook.extraNotices?.(
        { source: 'us_census_1940', last_name: 'Hospitalpatient', offset: 0, limit: 10 },
        [record as never],
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining('more than 40 visible lines'),
        expect.stringContaining('trans-co/us-census'),
      ]),
    );
  });
});
