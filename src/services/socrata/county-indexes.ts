/**
 * @fileoverview The Connecticut State Library index and the Santa Clara and Macoupin county indexes.
 * @module services/socrata/county-indexes
 */

import { type DateReading, readDate } from '../genealogy/source-date.js';
import type { Index } from './index-definition.js';
import { calendarDay, cell, type Row } from './socrata-row.js';

const read = (column: string, reading: DateReading) => (row: Row) => {
  const raw = cell(row, column);
  return raw === undefined ? undefined : readDate(raw, reading);
};

/** Whole years in NYC, state and inquest ages such as `62`, `18 m`, `1y3m12 d` or `62yr 5mo 18days`. */
export function yearsOfAge(text: string | undefined) {
  return parseAge(text, false);
}

function parseAge(text: string | undefined, inquest: boolean) {
  if (!text) return;
  const age = text.trim().replace(/^(?:abt\.?|about)\s*/iu, '');
  if (/^\d{1,3}$/u.test(age)) return Number(age) <= 120 ? Number(age) : undefined;
  /**
   * Consume all components in descending order. A leading number alone would accept “1da y”,
   * a range or a fraction, and the m in “min” must not be read as months.
   */
  const part =
    /(\d{1,3})\s*(years?|yrs?|y|minutes?|mins?|months?|mons?|mos?|m|weeks?|wks?|w|days?|d|hours?|hrs?|h)\.?,?\s*/iuy;
  let years = 0;
  let days = 0;
  let previous = -1;
  let explicitYears = false;
  while (part.lastIndex < age.length) {
    const start = part.lastIndex;
    const match = part.exec(age);
    const unit = match?.[2]?.toLowerCase();
    const rank = !unit ? -1 : unit.startsWith('mi') ? 5 : 'ymwdh'.indexOf(unit[0] ?? '');
    if (rank <= previous) {
      // Inquests can leave smaller units blank. Retain complete units before the damaged ending.
      if (
        !inquest ||
        !explicitYears ||
        /[/⁄¼½¾–—]|-\s*\d|\b(?:or|to)\b|\d\s*(?:y|[.,]\d)/iu.test(age.slice(start))
      )
        return;
      break;
    }
    previous = rank;
    const amount = Number(match?.[1]);
    if (rank === 0) {
      explicitYears = true;
      years = amount;
    }
    if (rank === 1) years += Math.floor(amount / 12);
    if (rank === 2) days += amount * 7;
    if (rank === 3) days += amount;
  }
  if (previous < 0 || Math.floor(days / 365) !== Math.floor(days / 366)) return;
  years += Math.floor(days / 365);
  return years <= 120 ? years : undefined;
}

const collectionName = (row: Row) => {
  const collection = row.collection;
  return typeof collection === 'object' ? (collection.description ?? '') : (collection ?? '');
};
const paupers = 'Connecticut Paupers';
const militaryPhotographs = 'Military Service Personnel Photograph';

const santaClara = {
  country: 'US',
  region: ['CA', 'CALIFORNIA', 'SANTA CLARA', 'SANTA CLARA COUNTY'],
  portal: 'data.sccgov.org',
  publisher: 'County of Santa Clara Archives',
  countDate: '2026-12-26',
  rowYears: true,
  places: [],
} satisfies Partial<Index>;

/** Guardianships and claims name minors, and an undated or later one can name a person still living. */
function mayNameLivingWard(row: Row, cutoff: number) {
  if (cell(row, 'death_date')) return false;
  const comments = cell(row, 'comments') ?? '';
  const filed = readDate(cell(row, 'probate_date') ?? '', { years: [1850, 1977] }).years?.[1];
  const mentioned = (comments.match(/\d+/gu) ?? [])
    .map(Number)
    .filter((year) => year >= 1850 && year <= 1977);
  const year = filed ?? (mentioned.length ? Math.max(...mentioned) : undefined);
  return year === undefined
    ? /minor|guardian|child|incompetent|conservator/iu.test(comments)
    : year > cutoff;
}

const macoupin = {
  country: 'US',
  region: ['IL', 'ILLINOIS', 'MACOUPIN', 'MACOUPIN COUNTY'],
  portal: 'data.macoupincountyil.gov',
  publisher: 'Macoupin County Clerk',
  countDate: '2026-12-26',
  rowYears: true,
  places: [],
} satisfies Partial<Index>;

