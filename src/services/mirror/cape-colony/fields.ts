/**
 * @fileoverview Shared metadata, layout signatures, name splitters, and bounded date parsers for Cape Colony CHDR tables.
 * @module services/mirror/cape-colony/fields
 */
import type { GenealogyDate, GenealogyRecord } from '../../genealogy/records.js';
import { nameTokens, surnameIndex } from '../name-tokens.js';
import type { ProjectedParty } from '../project-row.js';
import { wordsIndex } from '../row-reader.js';

/** Zenodo v1.2 archive hosting all seven reviewed Cape Historical Data Repository person CSVs. */
export const capeColonyArchive = {
  item: 'https://zenodo.org/records/23935169/files/leapstellenbosch/',
  page: 'https://zenodo.org/records/23935169',
  name: 'cape-historical-data-v1.2.zip',
  date: '2026-11-04',
  bytes: 32_870_356,
  md5: '4c26aab6a0560beefcf3740aa5a840f5',
} as const;

export const capeColonyDoi = '10.5281/zenodo.23935169';
export const capeColonyRunawaysDoi = '10.7910/DVN/R1IAFM';
export const capeColonyLicense = 'CC BY 4.0';
export const capeColonyRunawaysLicense = 'CC BY-NC-SA 4.0';

/** Uppercase region names accepted as trailing qualifiers or whole-colony place values (never bare `CAPE`). */
export const capeColonyRegion = ['CAPE COLONY', 'CAPE OF GOOD HOPE'] as const;

const zipDataPrefix = 'leapstellenbosch-cape-historical-data-5a9360c/data/';

/** Exact zip member paths inside `cape-historical-data-v1.2.zip`. */
export const capeColonyMembers = {
  za_cape_opgaaf: `${zipDataPrefix}opgaaf/opgaaf_tax_units.csv`,
  za_cape_almanacs: `${zipDataPrefix}almanacs/almanacs_entries.csv`,
  za_cape_emancipation: `${zipDataPrefix}emancipation/emancipation_persons.csv`,
  za_cape_voortrekkers: `${zipDataPrefix}voortrekkers/voortrekkers_persons.csv`,
  za_cape_voortrekker_marriages: `${zipDataPrefix}voortrekkers/voortrekkers_marriages.csv`,
  za_cape_runaways: `${zipDataPrefix}runaways/runaways_persons.csv`,
  za_cape_petition_1779: `${zipDataPrefix}petition1779/petition1779_signatories.csv`,
} as const;

/** Exact SHA-256 digests of `JSON.stringify(header)` for all seven reviewed CHDR v1.2 CSVs. */
export const capeColonyLayoutSignatures = {
  za_cape_opgaaf: '8a4a43370ab9d9c18d6c20f30d2b398384e039e2c77a8d57949345ea1ffb0021',
  za_cape_almanacs: '26eff7ace7dda94b60460ae6866390507789a92a9e4a4a44230af2edc9cd9f0d',
  za_cape_emancipation: '3039bd1ca40d6c23b651d022c776a0e271ecdacab9f38bf7d4d45767320f64a9',
  za_cape_voortrekkers: '19e09e3b33cad87130d8af691c5d20285f89374dfc70f11773a4633ace64b32b',
  za_cape_voortrekker_marriages: '0f8010bc8e1b0214f3a3a28fdf966ff849269144829753f4a0249140608e0957',
  za_cape_runaways: '8831b9586f9d6679d8b152a8ff8a52045174cb436233b78f94fdcba99e0b8687',
  za_cape_petition_1779: 'f3b38053760d393f0cc52156ce314c983df018214b9cbd248dceb6852df2007b',
} as const;

export type CapeColonyLayout = keyof typeof capeColonyLayoutSignatures;

