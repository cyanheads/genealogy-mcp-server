/**
 * @fileoverview City burial registers of Calgary, Winnipeg and Canberra, and ACT vital indexes.
 * @module services/socrata/burial-indexes
 */

import { type ReadDate, readColumnDate, readDate } from '../genealogy/source-date.js';
import type { Index } from './index-definition.js';
import { calendarDay, cell, type Row } from './socrata-row.js';

const wholeYears = (value: string | undefined) =>
  value !== undefined && /^\d{1,3}$/u.test(value) && Number(value) <= 120
    ? Number(value)
    : undefined;

/** The first recorded date of several calendar columns, marked when it is not the burial date. */
const burialDate =
  (years: readonly [number, number]) =>
  (row: Row): ReadDate | undefined => {
    const burial = cell(row, 'date_of_burial');
    const raw = burial ?? cell(row, 'date_of_death');
    if (raw === undefined) return;
    const read = readDate(calendarDay(raw), { years });
    return burial
      ? read
      : { ...read, date: { ...read.date, status: 'date of death, no burial date recorded' } };
  };
/** A plot with no date can be reserved by a living person, so a register leaves such rows out. */
const datedRows = 'coalesce(date_of_burial,date_of_death) is not null';
const latestYear = new Date().getUTCFullYear() + 1;

/** The year of a Calgary interment, or undefined for one outside the register's span. */
const intermentYear = (row: Row) => {
  const year = Number(cell(row, 'interment_year')?.slice(0, 4));
  return year >= 1882 && year <= latestYear ? year : undefined;
};

/** Calgary writes `1939  OTHERS FOR THIS PLOT` for a shared section, and names split by `<br>` otherwise. */
const plotNames = (value: string) =>
  value.includes('<br>')
    ? value
        .split('<br>')
        .map((name) => name.trim())
        .filter(Boolean)
    : value.trim();

/** SoQL for a text column holding a whole number of up to three digits, null for anything else. */
const numberIn = (column: string) => {
  const digit = (n: number) => `substring(${column},${n},1) between '0' and '9'`;
  return `case(length(${column}) between 1 and 3 AND ${digit(1)} AND (length(${column}) < 2 OR ${digit(2)}) AND (length(${column}) < 3 OR ${digit(3)}), ${column}::number)`;
};

const act = {
  country: 'AU',
  region: ['ACT', 'AUSTRALIAN CAPITAL TERRITORY', 'CANBERRA'],
  portal: 'www.data.act.gov.au',
  countDate: '2026-12-26',
} satisfies Partial<Index>;

