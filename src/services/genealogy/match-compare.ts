/**
 * @fileoverview Pure field-by-field comparison, chronological validation, and deterministic ordering
 * shared by genealogy_match_records and genealogy_match_profiles.
 * @module services/genealogy/match-compare
 */
import { z } from '@cyanheads/mcp-ts-core';
import { usStateCodes } from '../socrata/us-state-codes.js';
import { foldSurname, foldWords } from './name-folding.js';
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
  'Ordered by fewest conflicting fields, then most agreeing fields, then earliest event date, then source and record identifier.';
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

export interface ComparableName {
  given: string[];
  preferred?: string[] | undefined;
  raw: string;
  surnames: string[];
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

const titlePrefixes = new Set([
  'DS',
  'DR',
  'MR',
  'MRS',
  'MS',
  'IR',
  'PROF',
  'REV',
  'SIR',
  'LADY',
  'HON',
  'JR',
  'SR',
]);

const multiWordParticles: readonly string[] = [
  'VAN DER',
  'VAN DEN',
  'VAN DE',
  'VAN HET',
  'VAN T',
  'VON DER',
  'DE LA',
  'DE LE',
  'OP DE',
  'OP DEN',
  'IN T',
  'IN HET',
  'AAN DE',
  'AAN DEN',
  'UIT DE',
  'UIT DEN',
];

const singleWordParticles = new Set([
  'VAN',
  'VON',
  'DE',
  'DEN',
  'DER',
  'DES',
  'TEN',
  'TER',
  'TE',
  'DEL',
  'DELLA',
  'DI',
  'DA',
  'DU',
  'LA',
  'LE',
  'LES',
  'ST',
  'VANDER',
  'VANDEN',
]);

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

/** Whether a role string refers to a witness or official rather than a family principal. */
export function isWitnessOrOfficialRole(role: string): boolean {
  return witnessOnlyRoles.has(role.trim().toLowerCase());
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
  if (norm.includes('BEGRAV') || norm.includes('BURIAL')) return 'burial';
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
  const lower = value
    .trim()
    .toLowerCase()
    .replace(/[\u2018\u2019\u2032]/gu, "'");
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
  if (lower === 'vader' || lower === 'father' || lower === 'late father') return 'father';
  if (lower === 'moeder' || lower === 'mother' || lower === 'late mother') return 'mother';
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
  if (isWitnessOrOfficialRole(lower)) return 'witness';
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

/** Parse a flat name string (`Surname, Given`, `Given van Surname`, or single given name). */
export function parseFlatName(raw: string | undefined): ComparableName | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const comma = trimmed.indexOf(',');
  if (comma > 0) {
    const surnamePart = trimmed.slice(0, comma).trim();
    const givenPart = trimmed.slice(comma + 1).trim();
    const given = splitGivenTokens(givenPart);
    const surnames = surnamePart ? [surnamePart] : [];
    if (!given.length && !surnames.length) return undefined;
    return { raw: trimmed, given, surnames };
  }
  const words = trimmed
    .split(/\s+/u)
    .map((w) => w.trim())
    .filter(Boolean);
  if (!words.length) return undefined;
  // Drop leading honorific prefixes (e.g. `ds. Theodorus van Gogh`).
  while (words.length > 1 && titlePrefixes.has(foldWords(words[0] ?? ''))) words.shift();
  if (words.length === 1) {
    const token = foldWords(words[0] ?? '');
    return token ? { raw: trimmed, given: [token], surnames: [] } : undefined;
  }
  const folded = words.map((w) => foldWords(w));
  let surnameStart = words.length - 1;
  // Check 2-word surname particles immediately before the final word (`van der Gaag`).
  if (words.length >= 3) {
    const pair = `${folded[words.length - 3]} ${folded[words.length - 2]}`;
    if (multiWordParticles.includes(pair) && words.length > 3) {
      surnameStart = words.length - 3;
    } else if (singleWordParticles.has(folded[words.length - 2] ?? '') && words.length > 2) {
      surnameStart = words.length - 2;
    }
  } else if (words.length === 2 && singleWordParticles.has(folded[0] ?? '')) {
    // Two-word bare surname like `van Gogh`.
    return { raw: trimmed, given: [], surnames: [words.join(' ')] };
  }
  const given = splitGivenTokens(words.slice(0, surnameStart).join(' '));
  const surname = words.slice(surnameStart).join(' ');
  return { raw: trimmed, given, surnames: surname ? [surname] : [] };
}

/** Build a ComparableName from structured name fields without guessing boundaries. */
export function buildStructuredName(parts: {
  first?: string | undefined;
  middle?: string | undefined;
  surnames?: readonly (string | undefined)[] | undefined;
  preferred?: readonly (string | undefined)[] | undefined;
  raw?: string | undefined;
}): ComparableName | undefined {
  const givenText = [parts.first, parts.middle].filter(Boolean).join(' ').trim();
  const given = splitGivenTokens(givenText);
  const surnames = dedupeStrings(parts.surnames ?? []);
  const preferred = dedupeStrings(parts.preferred ?? []).flatMap((p) => splitGivenTokens(p));
  const raw = parts.raw?.trim() || [givenText, surnames[0]].filter(Boolean).join(' ').trim();
  if (!given.length && !surnames.length) return undefined;
  return {
    raw,
    given,
    surnames,
    ...(preferred.length ? { preferred } : {}),
  };
}

function splitGivenTokens(text: string | undefined): string[] {
  if (!text) return [];
  return foldWords(text)
    .split(' ')
    .filter((token) => token.length > 0 && !titlePrefixes.has(token));
}

function dedupeStrings(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    const key = foldSurname(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/** Extract the first given token and primary surname for concise search queries. */
export function firstGivenAndSurname(name: ComparableName | undefined): {
  firstGiven?: string | undefined;
  surname?: string | undefined;
} {
  if (!name) return {};
  const rawWithoutComma = name.raw.includes(',')
    ? name.raw.slice(name.raw.indexOf(',') + 1).trim()
    : name.raw.trim();
  const words = rawWithoutComma.split(/\s+/u).filter(Boolean);
  while (words.length > 1 && titlePrefixes.has(foldWords(words[0] ?? ''))) words.shift();
  const firstGiven = name.given.length > 0 ? words[0] : undefined;
  return { firstGiven, surname: name.surnames[0] };
}

function givenTokensMatch(
  a: readonly string[],
  b: readonly string[],
): { agrees: boolean; note?: string } {
  if (!a.length || !b.length) return { agrees: true };
  if (a.length === b.length && a.every((token, i) => token === b[i])) return { agrees: true };
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  // First given name must match (or match by initial), and remaining tokens must appear in order.
  const firstShort = shorter[0] ?? '';
  const firstLong = longer[0] ?? '';
  const tokenMatches = (s: string, l: string) =>
    s === l || (s.length === 1 && l.startsWith(s)) || (l.length === 1 && s.startsWith(l));
  if (!tokenMatches(firstShort, firstLong)) return { agrees: false };
  let cursor = 0;
  let usedInitial = firstShort !== firstLong;
  for (const token of shorter) {
    let found = -1;
    for (let i = cursor; i < longer.length; i++) {
      const candidate = longer[i] ?? '';
      if (tokenMatches(token, candidate)) {
        if (token !== candidate) usedInitial = true;
        found = i;
        break;
      }
    }
    if (found < 0) return { agrees: false };
    cursor = found + 1;
  }
  return {
    agrees: true,
    ...(usedInitial && { note: 'Given name matches by initial.' }),
  };
}

/** Compare two person names across accents, Dutch particles, middle names, and alternate surnames. */
export function compareNames(
  field: 'name' | 'father' | 'mother' | 'spouse' | 'child',
  subject: ComparableName | undefined,
  record: ComparableName | undefined,
): FieldComparison | undefined {
  if (!subject && !record) return undefined;
  if (!subject) return { field, status: 'not_recorded', record: record?.raw };
  if (!record) return { field, status: 'not_recorded', subject: subject.raw };

  const subSurnames = new Set(subject.surnames.map(foldSurname).filter(Boolean));
  const recSurnames = new Set(record.surnames.map(foldSurname).filter(Boolean));
  const bothHaveSurnames = subSurnames.size > 0 && recSurnames.size > 0;
  if (bothHaveSurnames) {
    const sharesSurname = [...recSurnames].some((s) => subSurnames.has(s));
    if (!sharesSurname) {
      return {
        field,
        status: 'conflicts',
        subject: subject.raw,
        record: record.raw,
        note: 'Surnames do not match.',
      };
    }
  }

  if (subject.given.length > 0 && record.given.length > 0) {
    const direct = givenTokensMatch(subject.given, record.given);
    if (direct.agrees) {
      const note = !bothHaveSurnames
        ? 'Matched on given name; surname absent on one side.'
        : direct.note;
      return {
        field,
        status: 'agrees',
        subject: subject.raw,
        record: record.raw,
        ...(note && { note }),
      };
    }
    // Check preferred/nickname variants before calling a conflict.
    const altMatches =
      (subject.preferred?.some((alt) => givenTokensMatch([alt], record.given).agrees) ?? false) ||
      (record.preferred?.some((alt) => givenTokensMatch(subject.given, [alt]).agrees) ?? false);
    if (altMatches) {
      return {
        field,
        status: 'agrees',
        subject: subject.raw,
        record: record.raw,
        note: 'Matched on recorded preferred or alternate given name.',
      };
    }
    return {
      field,
      status: 'conflicts',
      subject: subject.raw,
      record: record.raw,
      note: 'Given names differ.',
    };
  }

  return {
    field,
    status: 'agrees',
    subject: subject.raw,
    record: record.raw,
    note: 'Matched on surname; given name absent on one side.',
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
    const eventYear = derived.eventDate.year;
    if (eventYear !== undefined && other.year !== undefined) {
      if (other.month && derived.eventDate.month) {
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
        return {
          field,
          status: 'conflicts',
          subject: subject.raw,
          record: record.raw,
          note: `Recorded birth yields age ${actualAge} on ${derived.eventDate.raw}, not ${derived.ageYears}.`,
        };
      }
      const minYear = eventYear - derived.ageYears - 1;
      const maxYear = eventYear - derived.ageYears;
      if (other.year >= minYear && other.year <= maxYear) {
        return {
          field,
          status: 'agrees',
          subject: subject.raw,
          record: record.raw,
          note: `Birth year ${other.year} fits age ${derived.ageYears} in ${eventYear}.`,
        };
      }
      return {
        field,
        status: 'conflicts',
        subject: subject.raw,
        record: record.raw,
        note: `Birth year ${other.year} falls outside ${minYear}–${maxYear} for age ${derived.ageYears} in ${eventYear}.`,
      };
    }
    if (eventYear !== undefined && other.decade !== undefined) {
      const est = eventYear - derived.ageYears;
      const fits = est >= other.decade - 1 && est <= other.decade + 10;
      return {
        field,
        status: fits ? 'agrees' : 'conflicts',
        subject: subject.raw,
        record: record.raw,
        note: fits
          ? 'Age-derived birth year fits recorded decade.'
          : 'Age-derived birth year falls outside recorded decade.',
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
    const posthumousAllowed =
      (eventKind === 'birth' || eventKind === 'baptism') && role === 'father';
    const mayBeDeceased =
      eventKind === 'probate' ||
      eventKind === 'burial' ||
      (isParentRole && (eventKind === 'marriage' || eventKind === 'death')) ||
      (role === 'spouse' && eventKind === 'death');
    if (!mayBeDeceased) {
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

  const agreesCount = comparison.filter((c) => c.status === 'agrees').length;
  const conflictsCount = comparison.filter((c) => c.status === 'conflicts').length;
  return { comparison, adds, agreesCount, conflictsCount };
}

/** Deterministic comparator for `genealogy_match_records`: fewest conflicts -> most agrees -> earliest date -> source -> ID. */
export function compareRecordMatches(
  a: {
    conflictsCount: number;
    agreesCount: number;
    dateSort: string;
    source: string;
    idKey: string;
  },
  b: {
    conflictsCount: number;
    agreesCount: number;
    dateSort: string;
    source: string;
    idKey: string;
  },
): number {
  if (a.conflictsCount !== b.conflictsCount) return a.conflictsCount - b.conflictsCount;
  if (a.agreesCount !== b.agreesCount) return b.agreesCount - a.agreesCount;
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
