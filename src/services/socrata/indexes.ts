/** @fileoverview Every Socrata record source, and the caller-facing entry built from each definition. */
import type { SourceDescriptor } from '../genealogy/records.js';
import { readTerminalYear } from '../genealogy/source-date.js';
import { burialIndexes } from './burial-indexes.js';
import { cataloniaIndexes } from './catalonia-indexes.js';
import { countyIndexes } from './county-indexes.js';
import type { Index } from './index-definition.js';
import { novaScotiaIndexes } from './nova-scotia-indexes.js';
import { cell, type Row } from './socrata-row.js';

const nyc = {
  country: 'US',
  nycVital: true,
  portal: 'data.cityofnewyork.us',
  publisher: 'NYC Department of Records and Information Services',
  parties: [{ role: 'registered person', first: 'first_name', last: 'last_name' }],
  date: 'year',
  year: 'year',
  places: ['county'],
  detail: ['soundex', 'number', 'month', 'day'],
} satisfies Partial<Index>;
const nycPlaces = new Map(
  (
    [
      ['Bronx', 'Bronx County', 'The Bronx'],
      ['Kings', 'Kings County', 'Brooklyn'],
      ['Manhattan', 'New York County'],
      ['Queens', 'Queens County'],
      ['Richmond', 'Richmond County', 'Staten Island'],
    ] as const
  ).flatMap(([county, ...aliases]) =>
    [county, ...aliases].map((name) => [name.toUpperCase(), { name, county }] as const),
  ),
);
const nycAllBoroughs = new Set(['NEW YORK', 'NEW YORK CITY', 'NYC']);
const nycTailPattern = /,\s*(?:NY|NEW YORK|NYC|NEW YORK CITY)\s*$/iu;

export type NycPlaceResolution = { kind: 'county'; county: string } | { kind: 'all_boroughs' };

/**
 * Resolve an NYC borough/county (including `The Bronx` and trailing `, NY`/`New York`/`NYC`) or
 * recognize `New York` / `New York City` / `NYC` as all five boroughs.
 */
export function resolveNycPlace(place: string): NycPlaceResolution | undefined {
  const trimmed = place.trim();
  const stripped = trimmed.replace(nycTailPattern, '').trim();
  const upper = stripped.toUpperCase();
  const direct = nycPlaces.get(upper);
  if (direct) return { kind: 'county', county: direct.county };
  if (nycAllBoroughs.has(upper)) return { kind: 'all_boroughs' };
  return undefined;
}

const nycPlaceValues = [
  'Bronx',
  'Bronx County',
  'Kings',
  'Kings County',
  'Brooklyn',
  'Manhattan',
  'New York County',
  'Queens',
  'Queens County',
  'Richmond',
  'Richmond County',
  'Staten Island',
];
const ct = {
  country: 'US',
  region: ['CT', 'CONNECTICUT'],
  portal: 'data.ct.gov',
  publisher: 'Connecticut State Library and State Vital Records Office',
  placeFilter: 'event town (optional trailing CT or Connecticut)',
};
const suffixYear = (column: string) => `substring(trim(${column}), length(trim(${column})) - 3, 4)`;

