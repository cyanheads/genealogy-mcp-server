/**
 * @fileoverview Pure field-by-field comparison, chronological validation, and deterministic ordering
 * shared by genealogy_match_records and genealogy_match_profiles.
 * @module services/genealogy/match-compare
 */
import { z } from '@cyanheads/mcp-ts-core';
import { usStateCodes } from '../socrata/us-state-codes.js';
import { type ComparableName, compareNames } from './match-name.js';
import { foldWords } from './name-folding.js';
import { birthYearRange } from './record-page.js';
import type { GenealogyDate, SourceDescriptor } from './records.js';
import { countryCode, recordSource, resolveRecordPlace } from './search-records.js';
import { readPartialDate } from './source-date.js';

export const comparisonStatusSchema = z.enum(['agrees', 'conflicts', 'not_recorded']);
export type ComparisonStatus = z.infer<typeof comparisonStatusSchema>;

export const comparisonFieldSchema = z.enum([
  'name',
  'birth_date',
  'birth_place',
  'death_date',
  'death_place',
  'event_place',
  'father',
  'mother',
  'spouse',
  'child',
  'lifespan',
]);
export type ComparisonField = z.infer<typeof comparisonFieldSchema>;

export const fieldComparisonSchema = z
  .object({
    field: comparisonFieldSchema.describe('Fact being compared.'),
    status: comparisonStatusSchema.describe(
      'Whether both sources agree, conflict, or one side omits the fact.',
    ),
    subject: z.string().optional().describe('Value recorded for the subject, when present.'),
    record: z
      .string()
      .optional()
      .describe('Value recorded on the compared record or profile, when present.'),
    note: z
      .string()
      .optional()
      .describe('Factual explanation for a partial match, fallback source, or conflict.'),
  })
  .describe('One field-by-field comparison result.');
export type FieldComparison = z.infer<typeof fieldComparisonSchema>;

export const addedFactSchema = z
  .object({
    field: z.string().describe('Fact present in the record but absent from the subject.'),
    value: z.string().describe('Value supplied by the record.'),
  })
  .describe('Fact recorded by a documentary source that the subject does not carry.');
export type AddedFact = z.infer<typeof addedFactSchema>;

export const recordMatchesOrdering =
  'Ordered by fewest conflicting fields, then most agreeing fields, then exact birth or death date agreement, then earliest event date, source and record identifier.';
export const profileCandidatesOrdering =
  'Ordered by fewest conflicting fields, then family-link corroborated candidates first, then most agreeing fields, then numeric WikiTree ID.';

export type CanonicalEventKind =
  | 'birth'
  | 'baptism'
  | 'marriage'
  | 'death'
  | 'burial'
  | 'probate'
  | 'registration'
  | 'military'
  | 'migration'
  | 'other';

export type CanonicalRole =
  | 'child'
  | 'father'
  | 'mother'
  | 'groom'
  | 'bride'
  | 'father_of_groom'
  | 'mother_of_groom'
  | 'father_of_bride'
  | 'mother_of_bride'
  | 'deceased'
  | 'spouse'
  | 'registered'
  | 'witness'
  | 'baptism_witnesses'
  | 'other';

export interface AgeDerivation {
  ageYears: number;
  eventDate: ComparableDate;
}

export interface ComparableDate {
  ageDerivation?: AgeDerivation | undefined;
  approximate?: boolean | undefined;
  day?: number | undefined;
  decade?: number | undefined;
  month?: number | undefined;
  qualifier?: 'before' | 'after' | 'guess' | 'certain' | undefined;
  raw: string;
  year?: number | undefined;
}

export interface SubjectFacts {
  birthDate?: ComparableDate | undefined;
  birthPlace?: string | undefined;
  children?: ComparableName[] | undefined;
  deathDate?: ComparableDate | undefined;
  deathPlace?: string | undefined;
  father?: ComparableName | undefined;
  mother?: ComparableName | undefined;
  name?: ComparableName | undefined;
  spouses?: ComparableName[] | undefined;
}

export interface RecordPersonFacts {
  age?: string | undefined;
  birthDate?: ComparableDate | undefined;
  birthPlace?: string | undefined;
  birthPlaceNote?: string | undefined;
  child?: ComparableName | undefined;
  childBirthDate?: ComparableDate | undefined;
  deathDate?: ComparableDate | undefined;
  deathPlace?: string | undefined;
  eventDate?: ComparableDate | undefined;
  eventKind: CanonicalEventKind;
  eventPlace?: string | undefined;
  eventPlaceNote?: string | undefined;
  father?: ComparableName | undefined;
  mother?: ComparableName | undefined;
  name?: ComparableName | undefined;
  occupation?: string | undefined;
  residence?: string | undefined;
  role: CanonicalRole;
  roleRaw?: string | undefined;
  source?: SourceDescriptor | undefined;
  spouse?: ComparableName | undefined;
}

const placeAliases = new Map<string, string>([
  ['S GRAVENHAGE', 'DEN HAAG'],
  ['SGRAVENHAGE', 'DEN HAAG'],
  ['THE HAGUE', 'DEN HAAG'],
  ['DEN HAAG', 'DEN HAAG'],
  ['S HERTOGENBOSCH', 'DEN BOSCH'],
  ['SHERTOGENBOSCH', 'DEN BOSCH'],
  ['DEN BOSCH', 'DEN BOSCH'],
]);

const witnessOnlyRoles = new Set([
  'getuige',
  'ambtenaar',
  'notaris',
  'predikant',
  'bode',
  'aangever',
  'baptism witnesses',
  'witness',
  'official',
  'notary',
  'declarant',
  'informant',
  'minister',
  'clergyman',
  'clerk',
]);