export const countyIndexes: Index[] = [
  {
    id: 'ct_library_index',
    country: 'US',
    region: ['CT', 'CONNECTICUT'],
    portal: 'data.ct.gov',
    dataset: '39bx-yey8',
    publisher: 'Connecticut State Library',
    countDate: '2026-12-26',
    observedRows: 137463,
    pageLimit: 1100,
    kind: 'archival index',
    group: 'other',
    window: 'lifetime',
    catalogueYears: [1631, 1953],
    description:
      'Seventeen Connecticut State Library indexes, among them the Trumbull Papers, the Connecticut Courant 1764–1799, First World War veterans, paupers 1844–1907, the 1917 nurses census, Wethersfield prison, inquests, conservators and guardians, and African American and Native American court cases. First World War veterans, Fitch’s Home and military photographs have no dates. Divorces are in ct_divorces.',
    // One collection is loaded twice under two spellings of its name.
    fixedFilter:
      "collection.url not like '%DivorcesIndex' AND collection.description != 'Conservators & Guardians 1699-1900'",
    parties: [{ role: 'named person', first: 'given_name', last: 'surname', wholeWords: true }],
    date: 'date',
    dateColumns: ['collection'],
    rowYears: true,
    readDate: (row) => {
      const raw = cell(row, 'date');
      if (raw === undefined) return;
      // A bare number in the pauper rows is a record number.
      return collectionName(row).startsWith(paupers) && !raw.includes('-')
        ? { date: { raw } }
        : readDate(raw, { years: [1600, 1953] });
    },
    // Portraits of service members up to 1953, some of whom may be living.
    withholdRow: (row) => collectionName(row).startsWith(militaryPhotographs),
    places: ['location'],
    placeMatch: 'words',
    placeFilter: 'whole words of the recorded place, usually a Connecticut town',
    detail: ['collection', ['record_type', 'collection_type'], ['loc', 'citation'], 'notes'],
  },
  {
    ...santaClara,
    id: 'santa_clara_inquests',
    dataset: 'ii27-4a36',
    observedRows: 14308,
    pageLimit: 1400,
    kind: 'inquest',
    window: 'death',
    catalogueYears: [1891, 1949],
    description:
      'Coroner inquests in Santa Clara County, California, from 1891 to the 1940s, with birthplace and age.',
    parties: [{ role: 'decedent', first: 'first_name', last: 'last_name', wholeWords: true }],
    date: 'date_of_death',
    readDate: read('date_of_death', { years: [1880, 1949] }),
    age: {
      read: (row) => parseAge(cell(row, 'age'), true),
      year: (row) => readDate(cell(row, 'date_of_death') ?? '', { years: [1880, 1949] }).date.year,
    },
    birthPlaces: ['birth_place'],
    detail: [
      'age',
      ['birth_place', 'birthplace'],
      ['volume_and_page', 'register_volume_and_page'],
      ['addendum_page', 'notes'],
    ],
  },
  {
    ...santaClara,
    id: 'santa_clara_naturalizations',
    dataset: 'rvrb-h2ce',
    observedRows: 8025,
    pageLimit: 1500,
    kind: 'naturalization',
    group: 'migration',
    window: 'lifetime',
    catalogueYears: [1850, 1934],
    description:
      'People naturalized in Santa Clara County, California, courts, 1850–1934, with former nationality.',
    parties: [
      { role: 'naturalized person', first: 'first_name', last: 'last_name', wholeWords: true },
    ],
    date: 'date_of_admission',
    readDate: read('date_of_admission', { years: [1850, 1934] }),
    detail: ['nationality', 'court', 'book', 'page'],
  },
  {
    ...santaClara,
    id: 'santa_clara_probate',
    dataset: 'rh64-rgza',
    observedRows: 7536,
    pageLimit: 1000,
    kind: 'probate',
    window: 'estate',
    catalogueYears: [1850, 1970],
    description:
      'Santa Clara County, California, probate cases, most filed 1850–1908. Names match the decedent, minor or guardian the entry is filed under. Comments often list children with their ages and guardians.',
    parties: [{ role: 'named in case', first: 'first', last: 'last', wholeWords: true }],
    date: 'probate_date',
    readDate: read('probate_date', { years: [1850, 1977] }),
    withholdRow: mayNameLivingWard,
    detail: [
      ['death_date', 'date_of_death'],
      'folder',
      ['case', 'case_number'],
      'box',
      'register',
      'comments',
      'accession',
      ['collection_name', 'collection'],
    ],
  },
  {
    ...santaClara,
    id: 'santa_clara_wills',
    dataset: 'dtne-79j8',
    observedRows: 9565,
    pageLimit: 1900,
    kind: 'will',
    // The date is the will's own, which can be decades before the death.
    window: 'lifetime',
    catalogueYears: [1900, 1980],
    description:
      'Wills filed with the Santa Clara County, California, clerk, dated from the early 1900s to the 1970s, most after 1940. The date is when the will was written.',
    parties: [{ role: 'testator', first: 'given_name', last: 'surname', wholeWords: true }],
    date: 'date',
    readDate: read('date', { years: [1870, 1989], century: 1900 }),
    detail: ['notes'],
  },
  {
    ...macoupin,
    id: 'macoupin_births',
    dataset: '8xkn-tmau',
    observedRows: 11975,
    pageLimit: 1800,
    kind: 'birth',
    catalogueYears: [1857, 1915],
    description: 'Macoupin County, Illinois, birth index, 1857–1915, most from 1877.',
    parties: [{ role: 'child', name: 'name' }],
    date: 'birthdate',
    readDate: (row) => {
      const raw = cell(row, 'birthdate');
      return raw === undefined ? undefined : readDate(calendarDay(raw), { years: [1857, 1915] });
    },
    protectedEvent: true,
    detail: ['gender'],
  },
  {
    ...macoupin,
    id: 'macoupin_marriages',
    dataset: 'j5tt-hfna',
    observedRows: 22166,
    pageLimit: 1700,
    kind: 'marriage',
    catalogueYears: [1829, 1915],
    description: 'Macoupin County, Illinois, marriage index, 1829–1915.',
    parties: [
      { role: 'groom', name: 'groom_name' },
      { role: 'bride', name: 'bride_name' },
    ],
    date: 'date_of_marriage',
    readDate: read('date_of_marriage', { years: [1829, 1915] }),
    protectedEvent: true,
    detail: [],
  },
  {
    ...macoupin,
    id: 'macoupin_deaths',
    dataset: 'xu33-ytc2',
    observedRows: 9080,
    pageLimit: 1900,
    kind: 'death',
    catalogueYears: [1877, 1915],
    description: 'Macoupin County, Illinois, death index, 1877–1915.',
    parties: [{ role: 'decedent', name: 'name' }],
    date: 'date_of_death',
    readDate: read('date_of_death', { years: [1877, 1915] }),
    detail: [],
  },
];
