/**
 * @fileoverview The Public Record Office Victoria series that index people by name, and which of their
 * fields hold the date, place, ship and age.
 * @module services/prov/series
 */
import type { RecordSource, SourceDescriptor } from '../genealogy/records.js';

const publisher = 'Public Record Office Victoria';
const thisYear = new Date().getUTCFullYear();
/** Fields read from a page image carry this prefix. Fields of a whole file carry `description.`. */
const image = 'sams.description.';

export interface Series {
  /** Age at the event, with a field holding the event year alone or a text date starting with it. */
  age?: { field: string; year: string };
  /** Other names the person was known by. */
  alias?: string;
  /** A recorded date of birth. */
  birthDate?: string;
  /** Text dates of the event, best first. A record without one is dated by the span of its volume. */
  dates: readonly string[];
  /** Series numbers, searched together. */
  numbers: readonly number[];
  places: readonly string[];
  role: string;
  ship?: string;
  source: RecordSource;
  /** Set when some batches hold the surname, given names, residence and occupation in numbered fields. */
  unlabeled?: true;
}

type SeriesDefinition = Omit<Series, 'source'> &
  Pick<RecordSource, 'group' | 'historical' | 'pageLimit' | 'sparseBirthYears' | 'window'> & {
    description: string;
    countDate?: string;
    id: string;
    kind: string;
    placeFilter?: string;
    rows: number;
    years: readonly [from: number, to: number];
  };

export const seriesUrl = (number: number | string) =>
  `https://prov.vic.gov.au/archive/VPRS${number}`;

function defineSeries(entry: SeriesDefinition): Series {
  const { age, alias, birthDate, dates, numbers, places, role, ship, unlabeled } = entry;
  const descriptor: SourceDescriptor = {
    id: entry.id,
    kind: entry.kind,
    country: ['AU'],
    year_from: entry.years[0],
    year_to: entry.years[1],
    publisher,
    source_rows: entry.rows,
    count_date: entry.countDate ?? '2026-12-26',
    url: seriesUrl(numbers[0] ?? ''),
    access: 'live',
    filters: [
      'first_name',
      'last_name',
      'year_from',
      'year_to',
      ...(age || birthDate ? ['birth_year_from', 'birth_year_to'] : []),
      ...(places.length ? ['place'] : []),
      ...(ship ? ['ship'] : []),
    ],
    ...(entry.placeFilter && { place_filter: entry.placeFilter }),
    description: entry.description,
  };
  return {
    dates,
    numbers,
    places,
    role,
    ...(age && { age }),
    ...(alias && { alias }),
    ...(birthDate && { birthDate }),
    ...(ship && { ship }),
    ...(unlabeled && { unlabeled }),
    source: {
      descriptor,
      group: entry.group,
      window: entry.window,
      historical: entry.historical,
      pageLimit: entry.pageLimit,
      region: ['VICTORIA', 'VIC'],
      sparseBirthYears: entry.sparseBirthYears,
    },
  };
}