const registeredRoles = new Set([
  'geregistreerde',
  'bevolkingsregister geregistreerde',
  'persoon in bevolkingsregister',
  'militieregister geregistreerde',
  'militie, landstorm of landweer geregistreerde',
  'registered',
  'registered person',
  'person',
  'named person',
  'recorded person',
  'named in case',
  'subject',
  'principal',
  'emigrant',
  'immigrant',
  'passenger',
  'naturalized person',
  'person naturalized',
  'soldier',
  'seafarer',
  'convict',
  'prisoner',
  'recipient',
  'casualty',
  'defendant',
  'patient',
  'teacher',
  'ward',
  'inmate',
  'signatory',
  'enslaved person',
  'liberated african',
  'head of household',
  'taxpayer',
  'resident',
  'trekker',
  'runaway',
  'holder',
  'party',
  'man',
  'woman',
]);

function roleKey(value: string) {
  const key = value.trim().toLowerCase();
  return key.startsWith('other:') ? key.slice(6).trimStart() : key;
}

/** Whether a role string refers to a witness or official rather than a family principal. */
export function isWitnessOrOfficialRole(role: string): boolean {
  return witnessOnlyRoles.has(roleKey(role));
}

/** Preserve the original role spelling. An official can also have a family role in the same record. */
export function archiveRole(roles: readonly string[]) {
  let fallback: string | undefined;
  for (const role of roles) {
    const kind = classifyRole(role);
    if (kind === 'witness' || kind === 'baptism_witnesses') continue;
    if (kind !== 'other' && kind !== 'registered') return role;
    fallback ??= role;
  }
  return fallback ?? roles[0];
}

/** Whether a role string is Swedish unstructured `witnessOfBaptism` prose. */
export function isBaptismWitnessProseRole(role: string): boolean {
  return role.trim().toLowerCase() === 'baptism witnesses';
}

/** Map Dutch, English, or Swedish event type strings to a canonical event kind. */
export function classifyEventKind(value: string | undefined): CanonicalEventKind {
  if (!value) return 'other';
  const norm = foldWords(value.replace(/^other:/u, ''));
  if (!norm) return 'other';
  if (
    norm.includes('GEBOORTE') ||
    norm === 'BIRTH' ||
    norm === 'BIRTHRECORD' ||
    norm === 'BS GEBOORTE'
  )
    return 'birth';
  if (norm.includes('DOOP') || norm.includes('BAPTISM')) return 'baptism';
  if (
    norm.includes('HUWELIJK') ||
    norm.includes('TROUWEN') ||
    norm.includes('ONDERTROUW') ||
    norm.includes('MARRIAGE') ||
    norm.includes('DIVORCE') ||
    norm.includes('ECHTSCHEIDING') ||
    norm === 'MARRIAGERECORD'
  )
    return 'marriage';
  if (
    norm.includes('OVERLIJDEN') ||
    norm === 'DEATH' ||
    norm === 'MILITARY DEATH' ||
    norm.includes('INQUEST')
  )
    return 'death';
  if (norm.includes('BEGRAV') || norm === 'BEGRAAFINSCHRIJVING' || norm.includes('BURIAL'))
    return 'burial';
  if (norm.includes('PROBATE') || norm.includes('WILL') || norm.includes('SUCCESSIE'))
    return 'probate';
  if (
    norm.includes('REGISTRATIE') ||
    norm.includes('BEVOLKINGSREGISTER') ||
    norm.includes('GEZINSKAART') ||
    norm.includes('INSCHRIJVING')
  )
    return 'registration';
  if (norm.includes('MILITI') || norm.includes('SOLDIER') || norm.includes('MILITARY'))
    return 'military';
  if (
    norm.includes('EMIGRATI') ||
    norm.includes('IMMIGRATI') ||
    norm.includes('ARRIVAL') ||
    norm.includes('DEPARTURE') ||
    norm.includes('VERTREK') ||
    norm.includes('NATURALIZATION')
  )
    return 'migration';
  return 'other';
}

/** Map Dutch or English person-event role strings to a canonical role. */
export function classifyRole(value: string | undefined): CanonicalRole {
  if (!value) return 'other';
  const lower = roleKey(value).replace(/[\u2018\u2019\u2032]/gu, "'");
  if (lower === 'baptism witnesses') return 'baptism_witnesses';
  if (
    lower === 'vader van de bruidegom' ||
    lower === 'father of groom' ||
    lower === "groom's father"
  )
    return 'father_of_groom';
  if (
    lower === 'moeder van de bruidegom' ||
    lower === 'mother of groom' ||
    lower === "groom's mother"
  )
    return 'mother_of_groom';
  if (lower === 'vader van de bruid' || lower === 'father of bride' || lower === "bride's father")
    return 'father_of_bride';
  if (lower === 'moeder van de bruid' || lower === 'mother of bride' || lower === "bride's mother")
    return 'mother_of_bride';
  if (lower === 'kind' || lower === 'dopeling' || lower === 'child' || lower === 'baptized')
    return 'child';
  if (
    lower === 'vader' ||
    lower === 'vader kind' ||
    lower === 'vader overledene' ||
    lower === 'father' ||
    lower === 'late father'
  )
    return 'father';
  if (
    lower === 'moeder' ||
    lower === 'moeder kind' ||
    lower === 'moeder overledene' ||
    lower === 'mother' ||
    lower === 'late mother'
  )
    return 'mother';
  if (lower === 'bruidegom' || lower === 'groom') return 'groom';
  if (lower === 'bruid' || lower === 'bride') return 'bride';
  if (
    lower === 'overledene' ||
    lower === 'begravene' ||
    lower === 'deceased' ||
    lower === 'decedent' ||
    lower === 'buried' ||
    lower === 'testator'
  )
    return 'deceased';
  if (
    lower === 'echtgenoot' ||
    lower === 'echtgenote' ||
    lower === 'echtgenoot van' ||
    lower === 'echtgenote van' ||
    lower === 'echtgeno(o)t(e)' ||
    lower === 'vrouw van' ||
    lower === 'partner' ||
    lower === 'relatie' ||
    lower === 'spouse' ||
    lower === 'wife' ||
    lower === 'husband' ||
    lower === 'late wife' ||
    lower === 'late husband' ||
    lower === 'eerdere vrouw' ||
    lower === 'eerdere man' ||
    lower === 'weduwe' ||
    lower === 'weduwnaar'
  )
    return 'spouse';
  if (registeredRoles.has(lower)) return 'registered';
  if (witnessOnlyRoles.has(lower)) return 'witness';
  return 'other';
}

