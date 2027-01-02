/**
 * @fileoverview Zero-dependency 1940 US Census name restoration, privacy filtering, bitfield codec, and record materialization.
 * @module services/mirror/us-census-1940/census-codec
 */
import type { GenealogyRecord } from '../../genealogy/records.js';

/** Census year of the 1940 population schedules (April 1, 1940). */
export const CENSUS_YEAR = 1940;

/** Maximum plausible integer age accepted under the default historical privacy policy. */
export const CENSUS_MAX_AGE = 110;

/** Minimum natural-log `age_conf` accepted under the default historical privacy policy. */
export const CENSUS_AGE_CONF_MIN = -1.0;

/** Minimum count of `w`/`neg` values in the `age` column that marks a page as column-shifted. */
export const CENSUS_SHIFTED_PAGE_THRESHOLD = 5;

/**
 * Maximum visible members returned inline for one household before scoping oversized institutional
 * or group-quarters rosters (hospitals, prisons, dormitories, hotels) to the matched scan page.
 */
export const CENSUS_FULL_HOUSEHOLD_MAX = 40;

/**
 * Per-state primary-key strides keeping each state's IDs disjoint and deterministic across resumes.
 * Largest state (`ny.parquet`) has ~13.5M rows (< 1e8), ~350k pages (< 1e6), ~3.5M households
 * (< 1e7), and ~15k districts (< 1e5).
 */
export const CENSUS_FILE_ROW_STRIDE = 100_000_000;
export const CENSUS_DISTRICT_STRIDE = 100_000;
export const CENSUS_PAGE_STRIDE = 1_000_000;
export const CENSUS_HOUSEHOLD_STRIDE = 10_000_000;

/** Public NARA S3 base URL hosting 1940 census T627 schedule JPEG scans. */
export const CENSUS_SCAN_HOST = 'https://nara-1940-census.s3.us-east-2.amazonaws.com/';

/** Columns read from `1940/people/<state>.parquet` (explicitly using `race_repaired`, never `race`). */
export const CENSUS_PARQUET_COLUMNS = [
  'page',
  'state',
  'county',
  'district',
  'line',
  'household',
  'name',
  'name_conf',
  'relation',
  'sex',
  'race_repaired',
  'age',
  'age_conf',
  'marital',
  'school',
  'grade',
  'birthplace',
  'city1935',
  'county1935',
  'state1935',
  'atwork',
  'emergency',
  'seeking',
  'hasjob',
  'other',
  'occupation',
  'industry',
] as const;

/** All 48 conterminous states plus the District of Columbia covered by `trans-co/us-census` 1940. */
export const US_STATE_BY_CODE = new Map<string, string>([
  ['AL', 'Alabama'],
  ['AR', 'Arkansas'],
  ['AZ', 'Arizona'],
  ['CA', 'California'],
  ['CO', 'Colorado'],
  ['CT', 'Connecticut'],
  ['DC', 'District of Columbia'],
  ['DE', 'Delaware'],
  ['FL', 'Florida'],
  ['GA', 'Georgia'],
  ['IA', 'Iowa'],
  ['ID', 'Idaho'],
  ['IL', 'Illinois'],
  ['IN', 'Indiana'],
  ['KS', 'Kansas'],
  ['KY', 'Kentucky'],
  ['LA', 'Louisiana'],
  ['MA', 'Massachusetts'],
  ['MD', 'Maryland'],
  ['ME', 'Maine'],
  ['MI', 'Michigan'],
  ['MN', 'Minnesota'],
  ['MO', 'Missouri'],
  ['MS', 'Mississippi'],
  ['MT', 'Montana'],
  ['NC', 'North Carolina'],
  ['ND', 'North Dakota'],
  ['NE', 'Nebraska'],
  ['NH', 'New Hampshire'],
  ['NJ', 'New Jersey'],
  ['NM', 'New Mexico'],
  ['NV', 'Nevada'],
  ['NY', 'New York'],
  ['OH', 'Ohio'],
  ['OK', 'Oklahoma'],
  ['OR', 'Oregon'],
  ['PA', 'Pennsylvania'],
  ['RI', 'Rhode Island'],
  ['SC', 'South Carolina'],
  ['SD', 'South Dakota'],
  ['TN', 'Tennessee'],
  ['TX', 'Texas'],
  ['UT', 'Utah'],
  ['VA', 'Virginia'],
  ['VT', 'Vermont'],
  ['WA', 'Washington'],
  ['WI', 'Wisconsin'],
  ['WV', 'West Virginia'],
  ['WY', 'Wyoming'],
]);