export const allSeries: readonly Series[] = [
  defineSeries({
    id: 'vic_criminal_trials',
    kind: 'court case',
    group: 'court',
    window: 'lifetime',
    historical: true,
    pageLimit: 2000,
    numbers: [30],
    rows: 63410,
    countDate: '2027-01-01',
    years: [1840, 1977],
    description:
      'Criminal trial briefs of Victoria, including County and Supreme Court cases. Coverage includes files indexed only by number. Names and aliases describe the accused and do not establish guilt.',
    role: 'accused',
    dates: [],
    places: [],
  }),
  defineSeries({
    id: 'vic_probate',
    kind: 'probate',
    group: 'probate',
    window: 'estate',
    pageLimit: 1000,
    numbers: [28, 7591, 17379, 7592, 7933],
    rows: 2637944,
    years: [1841, thisYear],
    description:
      'Wills, probate files and administration files of the Supreme Court of Victoria, by the name of the person who died. One estate can have a will and a probate file, returned as separate records. A year filter matches the grant or the death. Grants use the registry’s codes, such as P (probate), A (administration) and AWA (administration with the will annexed).',
    role: 'deceased',
    alias: 'description.alternate_name',
    dates: [],
    places: ['description.residence'],
    placeFilter: 'whole words of the residence, usually a suburb or town',
    unlabeled: true,
  }),
  defineSeries({
    id: 'vic_inquests',
    kind: 'inquest',
    group: 'death',
    window: 'death',
    pageLimit: 1000,
    numbers: [24, 10010],
    rows: 331625,
    years: [1840, 1986],
    description:
      'Coroners’ inquest files of Victoria from 1840 to the 1980s, with the cause of death and place of hearing, and the coroner’s body cards from the late 1950s on, which give a name and year only.',
    role: 'deceased',
    alias: 'description.alternate_name',
    dates: [],
    places: ['description.location_of_hearing'],
    placeFilter: 'whole words of the place of hearing',
  }),
  defineSeries({
    id: 'vic_arrivals',
    kind: 'passenger arrival',
    group: 'migration',
    window: 'lifetime',
    pageLimit: 1100,
    numbers: [947],
    rows: 1619601,
    years: [1852, 1923],
    description:
      'Unassisted passengers arriving in Victoria from overseas, 1852–1923, with ship, month and usually age. Many entries give only an initial or a title such as MRS.',
    role: 'passenger',
    dates: [`${image}date_of_arrival`],
    age: { field: `${image}age`, year: `${image}arrival_year` },
    places: [],
    ship: `${image}ship_name`,
  }),
  defineSeries({
    id: 'vic_assisted_immigrants',
    kind: 'passenger arrival',
    group: 'migration',
    window: 'lifetime',
    pageLimit: 1300,
    numbers: [14],
    rows: 173188,
    years: [1839, 1871],
    description:
      'Assisted British immigrants arriving in Victoria, 1839–1871, with full given names, age, ship and month.',
    role: 'immigrant',
    dates: [`${image}arrival_date`],
    age: { field: `${image}age`, year: `${image}arrival_date` },
    places: [],
    ship: `${image}ship`,
  }),
  defineSeries({
    id: 'vic_departures',
    kind: 'passenger departure',
    group: 'migration',
    window: 'lifetime',
    pageLimit: 1200,
    numbers: [948],
    rows: 1667463,
    years: [1852, 1923],
    description:
      'Passengers leaving Victoria for other Australian colonies and states, New Zealand, the UK and other foreign ports, 1852–1923, with ship, destination, month and usually age. Many entries give only an initial or a title such as MRS.',
    role: 'passenger',
    dates: [`${image}date_of_departure`],
    age: { field: `${image}age`, year: `${image}departure_year` },
    places: [],
    ship: `${image}ship_name`,
  }),
  defineSeries({
    id: 'vic_prisoners',
    kind: 'prison register',
    group: 'court',
    window: 'lifetime',
    historical: true,
    pageLimit: 1200,
    numbers: [515, 516],
    rows: 51184,
    years: [1850, 1948],
    description:
      'Central registers of male prisoners from 1850 to the 1940s and female prisoners to the 1920s, with aliases and a link to the register page. Men are dated by the years their volume covers. Women have a conviction date, birth year, birthplace, occupation and offence.',
    role: 'prisoner',
    alias: `${image}alternate_name`,
    dates: [`${image}date_of_first_conviction`],
    birthDate: `${image}date_of_birth`,
    sparseBirthYears: true,
    places: [],
  }),
  defineSeries({
    id: 'vic_wards',
    kind: 'ward register',
    group: 'other',
    window: 'lifetime',
    historical: true,
    pageLimit: 1100,
    numbers: [4527],
    rows: 55593,
    years: [1864, 1923],
    description:
      'Children made wards of the state in Victoria, 1864–1923, with date of birth and usually the date, court and cause of commitment. Entries without a commitment date are dated by the years their volume covers.',
    role: 'ward',
    dates: [`${image}date_of_commitment`],
    birthDate: `${image}date_of_birth`,
    places: [`${image}committing_bench`, `${image}native_place`],
    placeFilter: 'whole words of the committing court or the birthplace',
  }),
  defineSeries({
    id: 'vic_teachers',
    kind: 'teacher record',
    group: 'other',
    window: 'lifetime',
    historical: true,
    pageLimit: 1400,
    numbers: [13579],
    rows: 49277,
    years: [1863, 1959],
    description:
      'Service records of teachers in Victoria’s state schools, by year of registration from 1863 to the 1950s, with a link to the page.',
    role: 'teacher',
    alias: `${image}alternate_name`,
    dates: [`${image}date_of_registration`],
    places: [],
  }),
];