/** Extract a displayable place name from an Open Archives string or `{ Place }` object. */
export function extractArchivePlace(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  for (const key of ['Place', 'place', 'Municipality', 'Province', 'Region', 'Country']) {
    const entry = obj[key];
    if (typeof entry === 'string' && entry.trim()) return entry.trim();
  }
  return undefined;
}

/** Parse a WikiTree string, ISO date, decade, or GenealogyDate into a ComparableDate. */
export function parseComparableDate(
  value: string | GenealogyDate | undefined,
  qualifier?: ComparableDate['qualifier'],
): ComparableDate | undefined {
  if (!value) return undefined;
  if (typeof value !== 'string') {
    if (!value.year && !value.raw) return undefined;
    const raw = formatDateParts(value.year, value.month, value.day) ?? value.raw;
    const approx =
      qualifier === 'guess' || value.status === 'approximate' || value.status === 'uncertain';
    return {
      raw,
      year: value.year,
      month: value.month,
      day: value.day,
      approximate: approx || undefined,
      qualifier,
    };
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed === '0000-00-00' || trimmed.startsWith('0000')) return undefined;
  const decadeMatch = /^([1-9]\d{2}0)s$/u.exec(trimmed);
  if (decadeMatch?.[1]) {
    return { raw: trimmed, decade: Number(decadeMatch[1]), approximate: true, qualifier };
  }
  const cleaned = trimmed.replace(/(?:-00){1,2}$/u, '');
  const parsed = readPartialDate(cleaned);
  if (!parsed.year) return undefined;
  return {
    raw: formatDateParts(parsed.year, parsed.month, parsed.day) ?? trimmed,
    year: parsed.year,
    month: parsed.month,
    day: parsed.day,
    approximate: qualifier === 'guess' || undefined,
    qualifier,
  };
}

/** Format known year/month/day components as canonical ISO string. */
export function formatDateParts(
  year?: number | undefined,
  month?: number | undefined,
  day?: number | undefined,
): string | undefined {
  if (!year) return undefined;
  const y = String(year).padStart(4, '0');
  if (!month) return y;
  const m = String(month).padStart(2, '0');
  if (!day) return `${y}-${m}`;
  return `${y}-${m}-${String(day).padStart(2, '0')}`;
}

/** Exact YYYY-MM-DD date string, or undefined when month or day is unknown. */
export function exactIsoDate(date: ComparableDate | undefined): string | undefined {
  if (!date?.year || !date.month || !date.day) return undefined;
  return formatDateParts(date.year, date.month, date.day);
}

/** Sort key ordering earliest dates first and undated records last. */
export function dateSortKey(date: ComparableDate | undefined): string {
  if (!date) return '9999-99-99';
  const year = date.year ?? date.decade;
  if (!year) return '9999-99-99';
  const y = String(year).padStart(4, '0');
  const m = date.month ? String(date.month).padStart(2, '0') : '99';
  const d = date.day ? String(date.day).padStart(2, '0') : '99';
  return `${y}-${m}-${d}`;
}

/**
 * Parse a recorded age in years from Dutch, English, or Swedish notation (e.g. `29 jaar`, `35`,
 * `3 maanden` -> `0`). Returns undefined for ISO dates or unreadable values.
 */
export function parseAgeYears(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /^\d{4}(?:-\d{2})?/u.test(trimmed)) return undefined;
  const compound =
    /^(\d{1,3})\s+(?:(?:de\s+)?ani|(?:years?|år)(?:\s+\d{1,3}\s+(?:months?|weeks?|days?|[mvd]))+)$/iu.exec(
      trimmed,
    );
  if (compound) return Number(compound[1]) <= 120 ? Number(compound[1]) : undefined;
  const yearsMatch =
    /^(?:(?:ca\.?|circa|abt\.?|about|ongeveer|omstreeks)\s*)?(\d{1,3})\s*(?:jaar|jaren|jr\.?|years?|yrs?\.?|år)?(?:\s*[,;]|\s+en\s+|\s*$)/iu.exec(
      trimmed,
    );
  if (yearsMatch?.[1]) {
    const years = Number(yearsMatch[1]);
    // Avoid reading bare `3 maanden` or `5 days` as years.
    if (/^\d{1,3}\s*(?:maand|month|week|weken|dag|day|uur|hour)/iu.test(trimmed)) return 0;
    return years >= 0 && years <= 130 ? years : undefined;
  }
  if (
    /^(?:(?:ca\.?|circa|abt\.?|about|ongeveer|omstreeks)\s*)?\d{1,2}\s*(?:maand|maanden|month|months|week|weken|weeks|dag|dagen|day|days)/iu.test(
      trimmed,
    )
  )
    return 0;
  return undefined;
}

/** Build an age-derived approximate birth date anchored to the event date. */
export function deriveBirthDateFromAge(
  ageYears: number,
  eventDate: ComparableDate | undefined,
): ComparableDate | undefined {
  if (!eventDate?.year) return undefined;
  const estYear = eventDate.year - ageYears;
  if (estYear < 1) return undefined;
  return {
    raw: `~${estYear} (age ${ageYears} on ${eventDate.raw})`,
    year: estYear,
    approximate: true,
    ageDerivation: { ageYears, eventDate },
  };
}