/** Uppercase canonical state names mapped back to their NARA title-cased state name. */
export const US_STATE_BY_NAME = new Map<string, string>([
  ...[...US_STATE_BY_CODE.values()].map((name) => [name.toUpperCase(), name] as const),
  ['WASHINGTON DC', 'District of Columbia'],
  ['WASHINGTON D C', 'District of Columbia'],
  ['DIST OF COLUMBIA', 'District of Columbia'],
  ['NEW YORK STATE', 'New York'],
]);

const SEX_TO_CODE = new Map<string, number>([
  ['m', 1],
  ['f', 2],
]);
const CODE_TO_SEX = ['', 'm', 'f'] as const;

const RACE_TO_CODE = new Map<string, number>([
  ['w', 1],
  ['neg', 2],
  ['in', 3],
  ['jp', 4],
  ['chi', 5],
  ['fil', 6],
  ['n', 7],
  ['c', 8],
  ['mex', 9],
]);
const CODE_TO_RACE = ['', 'w', 'neg', 'in', 'jp', 'chi', 'fil', 'n', 'c', 'mex'] as const;

const MARITAL_TO_CODE = new Map<string, number>([
  ['s', 1],
  ['m', 2],
  ['wd', 3],
  ['d', 4],
  ['7', 5],
  ['w', 6],
]);
const CODE_TO_MARITAL = ['', 's', 'm', 'wd', 'd', '7', 'w'] as const;

const TRIPLE_SURNAME = /^(?:de la|van de|van der|van den|von der)$/iu;
const DOUBLE_SURNAME =
  /^(?:mc|mac|van|von|de|del|della|des|di|da|du|st\.?|la|le|les|ten|ter|fitz|o)$/iu;
const LEADING_DASH = /^[-–—]+\s*(.*)$/u;
const INITIAL_OR_SUFFIX = /^(?:[a-z]\.?|jr\.?|sr\.?|ii|iii|iv)$/iu;
const PLAIN_INT_AGE = /^\d+$/u;
const INFANT_FRACTION_AGE = /^\d{1,2}\/\d{1,2}$/u;
const CHILD_RELATION =
  /^(?:(?:grand ?|step ?|adopted |foster )?(?:son|sone|daughter|daugh|dau|daug|da|daugther|daughte|child))$/u;

const KIN_RELATIONS = new Set([
  'wife',
  'son',
  'sone',
  'daughter',
  'dau',
  'da',
  'daugh',
  'daug',
  'daugther',
  'daughte',
  'child',
  'grandson',
  'grand son',
  'granddaughter',
  'grand daughter',
  'grandchild',
  'grand child',
  'brother',
  'sister',
  'mother',
  'father',
  'step son',
  'stepson',
  'step daughter',
  'stepdaughter',
  'step child',
  'stepchild',
  'son in law',
  'daughter in law',
  'mother in law',
  'father in law',
  'brother in law',
  'sister in law',
  'nephew',
  'niece',
  'uncle',
  'aunt',
  'cousin',
  'adopted son',
  'adopted daughter',
  'foster son',
  'foster daughter',
]);