/** Per-collection archival provenance carried on every projected record. */
export const capeColonyArchivalSources: Readonly<Record<CapeColonyLayout, string>> = {
  za_cape_opgaaf:
    'LEAP, Stellenbosch University (CHDR v1.2); Western Cape Archives and Records Service (WCARS), series J (J 1–J 438); Nationaal Archief, VOC 1.04.02',
  za_cape_almanacs:
    'LEAP, Stellenbosch University (CHDR v1.2); National Library of South Africa; Western Cape Archives and Records Service (WCARS)',
  za_cape_emancipation:
    'LEAP, Stellenbosch University (CHDR v1.2); Western Cape Archives and Records Service (WCARS), Slave Office SO 6 & SO 20; TNA T 71 via UCL Legacies of British Slavery',
  za_cape_voortrekkers:
    'LEAP, Stellenbosch University (CHDR v1.2); J.C. Visagie, Voortrekkerstamouers 1835–1845; Western Cape Archives and Records Service (WCARS)',
  za_cape_voortrekker_marriages:
    'LEAP, Stellenbosch University (CHDR v1.2); J.C. Visagie, Voortrekkerstamouers 1835–1845; Western Cape Archives and Records Service (WCARS)',
  za_cape_runaways:
    'LEAP, Stellenbosch University (CHDR v1.2); Bergemann, Ekama & Fourie (2025), Harvard Dataverse (doi:10.7910/DVN/R1IAFM); Stellenbosch University Library; National Library of South Africa',
  za_cape_petition_1779:
    'LEAP, Stellenbosch University (CHDR v1.2); Western Cape Archives and Records Service (WCARS), Council of Policy C 2665, pp. 2–9',
};

/** Combine pre-tokenized FTS segments without duplicates. */
export function mergeTokens(...segments: readonly string[]): string {
  return [...new Set(segments.flatMap((segment) => segment.split(' ')).filter(Boolean))].join(' ');
}

/** Combine surname strings into deduplicated `surnameIndex` tokens (words + joined multi-word forms). */
export function mergeSurnames(...surnames: readonly string[]): string {
  return mergeTokens(...surnames.filter(Boolean).map((surname) => surnameIndex(surname)));
}

/** Validate a Gregorian calendar date and return its structured parts, or undefined if impossible. */
function validCalendarParts(
  year: number,
  month?: number,
  day?: number,
): { day?: number; month?: number; year: number } | undefined {
  if (month === undefined) return { year };
  if (month < 1 || month > 12) return undefined;
  if (day === undefined) return { year, month };
  if (day < 1 || day > 31) return undefined;
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return undefined;
  }
  return { year, month, day };
}

/** Parse a four-digit year bounded to `[minYear, maxYear]`. */
export function parseBoundedYear(
  raw: string,
  [minYear, maxYear]: readonly [number, number],
): GenealogyDate | undefined {
  if (!raw) return undefined;
  if (/^\d{4}$/u.test(raw)) {
    const year = Number(raw);
    if (year >= minYear && year <= maxYear) return { raw, year };
  }
  return { raw };
}

/** Parse an ISO `YYYY`, `YYYY-MM`, or `YYYY-MM-DD` date bounded to `[minYear, maxYear]`. */
export function parseBoundedIsoDate(
  raw: string,
  [minYear, maxYear]: readonly [number, number],
): GenealogyDate | undefined {
  if (!raw) return undefined;
  const match = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/u.exec(raw);
  if (!match?.[1]) return { raw };
  const year = Number(match[1]);
  if (year < minYear || year > maxYear) return { raw };
  const month = match[2] !== undefined ? Number(match[2]) : undefined;
  const day = match[3] !== undefined ? Number(match[3]) : undefined;
  const parts = validCalendarParts(year, month, day);
  return parts ? { raw, ...parts } : { raw };
}