function exactAgeOnDate(birth: ComparableDate, event: ComparableDate): number | undefined {
  if (!birth.year || !event.year) return undefined;
  let age = event.year - birth.year;
  if (birth.month && event.month) {
    if (event.month < birth.month) age -= 1;
    else if (event.month === birth.month && birth.day && event.day && event.day < birth.day)
      age -= 1;
  }
  return age;
}

/** Compare completed ages against the years a date permits, including one-sided bounds. */
function yearBounds(date: ComparableDate): readonly [number, number] | undefined {
  if (date.decade !== undefined) return [date.decade, date.decade + 9];
  if (date.ageDerivation) {
    const { eventDate, ageYears } = date.ageDerivation;
    const years = yearBounds(eventDate);
    if (!years) return;
    return [years[0] - ageYears - 1, years[1] - ageYears];
  }
  if (date.year === undefined) return;
  const slack = date.approximate ? 2 : 0;
  return [
    date.qualifier === 'before' ? -Infinity : date.year - slack,
    date.qualifier === 'after' ? Infinity : date.year + slack,
  ];
}

/** Compare two dates with partial precision, decades, qualifiers, and age-derived birth years. */
export function compareDates(
  field: 'birth_date' | 'death_date',
  subject: ComparableDate | undefined,
  record: ComparableDate | undefined,
): FieldComparison | undefined {
  if (!subject && !record) return undefined;
  if (!subject) return { field, status: 'not_recorded', record: record?.raw };
  if (!record) return { field, status: 'not_recorded', subject: subject.raw };

  // Handle age-derived birth date on either side first.
  const ageSide = record.ageDerivation
    ? { derived: record.ageDerivation, other: subject }
    : subject.ageDerivation
      ? { derived: subject.ageDerivation, other: record }
      : undefined;
  if (ageSide) {
    const { derived, other } = ageSide;
    const event = derived.eventDate;
    if (
      other.year &&
      event.year &&
      other.month &&
      event.month &&
      !other.approximate &&
      !event.approximate &&
      (!other.qualifier || other.qualifier === 'certain') &&
      (!event.qualifier || event.qualifier === 'certain') &&
      (other.month !== event.month || (other.day && event.day))
    ) {
      const actualAge = exactAgeOnDate(other, derived.eventDate);
      if (actualAge === derived.ageYears) {
        return {
          field,
          status: 'agrees',
          subject: subject.raw,
          record: record.raw,
          note: `Exact age ${derived.ageYears} on ${derived.eventDate.raw}.`,
        };
      }
      if (
        actualAge !== undefined &&
        actualAge >= 0 &&
        Math.abs(actualAge - derived.ageYears) === 1
      ) {
        return {
          field,
          status: 'agrees',
          subject: subject.raw,
          record: record.raw,
          note: `Recorded age ${derived.ageYears} differs by one year from the calculated age of ${actualAge} on ${event.raw}.`,
        };
      }
      return {
        field,
        status: 'conflicts',
        subject: subject.raw,
        record: record.raw,
        note: `Recorded birth yields age ${actualAge} on ${derived.eventDate.raw}, not ${derived.ageYears}.`,
      };
    }
    const left = yearBounds(subject);
    const right = yearBounds(record);
    if (left && right) {
      const fits = left[0] <= right[1] && right[0] <= left[1];
      return {
        field,
        status: fits ? 'agrees' : 'conflicts',
        subject: subject.raw,
        record: record.raw,
        note: `Birth date ${fits ? 'fits' : 'conflicts with'} age ${derived.ageYears} at the event (${event.raw}).`,
      };
    }
  }

  // Decade comparisons.
  if (subject.decade !== undefined || record.decade !== undefined) {
    if (subject.decade !== undefined && record.decade !== undefined) {
      return {
        field,
        status: subject.decade === record.decade ? 'agrees' : 'conflicts',
        subject: subject.raw,
        record: record.raw,
      };
    }
    const decade = subject.decade ?? record.decade ?? 0;
    const year = subject.year ?? record.year ?? 0;
    const fits = year >= decade && year <= decade + 9;
    return {
      field,
      status: fits ? 'agrees' : 'conflicts',
      subject: subject.raw,
      record: record.raw,
      note: fits ? 'Year falls within recorded decade.' : 'Year falls outside recorded decade.',
    };
  }

  if (subject.year === undefined || record.year === undefined) {
    return { field, status: 'not_recorded', subject: subject.raw, record: record.raw };
  }

  // Before/after qualifiers.
  if (subject.qualifier === 'before' && record.year <= subject.year) {
    return { field, status: 'agrees', subject: subject.raw, record: record.raw };
  }
  if (subject.qualifier === 'after' && record.year >= subject.year) {
    return { field, status: 'agrees', subject: subject.raw, record: record.raw };
  }
  if (record.qualifier === 'before' && subject.year <= record.year) {
    return { field, status: 'agrees', subject: subject.raw, record: record.raw };
  }
  if (record.qualifier === 'after' && subject.year >= record.year) {
    return { field, status: 'agrees', subject: subject.raw, record: record.raw };
  }

  if (subject.year !== record.year) {
    if ((subject.approximate || record.approximate) && Math.abs(subject.year - record.year) <= 2) {
      return {
        field,
        status: 'agrees',
        subject: subject.raw,
        record: record.raw,
        note: 'Approximate date within two years.',
      };
    }
    return {
      field,
      status: 'conflicts',
      subject: subject.raw,
      record: record.raw,
      note: `Years differ (${subject.year} vs ${record.year}).`,
    };
  }

  if (subject.month && record.month && subject.month !== record.month) {
    return {
      field,
      status: 'conflicts',
      subject: subject.raw,
      record: record.raw,
      note: 'Months differ.',
    };
  }

  if (subject.day && record.day && subject.day !== record.day) {
    return {
      field,
      status: 'conflicts',
      subject: subject.raw,
      record: record.raw,
      note: 'Days differ.',
    };
  }

  return { field, status: 'agrees', subject: subject.raw, record: record.raw };
}