/** Raw fields extracted from one `1940/people/<state>.parquet` row. */
export interface RawCensusRow {
  age: string | null;
  ageConf: number | null;
  atwork: string | null;
  birthplace: string | null;
  city1935: string | null;
  county: string;
  county1935: string | null;
  district: string;
  emergency: string | null;
  grade: string | null;
  hasjob: string | null;
  household: string | null;
  industry: string | null;
  line: number;
  marital: string | null;
  name: string | null;
  nameConf: number | null;
  occupation: string | null;
  other: string | null;
  page: string;
  raceRepaired: string | null;
  relation: string | null;
  school: string | null;
  seeking: string | null;
  sex: string | null;
  state: string;
  state1935: string | null;
}

/** Compact row shape read from SQLite by `census-worker.ts`. */
export interface CompactCensusRow {
  age: number | string | null;
  bp_id: number;
  county: string;
  description: string;
  district_id: number;
  ed: string;
  first_name: string;
  first_rowid: number;
  flags: number;
  household_id: number;
  id: number;
  industry: string | null;
  last_name: string;
  last_rowid: number;
  line: number;
  name_as_read: string | null;
  name_conf_x100: number | null;
  occupation: string | null;
  page_id: number;
  path: string;
  rel_id: number;
  res_1935: string | null;
  state: string;
  withheld_count: number;
}

/** Minimal household member row read from SQLite for `details.household`. */
export interface CompactHouseholdMember {
  age: number | string | null;
  first_name: string;
  flags: number;
  last_name: string;
  line: number;
  name_as_read: string | null;
  rel_id: number;
}

/** Result of surname carry-down restoration on one census line. */
export interface RestoredCensusName {
  firstName: string;
  inferred: boolean;
  lastName: string;
  /** Stored only when different from `${lastName} ${firstName}` (always stored when inferred). */
  nameAsRead: string | null;
  nextSurname: string;
}

/** Encode `(fileIndex, ordinal)` into a compact positive SQLite `rowid` primary key. */
export function encodeCensusRowId(fileIndex: number, ordinal: number): number {
  return fileIndex * CENSUS_FILE_ROW_STRIDE + ordinal;
}

/** Recover the 0-based state file index from a compact census `rowid`. */
export function decodeCensusFileIndex(rowId: number): number {
  return Math.floor(rowId / CENSUS_FILE_ROW_STRIDE);
}

/** Trim a cell value and drop empty or dash-only placeholders (`-`, `–`, `—`). */
export function cleanCell(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === '-' || trimmed === '–' || trimmed === '—') return null;
  return trimmed;
}

/** Pack `surname_inferred`, `sex`, `race_repaired`, and `marital` into one 10-bit integer. */
export function packCensusFlags(
  inferred: boolean,
  sex: string | null | undefined,
  raceRepaired: string | null | undefined,
  marital: string | null | undefined,
): number {
  const sexCode = SEX_TO_CODE.get((sex ?? '').trim().toLowerCase()) ?? 0;
  const raceCode = RACE_TO_CODE.get((raceRepaired ?? '').trim().toLowerCase()) ?? 0;
  const maritalCode = MARITAL_TO_CODE.get((marital ?? '').trim().toLowerCase()) ?? 0;
  return (inferred ? 1 : 0) | (sexCode << 1) | (raceCode << 3) | (maritalCode << 7);
}

/** Unpack the 10-bit `flags` integer back into exact source codes. */
export function unpackCensusFlags(flags: number): {
  inferred: boolean;
  marital: string | undefined;
  race: string | undefined;
  sex: string | undefined;
} {
  const sex = CODE_TO_SEX[(flags >> 1) & 0x3] || undefined;
  const race = CODE_TO_RACE[(flags >> 3) & 0xf] || undefined;
  const marital = CODE_TO_MARITAL[(flags >> 7) & 0x7] || undefined;
  return { inferred: (flags & 1) === 1, sex, race, marital };
}