export const burialIndexes: Index[] = [
  {
    id: 'calgary_burials',
    country: 'CA',
    region: ['CALGARY', 'AB', 'ALBERTA'],
    portal: 'data.calgary.ca',
    dataset: 'tcwg-fcae',
    publisher: 'City of Calgary',
    countDate: '2026-12-26',
    observedRows: 152694,
    pageLimit: 1400,
    kind: 'burial',
    description:
      'Burials in Calgary’s city cemeteries from the 1880s to now, dated by month. Each row names the others in the plot. About 90,000 rows state an age. Plots recorded without a year are left out.',
    // A plot with no year can be reserved by a living person.
    fixedFilter: 'interment_year is not null',
    parties: [
      {
        role: 'decedent',
        first: 'first_name',
        middle: 'middle_name',
        last: 'last_name',
        wholeWords: true,
      },
    ],
    date: 'date_of_burial',
    dateColumns: ['interment_year', 'month'],
    // Some years run into the month (`199908`), and their dates into the day and a sequence number.
    year: 'substring(interment_year,1,4)',
    firstYear: 1882,
    readDate: (row) => {
      const raw = cell(row, 'date_of_burial');
      if (raw === undefined) return;
      const year = intermentYear(row);
      if (year === undefined) return { date: { raw } };
      const { month } = readColumnDate(String(year), {
        yearOnly: true,
        month: cell(row, 'month'),
      });
      return { date: { raw, year, ...(month && { month }) }, years: [year, year] };
    },
    age: {
      read: (row) => wholeYears(cell(row, 'deceased_age')),
      year: intermentYear,
      sql: {
        age: numberIn('deceased_age'),
        year: "case(substring(interment_year,1,1) between '1' and '2' AND length(interment_year) >= 4, substring(interment_year,1,4)::number)",
      },
    },
    // Two rows in five state no age.
    sparseBirthYears: true,
    places: ['cemetery_name'],
    placeMatch: 'words',
    placeFilter: 'whole words of the cemetery name, such as Queens Park',
    detail: [
      ['cemetery_name', 'cemetery'],
      'section',
      'block',
      'lot',
      ['deceased_age', 'age'],
      ['interments_plot', 'others_in_plot', plotNames],
    ],
  },
  {
    id: 'winnipeg_burials',
    country: 'CA',
    region: ['WINNIPEG', 'MB', 'MANITOBA'],
    portal: 'data.winnipeg.ca',
    dataset: 'iibp-28fx',
    publisher: 'City of Winnipeg',
    countDate: '2026-12-26',
    observedRows: 131305,
    pageLimit: 1400,
    kind: 'burial',
    description:
      'Burials in Winnipeg’s Brookside, St. Vital and Transcona cemeteries from 1878 to now. About 43,500 rows state an age. Plots recorded without a burial or death date are left out.',
    fixedFilter: datedRows,
    parties: [
      {
        role: 'decedent',
        first: 'first_name',
        middle: 'middle_name',
        last: 'last_name',
        wholeWords: true,
      },
    ],
    date: 'date_of_burial',
    dateColumns: ['date_of_death'],
    year: 'date_extract_y(coalesce(date_of_burial,date_of_death))',
    numericYear: true,
    firstYear: 1878,
    readDate: burialDate([1878, latestYear]),
    age: {
      read: (row) => wholeYears(cell(row, 'age')),
      year: (row) =>
        readDate(cell(row, 'date_of_death') ?? cell(row, 'date_of_burial') ?? '', {
          years: [1871, latestYear],
        }).date.year,
      sql: {
        age: 'case(age between 0 and 120, age)',
        year: 'case(date_extract_y(coalesce(date_of_death,date_of_burial)) >= 1871, date_extract_y(coalesce(date_of_death,date_of_burial)))',
      },
    },
    // Two rows in three state no age.
    sparseBirthYears: true,
    places: ['cemetery'],
    placeMatch: 'words',
    placeFilter: 'whole words of the cemetery name, such as Brookside',
    detail: [
      'maiden_name',
      ['age', 'age', (value) => (wholeYears(value) === undefined ? undefined : value)],
      ['date_of_death', 'date_of_death', calendarDay],
      ['date_of_burial', 'date_of_burial', calendarDay],
      'cemetery',
      ['section_lot_grave', 'plot'],
      'burial_order',
    ],
  },
  {
    ...act,
    id: 'canberra_burials',
    dataset: 'fpmx-xbzt',
    publisher: 'Canberra Memorial Parks',
    observedRows: 33232,
    pageLimit: 1400,
    kind: 'burial',
    description:
      'Burials at the Gungahlin, Woden and Hall cemeteries and the Woden Mausoleum in Canberra, 1913–2024. Plots recorded without a burial or death date are left out.',
    fixedFilter: datedRows,
    catalogueYears: [1913, 2024],
    parties: [
      {
        role: 'decedent',
        first: 'name_of_deceased',
        last: 'surname_of_deceased',
        wholeWords: true,
      },
    ],
    date: 'date_of_burial',
    dateColumns: ['date_of_death'],
    year: 'date_extract_y(coalesce(date_of_burial,date_of_death))',
    numericYear: true,
    readDate: burialDate([1901, latestYear]),
    places: ['cemetery'],
    placeMatch: 'words',
    placeFilter: 'whole words of the cemetery name, such as Woden',
    detail: [
      ['date_of_death', 'date_of_death', calendarDay],
      ['date_of_burial', 'date_of_burial', calendarDay],
      'cemetery',
      ['allotment_number', 'plot'],
    ],
  },
  {
    ...act,
    id: 'act_marriages',
    dataset: 'uzaz-dbkr',
    publisher: 'Access Canberra',
    countDate: '2027-01-01',
    observedRows: 2453,
    pageLimit: 2000,
    kind: 'marriage',
    description:
      'Australian Capital Territory historic marriage index. Search either spouse by name.',
    catalogueYears: [1930, 1951],
    parties: [
      { role: 'spouse', first: 'party_1_given_names', last: 'party_1_surname' },
      { role: 'spouse', first: 'party_2_given_names', last: 'party_2_surname' },
    ],
    date: 'date_of_marriage',
    year: 'date_extract_y(date_of_marriage)',
    numericYear: true,
    firstYear: 1930,
    protectedEvent: true,
    readDate: (row) => {
      const raw = cell(row, 'date_of_marriage');
      return raw ? readDate(calendarDay(raw), { years: [1930, latestYear] }) : undefined;
    },
    places: [],
    detail: ['registration_number'],
  },
  {
    ...act,
    id: 'act_deaths',
    dataset: 'sepa-djsm',
    publisher: 'Access Canberra',
    observedRows: 35004,
    pageLimit: 1600,
    kind: 'death',
    description:
      'Australian Capital Territory historic death index from 1930, covering deaths registered more than 30 years ago. About 13,500 rows name the parents.',
    catalogueYears: [1930, 1996],
    parties: [{ role: 'decedent', first: 'given_names', last: 'surname' }],
    relatives: [
      { role: 'father', first: 'father_given_names', last: 'father_surname' },
      { role: 'mother', first: 'mother_given_names', last: 'mother_surname' },
    ],
    date: 'date_of_death',
    year: 'date_extract_y(date_of_death)',
    numericYear: true,
    readDate: (row) => {
      const raw = cell(row, 'date_of_death');
      return raw === undefined
        ? undefined
        : readDate(calendarDay(raw), { years: [1930, latestYear] });
    },
    places: [],
    detail: [['reg_no', 'registration_number']],
  },
];