function normalizePlaceToken(part: string): string {
  const folded = foldWords(part);
  return placeAliases.get(folded) ?? folded;
}

/** Normalized primary locality key for cross-archive duplicate grouping and place matching. */
export function normalizePlaceKey(place: string | undefined): string | undefined {
  if (!place) return undefined;
  const first = place
    .split(',')
    .map((p) => normalizePlaceToken(p))
    .find(Boolean);
  return first || undefined;
}

/** `Östra Ljungby` and `Ljungby`, or East Hartford and Hartford, are often separate places. */
const separatePlaceWords = new Set([
  'NORTH',
  'SOUTH',
  'EAST',
  'WEST',
  'NEW',
  'NORRA',
  'SODRA',
  'OSTRA',
  'VASTRA',
  'STORA',
  'LILLA',
]);

/**
 * Riksarkivet writes `Malmö S:t Petri` and `Raus` where WikiTree writes `Malmö Sankt Petri` and
 * `Raus församling`.
 */
const normalizeParish = (part: string) =>
  part
    .replace(/(?<= |^)(?:S TA?|STA?|SANKTA)(?= |$)/gu, 'SANKT')
    .replace(/ (?:FORSAMLING|SOCKEN)$/u, '');

/**
 * Whether a place ends in a state or country outside a single-region index, as `Redding, California`
 * does for Connecticut. Two-letter codes count only as US states, since `CA` also means Canada.
 */
function namesAnotherRegion(source: SourceDescriptor, place: string) {
  const { region = [] } = recordSource(source.id);
  if (source.country.length > 1 || !region.length) return false;
  const parts = place.split(',').filter((part) => part.trim());
  const lastCountry = (part: string | undefined) =>
    part && foldWords(part).length > 2 ? countryCode(part) : undefined;
  const country = lastCountry(parts.at(-1));
  if (country && !source.country.includes(country)) return true;
  const state = foldWords((country ? parts.at(-2) : parts.at(-1)) ?? '');
  const named =
    usStateCodes.has(state) ||
    (source.country.includes('US') && [...usStateCodes.values()].includes(state));
  return named && !region.includes(state);
}

/** Compare two place strings across comma hierarchy and common Dutch city aliases. */
export function comparePlaces(
  field: 'birth_place' | 'death_place' | 'event_place',
  subject: string | undefined,
  record: string | undefined,
  extraNote?: string | undefined,
  source?: SourceDescriptor | undefined,
): FieldComparison | undefined {
  if (!subject && !record) return undefined;
  if (!subject) {
    return {
      field,
      status: 'not_recorded',
      record,
      ...(extraNote && { note: extraNote }),
    };
  }
  if (!record) return { field, status: 'not_recorded', subject };

  const subParts = subject
    .split(',')
    .map((p) => normalizePlaceToken(p))
    .filter(Boolean);
  const recParts = record
    .split(',')
    .map((p) => normalizePlaceToken(p))
    .filter(Boolean);
  if (!subParts.length || !recParts.length) {
    return { field, status: 'not_recorded', subject, record };
  }

  const subPrimary = subParts[0] ?? '';
  const recPrimary = recParts[0] ?? '';
  const differ: FieldComparison = {
    field,
    status: 'conflicts',
    subject,
    record,
    note: extraNote ? `Places differ (${extraNote}).` : 'Places differ.',
  };
  if (source) {
    const base = { field, subject, record };
    const country = countryCode(subject);
    if (country && !source.country.includes(country)) return differ;
    if (country && source.country.length > 1)
      return { ...base, status: 'not_recorded', note: 'The index covers several countries.' };
    const resolved = resolveRecordPlace(source, subject);
    if (country || (resolved && !resolved.place)) {
      return {
        ...base,
        status: 'agrees',
        note: [extraNote, 'The subject names a broader area covering this index.']
          .filter(Boolean)
          .join(' '),
      };
    }
    if (namesAnotherRegion(source, subject)) return differ;
    if (source.place_values) {
      const recorded = resolveRecordPlace(source, record);
      // Free-text containment would accept Manhattan, Kansas against the NYC borough.
      if (!resolved && recorded?.place) return differ;
      if (resolved?.place && recorded?.place)
        return resolved.place === recorded.place
          ? { ...base, status: 'agrees', note: extraNote }
          : differ;
    } else if (source.country.length === 1 && !resolved?.place?.includes(',')) {
      // Some indexes record the county beside the locality or in place of it. Others leave it out.
      const county = /^(.+) (?:COUNTY|LAN)$/u.exec(subPrimary)?.[1];
      if (county && recParts.includes(county))
        return { ...base, status: 'agrees', note: extraNote };
      if (county && recParts.length === 1)
        return {
          ...base,
          status: 'not_recorded',
          note: 'The index does not identify the county for this locality.',
        };
    }
    if (source.country.includes('SE')) {
      const [primary = '', parent = ''] = subParts.map(normalizeParish);
      const locality = new Set(`${primary} ${parent}`.split(' '));
      const parish = normalizeParish(recPrimary);
      const words = parish.split(' ');
      if (parent === parish || (words.length > 1 && words.every((word) => locality.has(word))))
        return { ...base, status: 'agrees', note: extraNote };
      // `Malmö, Malmö Sankt Pauli` names a parish of Malmö, which another Malmö parish contradicts.
      if (words.length > 1 && parent.startsWith(`${primary} `)) return differ;
    }
  }
  // Whole-word containment, such as Groot-Zundert and Zundert, or Malmö and Malmö Caroli.
  const contained =
    subPrimary.length >= 4 &&
    recPrimary.length >= 4 &&
    (` ${subPrimary} `.includes(` ${recPrimary} `) ||
      ` ${recPrimary} `.includes(` ${subPrimary} `));
  const samePart =
    subPrimary === recPrimary || subParts.includes(recPrimary) || recParts.includes(subPrimary);
  if (source && contained && !samePart) {
    const [shorter = '', longer = ''] = [subPrimary, recPrimary].toSorted(
      (a, b) => a.length - b.length,
    );
    if (
      longer
        .replace(shorter, '')
        .split(' ')
        .some((word) => separatePlaceWords.has(word))
    )
      return {
        field,
        status: 'not_recorded',
        subject,
        record,
        note: 'The names may refer to neighboring places.',
      };
  }

  if (samePart || contained) {
    return {
      field,
      status: 'agrees',
      subject,
      record,
      ...(extraNote && { note: extraNote }),
    };
  }

  return differ;
}