export const indexes: Index[] = [
  {
    id: 'va_gravesites',
    observedRows: 8423164,
    country: 'US',
    pageLimit: 1200,
    portal: 'data.va.gov',
    dataset: '3u66-fxug',
    publisher: 'National Cemetery Administration',
    kind: 'burial',
    description:
      'US veteran and family-member gravesites. Event year filters on the decedent’s death date; birth_year_from and birth_year_to filter on the decedent’s birth date.',
    parties: [
      {
        role: 'decedent',
        first: 'd_first_name',
        middle: 'd_mid_name',
        last: 'd_last_name',
        suffix: 'd_suffix',
      },
    ],
    date: 'd_death_date',
    birthDate: 'd_birth_date',
    year: 'substring(d_death_date,7,4)',
    placeFilter: 'cemetery city, state/district/territory (name or USPS code), or city, state',
    places: ['city', 'state'],
    detail: [
      'decedent_id',
      'd_birth_date',
      'cem_name',
      'section_id',
      'row_num',
      'site_num',
      'relationship',
      'rank',
      'branch',
      'war',
      'v_first_name',
      'v_mid_name',
      'v_last_name',
      'v_suffix',
    ],
  },
  {
    id: 'ny_deaths',
    observedRows: 1628499,
    country: 'US',
    pageLimit: 1500,
    portal: 'health.data.ny.gov',
    dataset: 'vafa-pf2s',
    publisher: 'New York State Department of Health',
    kind: 'death',
    description: 'New York State genealogy death index.',
    searchableYears: [1957, 1972],
    parties: [
      { role: 'decedent', first: 'decedent_fn', middle: 'decedent_mn', last: 'decedent_ln' },
    ],
    date: 'dateof_death',
    year: 'data_year',
    numericYear: true,
    places: [],
    detail: ['data_year', 'stfileno', 'decedent_age', 'age_units', 'gender', 'residence_code'],
  },
  {
    ...nyc,
    id: 'nyc_deaths',
    observedRows: 3725986,
    pageLimit: 1500,
    dataset: '797j-9xvg',
    kind: 'death',
    description: 'New York City index to digitized death certificates.',
    searchableYears: [1862, 1948],
    numericYear: true,
    detail: [...nyc.detail, 'age'],
  },
  {
    ...ct,
    id: 'ct_deaths',
    observedRows: 2280965,
    pageLimit: 2000,
    dataset: 'psf6-3vsu',
    kind: 'death',
    description: 'Connecticut statewide death index.',
    catalogueYears: [1897, 2001],
    searchableYears: [1806, 2001],
    parties: [{ role: 'decedent', first: 'firstname', last: 'lastname' }],
    date: 'date',
    year: 'substring(date,1,4)',
    places: ['city'],
    detail: [],
  },
  {
    ...ct,
    id: 'ct_marriages',
    observedRows: 3322380,
    pageLimit: 1700,
    dataset: 'fy7b-hj53',
    kind: 'marriage',
    description: 'Connecticut marriages indexed by either party.',
    catalogueYears: [1897, 2001],
    parties: [
      { role: 'groom', first: 'groom_first_name', last: 'groom_surname' },
      { role: 'bride', first: 'bride_first_name', last: 'bride_surname' },
    ],
    date: 'date',
    year: suffixYear('date'),
    places: ['city_town'],
    detail: [],
    protectedEvent: true,
  },
  {
    ...nyc,
    id: 'nyc_births',
    observedRows: 2614956,
    pageLimit: 1600,
    dataset: '5gq7-rgmv',
    kind: 'birth',
    description: 'New York City index to historical birth certificates.',
    searchableYears: [1855, 1909],
  },
  {
    ...nyc,
    id: 'nyc_marriages',
    observedRows: 5301431,
    pageLimit: 1600,
    dataset: 'j62e-7maa',
    kind: 'marriage',
    description: 'New York City marriage certificate index, one party per row.',
    searchableYears: [1866, 1937],
    protectedEvent: true,
  },
  {
    ...ct,
    id: 'ct_divorces',
    observedRows: 64149,
    pageLimit: 1500,
    dataset: 'nec2-j5qx',
    publisher: 'Connecticut State Library',
    kind: 'divorce',
    description:
      'Connecticut divorce index. Year filters require one unambiguous terminal four-digit divorce year.',
    catalogueYears: [1655, 1953],
    parties: [
      { role: 'husband', first: 'husb_first_name_s', last: 'husband_surname' },
      { role: 'wife', first: 'wife_first_name_s', last: 'wife_former_name' },
    ],
    date: 'date_of_divorce',
    year: suffixYear('date_of_divorce'),
    rowYears: true,
    readDate: (row: Row) => {
      const raw = cell(row, 'date_of_divorce');
      return raw === undefined ? undefined : readTerminalYear(raw);
    },
    places: ['town'],
    detail: ['marriage_date', 'court', 'volume', 'page', 'link', 'notes_location'],
    protectedEvent: true,
  },
  ...countyIndexes,
  ...novaScotiaIndexes,
  ...burialIndexes,
  ...cataloniaIndexes,
];

export function datasetMetadataUrl(index: Index) {
  return `https://${index.portal}/api/views/${index.dataset}.json`;
}
/** The caller-facing coverage entry of a dataset. */
export function sourceDescriptor(index: Index): SourceDescriptor {
  const years = index.catalogueYears ?? index.searchableYears;
  return {
    id: index.id,
    kind: index.kind,
    country: [index.country],
    ...(years && { year_from: years[0], year_to: years[1] }),
    ...(index.searchableYears && {
      searchable_year_from: index.searchableYears[0],
      searchable_year_to: index.searchableYears[1],
    }),
    publisher: index.publisher,
    source_rows: index.observedRows,
    count_date: index.countDate ?? '2026-12-01',
    metadata_url: datasetMetadataUrl(index),
    url: `https://${index.portal}/d/${index.dataset}`,
    access: 'live',
    filters: [
      'first_name',
      'last_name',
      'year_from',
      'year_to',
      ...(index.birthDate || index.age ? ['birth_year_from', 'birth_year_to'] : []),
      ...(index.places.length ? ['place'] : []),
      ...(index.birthPlaces ? ['birth_place'] : []),
      ...(index.nycVital ? ['certificate_number', 'soundex'] : []),
    ],
    ...(index.placeFilter && { place_filter: index.placeFilter }),
    ...(index.nycVital && { place_values: nycPlaceValues }),
    description: index.description,
  };
}