const voortrekkerYearBounds = [1740, 1925] as const;
const isoDatePattern = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/u;
const excelDatePattern = /\bEXCEL\s+DATE\b/iu;
const decadePattern = /(?<!\d)\d{4}['’]?s\b/iu;
const slashTriplePattern = /^\d+\/\d+\/\d{4}$/u;

/**
 * Parse a Voortrekker register date bounded to `[1740, 1925]`, refusing `EXCEL DATE` artifacts
 * and out-of-range typos (`1939`–`2019`) so unverified text stays in `raw` only.
 */
export function parseVoortrekkerDate(raw: string): GenealogyDate | undefined {
  if (!raw) return undefined;
  if (excelDatePattern.test(raw)) return { raw };

  const fourDigitYears = [...raw.matchAll(/(?<!\d)(\d{4})(?!\d)/gu)].map((m) => Number(m[1]));
  if (fourDigitYears.some((y) => y < voortrekkerYearBounds[0] || y > voortrekkerYearBounds[1])) {
    return { raw };
  }

  const single = isoDatePattern.exec(raw);
  if (single?.[1]) {
    const year = Number(single[1]);
    const month = single[2] !== undefined ? Number(single[2]) : undefined;
    const day = single[3] !== undefined ? Number(single[3]) : undefined;
    const parts = validCalendarParts(year, month, day);
    return parts ? { raw, ...parts } : { raw };
  }

  // ISO interval `YYYY[-MM[-DD]]/YYYY[-MM[-DD]]`: preserve year only when both endpoints agree.
  const slashParts = raw.split('/');
  if (slashParts.length === 2) {
    const left = isoDatePattern.exec(slashParts[0]?.trim() ?? '');
    const right = isoDatePattern.exec(slashParts[1]?.trim() ?? '');
    if (left?.[1] && right?.[1]) {
      const start = validCalendarParts(
        Number(left[1]),
        left[2] !== undefined ? Number(left[2]) : undefined,
        left[3] !== undefined ? Number(left[3]) : undefined,
      );
      const end = validCalendarParts(
        Number(right[1]),
        right[2] !== undefined ? Number(right[2]) : undefined,
        right[3] !== undefined ? Number(right[3]) : undefined,
      );
      if (!start || !end) return { raw };
      const startKey = start.year * 10_000 + (start.month ?? 0) * 100 + (start.day ?? 0);
      const endKey = end.year * 10_000 + (end.month ?? 12) * 100 + (end.day ?? 31);
      if (startKey > endKey) return { raw };
      if (start.year === end.year) {
        const month =
          start.month !== undefined && start.month === end.month ? start.month : undefined;
        return {
          raw,
          year: start.year,
          ...(month !== undefined && { month }),
          status: 'range',
        };
      }
      return { raw, status: 'range' };
    }
  }

  if (decadePattern.test(raw)) return { raw, status: 'approximate' };

  // Reject garbled numeric dates such as `115/07/1821` instead of extracting the trailing year.
  if (slashTriplePattern.test(raw)) return { raw };

  if (fourDigitYears.length === 1 && fourDigitYears[0] !== undefined) {
    const status = /\b(?:CA|CIRCA|ABT|ABOUT)\b/iu.test(raw)
      ? 'approximate'
      : /\bBEFORE\b/iu.test(raw)
        ? 'before'
        : /\bAFTER\b/iu.test(raw)
          ? 'after'
          : /\bOR\b|\?/iu.test(raw)
            ? 'uncertain'
            : undefined;
    return { raw, year: fourDigitYears[0], ...(status && { status }) };
  }

  return { raw };
}

/** Parse runaway `publication_date`, falling back to `flight_year` / `flight_month`. */
export function parseRunawayDate(
  publicationDate: string,
  flightYear: string,
  flightMonth: string,
): { eventDate: GenealogyDate | undefined; flightDate: GenealogyDate | undefined } {
  const flightDate = parseFlightDate(flightYear, flightMonth);
  const published = parseBoundedIsoDate(publicationDate, [1825, 1845]);
  if (published?.year !== undefined) return { eventDate: published, flightDate };
  if (flightDate?.year !== undefined) {
    return {
      eventDate: { ...flightDate, status: 'flight date' },
      flightDate,
    };
  }
  return { eventDate: published ?? flightDate, flightDate };
}

function parseFlightDate(flightYear: string, flightMonth: string): GenealogyDate | undefined {
  if (!flightYear && !flightMonth) return undefined;
  const monthNum = /^\d{1,2}$/u.test(flightMonth) ? Number(flightMonth) : undefined;
  const validMonth =
    monthNum !== undefined && monthNum >= 1 && monthNum <= 12 ? monthNum : undefined;
  if (/^\d{4}$/u.test(flightYear)) {
    const year = Number(flightYear);
    const raw =
      validMonth !== undefined
        ? `${flightYear}-${String(validMonth).padStart(2, '0')}`
        : flightYear;
    if (year >= 1820 && year <= 1845) {
      return { raw, year, ...(validMonth !== undefined && { month: validMonth }) };
    }
    return { raw };
  }
  return { raw: [flightYear, flightMonth].filter(Boolean).join('-') };
}

const multiWordPrefixes: readonly (readonly string[])[] = [
  ['van', 'der'],
  ['van', 'den'],
  ['van', 'de'],
  ['van', 'het'],
  ['van', "'t"],
  ['van', 't'],
  ['in', 'de'],
  ['in', "'t"],
  ['op', 'de'],
  ['op', 'den'],
  ['op', "'t"],
  ['uit', 'de'],
  ['de', 'la'],
  ['du', 'la'],
];

const singleWordPrefixes = new Set([
  'van',
  'de',
  'du',
  'le',
  'la',
  'ter',
  'ten',
  'te',
  'den',
  'der',
  'des',
  'del',
  'da',
  'von',
  'zu',
]);

/**
 * Split a `Given Surname` Cape Colony name while keeping Dutch and French surname prefixes
 * (`van der`, `van den`, `van`, `de`, `du`, `le`, `la`, `ter`, `ten`, etc.) attached to the surname.
 */
export function splitCapeName(raw: string): { given: string; surname: string } {
  const words = raw.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return { given: '', surname: '' };
  if (words.length === 1) return { given: '', surname: words[0] ?? '' };
  const lower = words.map((word) => word.toLowerCase());
  for (let i = 0; i < words.length - 1; i++) {
    for (const prefix of multiWordPrefixes) {
      if (
        i + prefix.length < words.length &&
        prefix.every((token, offset) => lower[i + offset] === token)
      ) {
        return {
          given: words.slice(0, i).join(' '),
          surname: words.slice(i).join(' '),
        };
      }
    }
    const word = lower[i];
    if (word !== undefined && singleWordPrefixes.has(word)) {
      return {
        given: words.slice(0, i).join(' '),
        surname: words.slice(i).join(' '),
      };
    }
  }
  return {
    given: words.slice(0, -1).join(' '),
    surname: words.at(-1) ?? '',
  };
}

export interface ParsedOpgaafPerson {
  display: string;
  party: ProjectedParty;
}

/**
 * Parse an opgaaf `names_men` or `names_women` cell (`Delport, Izaak` form, `;`-separated multi-person
 * cells, comma-less names, and `ITEM:` prefixes) into display names and per-party FTS tokens.
 */
export function parseOpgaafNames(raw: string): ParsedOpgaafPerson[] {
  const trimmed = raw.trim();
  if (!/[\p{L}\p{N}]/u.test(trimmed)) return [];
  const rawSegments = trimmed.split(';').map((part) => part.trim());
  const commaSegments = rawSegments.filter((part) => part.includes(',')).length;
  const entries =
    commaSegments >= 2 ? rawSegments.filter((part) => /[\p{L}\p{N}]/u.test(part)) : [trimmed];

  const parsed: ParsedOpgaafPerson[] = [];
  for (const entry of entries) {
    const cleaned = entry
      .replace(/^ITEM:\s*/iu, '')
      .replace(/\s*&\s*$/u, '')
      .trim();
    if (!/[\p{L}\p{N}]/u.test(cleaned)) continue;
    const comma = cleaned.indexOf(',');
    if (comma >= 0) {
      const surname = cleaned.slice(0, comma).trim();
      const given = cleaned.slice(comma + 1).trim();
      const display = [given, surname].filter(Boolean).join(' ');
      if (!display) continue;
      parsed.push({
        display,
        party: {
          first: nameTokens(given).join(' '),
          last: surnameIndex(surname),
        },
      });
      continue;
    }
    const words = cleaned.split(/\s+/u).filter(Boolean);
    if (words.length === 1) {
      parsed.push({
        display: cleaned,
        party: {
          first: nameTokens(cleaned).join(' '),
          last: surnameIndex(cleaned),
        },
      });
      continue;
    }
    const { given, surname } = splitCapeName(cleaned);
    parsed.push({
      display: cleaned,
      party: {
        first: nameTokens(given).join(' '),
        last: surnameIndex(surname),
      },
    });
  }
  return parsed;
}

const runawayEpithetPattern = /^(.*?)\s+((?:van\s+de(?:r|n)?|van|of)\s+.+)$/iu;

/**
 * Build searchable `first` and `last` token strings for a runaway person's recorded name,
 * handling single-word names (`Solomon`), origin epithets (`Christina van de Kaap`,
 * `Saul of Mozambique`), and multi-word European servant names.
 */
export function parseRunawayName(raw: string): { first: string; last: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { first: '', last: '' };
  const first = nameTokens(trimmed).join(' ');
  const lastParts: string[] = [surnameIndex(trimmed)];
  const epithet = runawayEpithetPattern.exec(trimmed);
  if (epithet?.[1] && epithet[2]) {
    lastParts.push(surnameIndex(epithet[1]), surnameIndex(epithet[2]));
  } else if (trimmed.includes(' ')) {
    const { surname } = splitCapeName(trimmed);
    if (surname) lastParts.push(surnameIndex(surname));
  }
  return { first, last: mergeTokens(...lastParts) };
}

const advertiserTrailingRole = /\b(?:qq|q\.q\.|widow|wed\.?|sen\.?|jun\.?|sr\.?|jr\.?)\b/giu;
const trailingInitialsPattern = /^(.+?)\s+([A-Z]{1,4})$/u;

function parseOneAdvertiserSegment(
  segment: string,
): { party: ProjectedParty; surname: string } | undefined {
  const cleaned = segment
    .replace(advertiserTrailingRole, ' ')
    .replace(/[?]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return undefined;

  let surname: string;
  let given = '';
  const comma = cleaned.indexOf(',');
  if (comma >= 0) {
    surname = cleaned.slice(0, comma).trim();
    given = cleaned.slice(comma + 1).trim();
  } else {
    const initialsMatch = trailingInitialsPattern.exec(cleaned);
    if (initialsMatch?.[1] && initialsMatch[2]) {
      surname = initialsMatch[1].trim();
      given = initialsMatch[2].trim();
    } else {
      surname = cleaned;
    }
  }

  // Expand compact initials (`JH` -> `JH` + `J H`) so both `JH` and `J H` / `J.H.` queries match.
  const first = /^[A-Z]{2,4}$/u.test(given)
    ? wordsIndex(given, [...given].join(' '))
    : nameTokens(given).join(' ');
  const last = surnameIndex(surname);
  if (!first && !last) return undefined;
  return { party: { first, last }, surname };
}

/**
 * Parse a runaway `advertiser` cell (`Neethling JH`, `Van Breda JA`,
 * `Van der Merwe, SJ (De Wit DJ qq)`) into one or more searchable parties plus their surnames.
 */
export function parseRunawayAdvertisers(raw: string): {
  parties: ProjectedParty[];
  surnames: string[];
} {
  const trimmed = raw.trim();
  if (!/[\p{L}\p{N}]/u.test(trimmed)) return { parties: [], surnames: [] };
  const parentheticals = [...trimmed.matchAll(/\(([^)]+)\)/gu)].map((match) => match[1] ?? '');
  const primary = trimmed.replace(/\([^)]*\)/gu, ' ').trim();

  const parties: ProjectedParty[] = [];
  const surnames: string[] = [];
  for (const segment of [primary, ...parentheticals]) {
    const parsed = parseOneAdvertiserSegment(segment);
    if (!parsed) continue;
    parties.push(parsed.party);
    if (parsed.surname) surnames.push(parsed.surname);
  }
  return { parties, surnames };
}

/** Format sex code (`M`/`F`) as readable text while preserving any unexpected source value. */
export function formatSex(code: string): string | undefined {
  if (!code) return undefined;
  const upper = code.toUpperCase();
  if (upper === 'M') return 'male';
  if (upper === 'F') return 'female';
  return code;
}

/** Parse an integer count string to a JS integer when exact, otherwise preserve the recorded text. */
export function countValue(raw: string): number | string | undefined {
  if (!raw) return undefined;
  return /^\d+$/u.test(raw) ? Number(raw) : raw;
}

/** Serialize a `GenealogyDate` into a record detail value while preserving any `status` qualifier. */
export function capeDated(
  date: GenealogyDate | undefined,
): GenealogyRecord['details'][string] | undefined {
  if (!date) return undefined;
  const { raw, year, month, day, status } = date;
  return {
    raw,
    ...(year !== undefined && { year }),
    ...(month !== undefined && { month }),
    ...(day !== undefined && { day }),
    ...(status !== undefined && { status }),
  };
}