/**
 * Check whether an event date and role fit a person's recorded birth/death lifespan.
 * Parents on marriage and death records may already be deceased, whereas parents on birth records
 * must be born at least 12 years before the birth and not deceased before conception/delivery.
 */
export function checkLifespan(
  birthDate: ComparableDate | undefined,
  deathDate: ComparableDate | undefined,
  eventDate: ComparableDate | undefined,
  eventKind: CanonicalEventKind,
  role: CanonicalRole,
  roleLabel?: string | undefined,
  childBirthDate?: ComparableDate | undefined,
): FieldComparison | undefined {
  const eventYear = eventDate?.year;
  const birthYear = birthDate?.year;
  const deathYear = deathDate?.year;
  if (
    !eventDate ||
    eventYear === undefined ||
    (birthYear === undefined && deathYear === undefined)
  ) {
    return undefined;
  }

  const subjectSpan = [birthDate?.raw, deathDate?.raw].filter(Boolean).join(' – ');
  const recordEvent = roleLabel ? `${eventDate.raw} (${roleLabel})` : eventDate.raw;
  const isParentRole =
    role === 'father' ||
    role === 'mother' ||
    role === 'father_of_groom' ||
    role === 'mother_of_groom' ||
    role === 'father_of_bride' ||
    role === 'mother_of_bride';
  const isMotherRole =
    role === 'mother' || role === 'mother_of_groom' || role === 'mother_of_bride';

  if (isParentRole && (eventKind === 'marriage' || eventKind === 'death')) {
    const conflict = (note: string): FieldComparison => ({
      field: 'lifespan',
      status: 'conflicts',
      subject: subjectSpan,
      record: recordEvent,
      note,
    });
    if (childBirthDate?.year) {
      const [earliest, latest] = childBirthDate.ageDerivation
        ? birthYearRange(eventYear, childBirthDate.ageDerivation.ageYears)
        : [childBirthDate.year, childBirthDate.year];
      const birthSlack = birthDate?.approximate ? 2 : 0;
      // `before` and `after` dates bound the lifespan on one side only.
      const latestSurvival =
        deathYear === undefined || deathDate?.qualifier === 'after'
          ? Infinity
          : deathYear + (deathDate?.approximate ? 2 : 0) + (isMotherRole ? 0 : 1);
      const oldest = isMotherRole ? 60 : 100;
      const firstPossible =
        birthYear === undefined || birthDate?.qualifier === 'before'
          ? earliest
          : Math.max(earliest, birthYear + 12 - birthSlack);
      const lastPossible = Math.min(
        latest,
        latestSurvival,
        birthYear === undefined || birthDate?.qualifier === 'after'
          ? Infinity
          : birthYear + oldest + birthSlack,
      );
      if (firstPossible > lastPossible)
        return conflict(
          `The parent's lifespan is incompatible with the child's birth (${childBirthDate.raw}).`,
        );
    } else if (
      eventKind === 'marriage' &&
      birthYear !== undefined &&
      birthDate?.qualifier !== 'before' &&
      eventYear - birthYear < 24 - (birthDate?.approximate ? 2 : 0)
    ) {
      return conflict(
        `Age ${eventYear - birthYear} in ${eventYear} is too young for a parent of the marrying couple.`,
      );
    }
  }

  // Birth check: event precedes person's birth (except birth/baptism itself, handled by birth_date).
  if (birthYear !== undefined) {
    const birthSlack = birthDate?.approximate ? 2 : 0;
    if (isParentRole) {
      if (birthYear > eventYear + birthSlack) {
        return {
          field: 'lifespan',
          status: 'conflicts',
          subject: subjectSpan,
          record: recordEvent,
          note: `Born in ${birthYear}, after the ${eventYear} event as ${roleLabel ?? role}.`,
        };
      }
      if (
        (eventKind === 'birth' || eventKind === 'baptism') &&
        eventYear - birthYear < 12 - birthSlack
      ) {
        return {
          field: 'lifespan',
          status: 'conflicts',
          subject: subjectSpan,
          record: recordEvent,
          note: `Age ${eventYear - birthYear} in ${eventYear} is too young to be a parent.`,
        };
      }
      if (
        (eventKind === 'birth' || eventKind === 'baptism') &&
        isMotherRole &&
        eventYear - birthYear > 60
      ) {
        return {
          field: 'lifespan',
          status: 'conflicts',
          subject: subjectSpan,
          record: recordEvent,
          note: `Age ${eventYear - birthYear} in ${eventYear} exceeds plausible maternal age.`,
        };
      }
      if (
        (eventKind === 'birth' || eventKind === 'baptism') &&
        !isMotherRole &&
        eventYear - birthYear > 100
      ) {
        return {
          field: 'lifespan',
          status: 'conflicts',
          subject: subjectSpan,
          record: recordEvent,
          note: `Age ${eventYear - birthYear} in ${eventYear} exceeds plausible paternal age.`,
        };
      }
    } else if (role === 'groom' || role === 'bride') {
      if (eventYear < birthYear + 12 - birthSlack) {
        return {
          field: 'lifespan',
          status: 'conflicts',
          subject: subjectSpan,
          record: recordEvent,
          note:
            eventYear < birthYear
              ? `Born in ${birthYear}, after the ${eventYear} marriage.`
              : `Age ${eventYear - birthYear} in ${eventYear} is too young for marriage.`,
        };
      }
    } else if (
      !(
        (role === 'child' || role === 'registered') &&
        (eventKind === 'birth' || eventKind === 'baptism')
      )
    ) {
      if (eventYear < birthYear - birthSlack) {
        return {
          field: 'lifespan',
          status: 'conflicts',
          subject: subjectSpan,
          record: recordEvent,
          note: `Event in ${eventYear} precedes birth in ${birthYear}.`,
        };
      }
    }
    if (
      !isParentRole &&
      eventKind !== 'probate' &&
      eventKind !== 'burial' &&
      eventYear - birthYear > 120
    ) {
      return {
        field: 'lifespan',
        status: 'conflicts',
        subject: subjectSpan,
        record: recordEvent,
        note: `Event in ${eventYear} is ${eventYear - birthYear} years after birth in ${birthYear}.`,
      };
    }
  }

  // Principal birth/death events already compare via birth_date/death_date; only emit lifespan on impossibility.
  const isOwnVitalEvent =
    (eventKind === 'birth' && (role === 'child' || role === 'registered')) ||
    (eventKind === 'death' && (role === 'deceased' || role === 'registered'));

  // Death check: actors who must be alive at the event cannot have died earlier.
  if (deathYear !== undefined) {
    const deathSlack = deathDate?.approximate ? 2 : 0;
    if (deathDate?.qualifier !== 'before' && deathYear - eventYear > 120 + deathSlack) {
      return {
        field: 'lifespan',
        status: 'conflicts',
        subject: subjectSpan,
        record: recordEvent,
        note: `Event in ${eventYear} is ${deathYear - eventYear} years before death in ${deathYear}.`,
      };
    }
    const posthumousAllowed =
      (eventKind === 'birth' || eventKind === 'baptism') && role === 'father';
    const mayBeDeceased =
      eventKind === 'probate' ||
      eventKind === 'burial' ||
      (isParentRole && (eventKind === 'marriage' || eventKind === 'death')) ||
      (role === 'spouse' && eventKind === 'death');
    if (!mayBeDeceased && deathDate?.qualifier !== 'after') {
      const limitYear = posthumousAllowed ? deathYear + 1 + deathSlack : deathYear + deathSlack;
      if (eventYear > limitYear) {
        return {
          field: 'lifespan',
          status: 'conflicts',
          subject: subjectSpan,
          record: recordEvent,
          note: `Died in ${deathYear}, before the ${eventYear} event.`,
        };
      }
    }
  }

  if (isOwnVitalEvent) return undefined;

  return {
    field: 'lifespan',
    status: 'agrees',
    subject: subjectSpan,
    record: recordEvent,
  };
}