/** Format a fallback county slug (`kent-county` -> `Kent County`) if a district is absent from NARA JSON. */
export function formatCountySlug(slug: string): string {
  return slug
    .trim()
    .split('-')
    .filter(Boolean)
    .map((word) => (word[0]?.toUpperCase() ?? '') + word.slice(1))
    .join(' ');
}

/** Format 1935 residence parts (`city1935`, `county1935`, `state1935`), dropping dashes and duplicates. */
export function formatResidence1935(
  city: string | null | undefined,
  county: string | null | undefined,
  state: string | null | undefined,
): string | null {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const raw of [city, county, state]) {
    const cleaned = cleanCell(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(cleaned);
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

/** Collapse runs of whitespace into single spaces. */
function collapseSpaces(value: string): string {
  return value.trim().replace(/\s+/gu, ' ');
}

/**
 * Restore omitted surnames on one 1940 census line using district-scoped `currentSurname`.
 * Must run on `(page, line)`-sorted rows BEFORE privacy filtering so withheld heads still pass
 * their surname to visible household members. Returns `undefined` for blank or dash-only lines.
 */
export function restoreCensusName(
  rawName: string | null | undefined,
  relationRaw: string | null | undefined,
  currentSurname: string,
): RestoredCensusName | undefined {
  if (typeof rawName !== 'string') return undefined;
  const trimmed = rawName.trim();
  if (!trimmed) return undefined;

  const rel = (relationRaw ?? '').trim().toLowerCase().replaceAll('-', ' ');
  const normalized = collapseSpaces(trimmed);
  let lastName = '';
  let firstName = '';
  let inferred = false;
  let nextSurname = currentSurname;

  const dashMatch = LEADING_DASH.exec(normalized);
  if (dashMatch) {
    const rest = (dashMatch[1] ?? '').trim();
    if (!rest) return undefined;
    if (currentSurname) {
      lastName = currentSurname;
      firstName = rest;
      inferred = true;
    } else {
      firstName = rest;
    }
  } else {
    const parts = normalized.split(' ');
    const [firstPart = '', secondPart = ''] = parts;
    if (parts.length === 1) {
      if (rel === 'head') {
        lastName = firstPart;
        nextSurname = firstPart;
      } else if (currentSurname) {
        lastName = currentSurname;
        firstName = firstPart;
        inferred = true;
      } else {
        firstName = firstPart;
      }
    } else if (
      parts.length === 2 &&
      rel !== 'head' &&
      currentSurname &&
      KIN_RELATIONS.has(rel) &&
      INITIAL_OR_SUFFIX.test(secondPart)
    ) {
      lastName = currentSurname;
      firstName = normalized;
      inferred = true;
    } else {
      let split = 1;
      if (parts.length > 3 && TRIPLE_SURNAME.test(`${firstPart} ${secondPart}`)) {
        split = 3;
      } else if (parts.length > 2 && DOUBLE_SURNAME.test(firstPart)) {
        split = 2;
      }
      lastName = parts.slice(0, split).join(' ');
      firstName = parts.slice(split).join(' ');
      nextSurname = lastName;
    }
  }

  const reconstructed = [lastName, firstName].filter(Boolean).join(' ');
  const nameAsRead = inferred || trimmed !== reconstructed ? trimmed : null;
  return { firstName, lastName, inferred, nameAsRead, nextSurname };
}

/** Whether a line's `age` value indicates a column-shifted page (`w` or `neg` in the age column). */
export function isShiftedAgeMarker(ageRaw: string | null | undefined): boolean {
  if (typeof ageRaw !== 'string') return false;
  const lowered = ageRaw.trim().toLowerCase();
  return lowered === 'w' || lowered === 'neg';
}

/** Parse a census age cell into a plain integer, an infant fraction (`6/12`), or `null`. */
export function parseCensusAge(
  ageRaw: string | null | undefined,
): { kind: 'int'; value: number } | { kind: 'fraction'; raw: string } | { kind: 'none' } {
  if (typeof ageRaw !== 'string') return { kind: 'none' };
  const trimmed = ageRaw.trim();
  if (!trimmed) return { kind: 'none' };
  if (PLAIN_INT_AGE.test(trimmed)) {
    const value = Number(trimmed);
    return Number.isSafeInteger(value) ? { kind: 'int', value } : { kind: 'none' };
  }
  if (INFANT_FRACTION_AGE.test(trimmed)) {
    return { kind: 'fraction', raw: trimmed };
  }
  return { kind: 'none' };
}

/**
 * Guard against OCR-misread infant fractions (e.g. `4/12` read as `44` with high confidence):
 * a child/grandchild with no school attendance, blank/`0`/`-` grade, blank/`-` labor-force columns,
 * and blank/`-` 1935 residence is withheld under the historical privacy policy.
 */
export function isProbablyBaby(row: {
  atwork: string | null | undefined;
  city1935: string | null | undefined;
  county1935: string | null | undefined;
  emergency: string | null | undefined;
  grade: string | null | undefined;
  hasjob: string | null | undefined;
  other: string | null | undefined;
  relation: string | null | undefined;
  school: string | null | undefined;
  seeking: string | null | undefined;
  state1935: string | null | undefined;
}): boolean {
  const rel = (row.relation ?? '').trim().toLowerCase().replaceAll('-', ' ');
  if (!CHILD_RELATION.test(rel)) return false;
  if ((row.school ?? '').trim().toLowerCase() === 'yes') return false;
  const grade = (row.grade ?? '').trim();
  if (grade !== '' && grade !== '0' && grade !== '-') return false;
  for (const field of [
    row.atwork,
    row.emergency,
    row.seeking,
    row.hasjob,
    row.other,
    row.city1935,
    row.county1935,
    row.state1935,
  ]) {
    if (cleanCell(field) !== null) return false;
  }
  return true;
}

/**
 * Apply the 4-part historical privacy gate when `cutoff !== undefined` (`cutoff = historicalCutoffYear('birth') + 1`):
 * 1. Page is not column-shifted (`< 5` rows on page with `age` in `{'w', 'neg'}`).
 * 2. Plain integer `age` with `1940 - age < cutoff` and `age <= 110`.
 * 3. Finite `age_conf >= -1.0`.
 * 4. Not `age_probably_baby`.
 */
export function shouldWithholdCensusRow(
  row: RawCensusRow,
  pageShifted: boolean,
  cutoff: number | undefined,
): boolean {
  if (cutoff === undefined) return false;
  if (pageShifted) return true;
  const parsed = parseCensusAge(row.age);
  if (parsed.kind !== 'int') return true;
  if (parsed.value > CENSUS_MAX_AGE || CENSUS_YEAR - parsed.value >= cutoff) return true;
  if (
    typeof row.ageConf !== 'number' ||
    !Number.isFinite(row.ageConf) ||
    row.ageConf < CENSUS_AGE_CONF_MIN
  ) {
    return true;
  }
  return isProbablyBaby(row);
}

/** Determine whether a row begins a new household within a `(page, line)`-sorted district. */
export function startsNewHousehold(
  relationRaw: string | null | undefined,
  householdRaw: string | null | undefined,
  prevHouseholdNum: string,
): { isNew: boolean; nextHouseholdNum: string } {
  const rel = (relationRaw ?? '').trim().toLowerCase();
  const hhStr = (householdRaw ?? '').trim();
  const hasNumericHh = hhStr !== '' && hhStr !== '-' && /^\d/u.test(hhStr);
  const isNew = rel === 'head' || (hasNumericHh && hhStr !== prevHouseholdNum);
  const nextHouseholdNum = isNew && hasNumericHh ? hhStr : prevHouseholdNum;
  return { isNew, nextHouseholdNum };
}

function displayPersonName(firstName: string, lastName: string): string {
  return [firstName, lastName].filter(Boolean).join(' ');
}

function formatAgeText(age: number | string | null): string | undefined {
  if (typeof age === 'number' && Number.isInteger(age)) return String(age);
  if (typeof age === 'string' && age.length > 0) return age;
  return undefined;
}

function formatEstimatedBirthYear(age: number | string | null): string | undefined {
  if (typeof age === 'number' && Number.isInteger(age) && age >= 0 && age <= 120) {
    return `${CENSUS_YEAR - age - 1}–${CENSUS_YEAR - age}`;
  }
  if (typeof age === 'string' && INFANT_FRACTION_AGE.test(age)) {
    return `${CENSUS_YEAR - 1}–${CENSUS_YEAR}`;
  }
  return undefined;
}

/** Materialize one compact SQLite census row plus its visible household into a public `GenealogyRecord`. */
export function materializeCensusRecord(
  row: CompactCensusRow,
  household: readonly CompactHouseholdMember[],
  dictLookup: (id: number) => string | undefined,
  householdVisibleTotal?: number,
): GenealogyRecord {
  const flags = unpackCensusFlags(row.flags);
  const fullName = displayPersonName(row.first_name, row.last_name);
  const relation = row.rel_id > 0 ? dictLookup(row.rel_id) : undefined;
  const birthplace = row.bp_id > 0 ? dictLookup(row.bp_id) : undefined;
  const scanUrl = `${CENSUS_SCAN_HOST}${row.path}`;
  const ageText = formatAgeText(row.age);
  const estimatedBirthYear = formatEstimatedBirthYear(row.age);
  const nameAsRead = row.name_as_read ?? [row.last_name, row.first_name].filter(Boolean).join(' ');

  const details: GenealogyRecord['details'] = {
    scan_url: scanUrl,
    name_as_read: nameAsRead,
  };
  if (flags.inferred) details.surname_inferred = true;
  if (typeof row.name_conf_x100 === 'number') {
    details.name_conf = row.name_conf_x100 / 100;
  }
  if (ageText !== undefined) details.age = ageText;
  if (estimatedBirthYear !== undefined) details.estimated_birth_year = estimatedBirthYear;
  if (birthplace) details.birthplace = birthplace;
  if (row.res_1935) details.residence_1935 = row.res_1935;
  if (row.occupation) details.occupation = row.occupation;
  if (row.industry) details.industry = row.industry;
  if (flags.sex) details.sex = flags.sex;
  if (flags.race) details.race = flags.race;
  if (flags.marital) details.marital_status = flags.marital;
  details.district = row.ed;
  if (row.description) details.district_description = row.description;
  details.page = row.path;
  details.line = row.line;

  details.household = household.map((member) => {
    const memberFlags = unpackCensusFlags(member.flags);
    const memberRel = member.rel_id > 0 ? dictLookup(member.rel_id) : undefined;
    const memberAge = formatAgeText(member.age);
    const entry: Record<string, string | number | boolean> = {
      line: member.line,
      name: displayPersonName(member.first_name, member.last_name),
    };
    if (memberFlags.inferred) {
      entry.surname_inferred = true;
      if (member.name_as_read) entry.name_as_read = member.name_as_read;
    }
    if (memberRel) entry.relation = memberRel;
    if (memberAge !== undefined) entry.age = memberAge;
    return entry;
  });

  if (householdVisibleTotal !== undefined) {
    details.household_visible_total = householdVisibleTotal;
    details.household_page_only = true;
  }

  if (row.withheld_count > 0) {
    details.withheld_household_members = row.withheld_count;
  }

  return {
    record_type: 'census',
    persons: [{ name: fullName, role: relation ?? 'enumerated' }],
    event_date: { raw: String(CENSUS_YEAR), year: CENSUS_YEAR },
    event_place: `${row.county}, ${row.state}`,
    url: scanUrl,
    details,
  };
}