function exactDay(date: ComparableDate | undefined) {
  if (date?.approximate || date?.qualifier === 'before' || date?.qualifier === 'after') return;
  return exactIsoDate(date);
}

/**
 * Compare a subject (WikiTree profile or caller-supplied person) against a record person.
 * Returns field comparisons and any facts in the record absent from the subject.
 */
export function compareSubjectWithRecord(
  subject: SubjectFacts,
  record: RecordPersonFacts,
): {
  adds: AddedFact[];
  agreesCount: number;
  comparison: FieldComparison[];
  conflictsCount: number;
  exactVital: boolean;
} {
  const comparison: FieldComparison[] = [];
  const adds: AddedFact[] = [];
  const push = (item: FieldComparison | undefined) => {
    if (item) comparison.push(item);
  };

  push(compareNames('name', subject.name, record.name));

  const isBirthPrincipal =
    (record.eventKind === 'birth' || record.eventKind === 'baptism') &&
    (record.role === 'child' || record.role === 'registered');
  const isDeathPrincipal =
    record.eventKind === 'death' && (record.role === 'deceased' || record.role === 'registered');

  // Birth date & birth place.
  const recBirthDate =
    record.birthDate ??
    (record.eventKind === 'birth' && (record.role === 'child' || record.role === 'registered')
      ? record.eventDate
      : undefined);
  const recBirthPlace = record.birthPlace ?? (isBirthPrincipal ? record.eventPlace : undefined);
  const recBirthPlaceNote = record.birthPlace ? record.birthPlaceNote : record.eventPlaceNote;

  push(compareDates('birth_date', subject.birthDate, recBirthDate));
  if (!subject.birthDate && recBirthDate)
    adds.push({ field: 'birth_date', value: recBirthDate.raw });

  push(
    comparePlaces(
      'birth_place',
      subject.birthPlace,
      recBirthPlace,
      recBirthPlaceNote,
      isBirthPrincipal && !record.birthPlace ? record.source : undefined,
    ),
  );
  if (!subject.birthPlace && recBirthPlace)
    adds.push({ field: 'birth_place', value: recBirthPlace });

  // Death date & death place.
  const recDeathDate = record.deathDate ?? (isDeathPrincipal ? record.eventDate : undefined);
  const recDeathPlace = record.deathPlace ?? (isDeathPrincipal ? record.eventPlace : undefined);

  push(compareDates('death_date', subject.deathDate, recDeathDate));
  if (!subject.deathDate && recDeathDate)
    adds.push({ field: 'death_date', value: recDeathDate.raw });

  push(
    comparePlaces(
      'death_place',
      subject.deathPlace,
      recDeathPlace,
      record.eventPlaceNote,
      isDeathPrincipal && !record.deathPlace ? record.source : undefined,
    ),
  );
  if (!subject.deathPlace && recDeathPlace)
    adds.push({ field: 'death_place', value: recDeathPlace });

  // Event place for non-birth / non-death events (or non-principal roles).
  if (record.eventPlace && !isBirthPrincipal && !isDeathPrincipal) {
    const subjectPlaces = [subject.birthPlace, subject.deathPlace].filter((p): p is string =>
      Boolean(p),
    );
    if (subjectPlaces.length === 0) {
      comparison.push({
        field: 'event_place',
        status: 'not_recorded',
        record: record.eventPlace,
        ...(record.eventPlaceNote && { note: record.eventPlaceNote }),
      });
    } else {
      const agreed = subjectPlaces
        .map((p) =>
          comparePlaces('event_place', p, record.eventPlace, record.eventPlaceNote, record.source),
        )
        .find((c) => c?.status === 'agrees');
      if (agreed) {
        comparison.push(agreed);
      } else {
        comparison.push({
          field: 'event_place',
          status: 'not_recorded',
          subject: subjectPlaces[0],
          record: record.eventPlace,
          note: 'Event occurred in a different locality than the subject’s recorded vital places.',
        });
      }
    }
  }

  // Father & mother.
  push(compareNames('father', subject.father, record.father));
  if (!subject.father && record.father) adds.push({ field: 'father', value: record.father.raw });

  push(compareNames('mother', subject.mother, record.mother));
  if (!subject.mother && record.mother) adds.push({ field: 'mother', value: record.mother.raw });

  if (record.child) {
    const child = record.child;
    const known = subject.children?.find(
      (name) => compareNames('child', name, child)?.status === 'agrees',
    );
    push(compareNames('child', known, child));
    if (!known) adds.push({ field: 'child', value: child.raw });
  }

  // Spouse comparison across all known subject spouses.
  if (record.spouse) {
    const knownSpouses = subject.spouses ?? [];
    if (!knownSpouses.length) {
      comparison.push({ field: 'spouse', status: 'not_recorded', record: record.spouse.raw });
      adds.push({ field: 'spouse', value: record.spouse.raw });
    } else {
      const agreed = knownSpouses
        .map((s) => compareNames('spouse', s, record.spouse))
        .find((c) => c?.status === 'agrees');
      if (agreed) {
        comparison.push(agreed);
      } else {
        comparison.push({
          field: 'spouse',
          status: 'conflicts',
          subject: knownSpouses.map((s) => s.raw).join('; '),
          record: record.spouse.raw,
          note: 'Recorded spouse does not match any spouse listed on the subject.',
        });
      }
    }
  } else if (subject.spouses?.length && record.eventKind === 'marriage') {
    comparison.push({
      field: 'spouse',
      status: 'not_recorded',
      subject: subject.spouses.map((s) => s.raw).join('; '),
    });
  }

  // Chronological / lifespan check.
  push(
    checkLifespan(
      subject.birthDate,
      subject.deathDate,
      record.eventDate,
      record.eventKind,
      record.role,
      record.roleRaw,
      record.childBirthDate,
    ),
  );

  // Additional documentary facts absent from WikiTree summaries.
  if (record.occupation) adds.push({ field: 'occupation', value: record.occupation });
  if (record.residence) adds.push({ field: 'residence', value: record.residence });
  if (record.age) adds.push({ field: 'age', value: record.age });

  let agreesCount = 0;
  let conflictsCount = 0;
  for (const { status } of comparison) {
    if (status === 'agrees') agreesCount++;
    if (status === 'conflicts') conflictsCount++;
  }
  const birth = exactDay(recBirthDate);
  const death = exactDay(recDeathDate);
  const exactVital =
    (birth !== undefined && birth === exactDay(subject.birthDate)) ||
    (death !== undefined && death === exactDay(subject.deathDate));
  return { comparison, adds, agreesCount, conflictsCount, exactVital };
}

/** Ordering fields shared by individual records and cross-archive groups. */
export interface RecordOrder {
  agreesCount: number;
  conflictsCount: number;
  dateSort: string;
  exactVital: boolean;
  idKey: string;
  source: string;
}

/** An exact vital date breaks an evidence tie before chronological ordering. */
export function compareRecordMatches(a: RecordOrder, b: RecordOrder): number {
  if (a.conflictsCount !== b.conflictsCount) return a.conflictsCount - b.conflictsCount;
  if (a.agreesCount !== b.agreesCount) return b.agreesCount - a.agreesCount;
  if (a.exactVital !== b.exactVital) return a.exactVital ? -1 : 1;
  if (a.dateSort !== b.dateSort) return a.dateSort.localeCompare(b.dateSort);
  if (a.source !== b.source) return a.source.localeCompare(b.source);
  return a.idKey.localeCompare(b.idKey);
}

/** Deterministic comparator for `genealogy_match_profiles`: fewest conflicts -> corroborated first -> most agrees -> numeric WikiTree ID. */
export function compareProfileCandidates(
  a: { conflictsCount: number; corroborated: boolean; agreesCount: number; id: number },
  b: { conflictsCount: number; corroborated: boolean; agreesCount: number; id: number },
): number {
  if (a.conflictsCount !== b.conflictsCount) return a.conflictsCount - b.conflictsCount;
  if (a.corroborated !== b.corroborated) return a.corroborated ? -1 : 1;
  if (a.agreesCount !== b.agreesCount) return b.agreesCount - a.agreesCount;
  return a.id - b.id;
}
