/**
 * @fileoverview Nova Scotia births, marriages and deaths from the provincial archives' vital statistics.
 * @module services/socrata/nova-scotia-indexes
 */

import { readDate, readDateParts } from '../genealogy/source-date.js';
import type { Index } from './index-definition.js';
import { cell, type Row } from './socrata-row.js';

const datePart = (years: readonly [number, number]) => (row: Row) =>
  readDateParts([cell(row, 'year'), cell(row, 'month'), cell(row, 'day')], years);

const novaScotia = {
  country: 'CA',
  region: ['NS', 'NOVA SCOTIA'],
  portal: 'data.novascotia.ca',
  publisher: 'Nova Scotia Archives',
  countDate: '2026-12-26',
  date: 'year',
  dateColumns: ['month', 'day'],
  year: 'year',
  numericYear: true,
  places: ['place', 'county'],
  placeMatch: 'words',
  placeVariants: (place: string) => {
    const county = place.replace(/ (?:county|co\.?)$/iu, '');
    return county === place ? [] : [county];
  },
  placeFilter: 'whole words of the community or county, such as Halifax or New Glasgow, Pictou',
} satisfies Partial<Index>;
const register = (number: string) =>
  [
    ['regyear', 'register_year'],
    ['regbook', 'register_book'],
    ['regpage', 'register_page'],
    [number, 'register_number'],
  ] as const;

export const novaScotiaIndexes: Index[] = [
  {
    id: 'ns_acadian_parish',
    country: novaScotia.country,
    region: novaScotia.region,
    portal: novaScotia.portal,
    publisher: novaScotia.publisher,
    dataset: 'szq9-zgre',
    countDate: '2027-01-01',
    observedRows: 3551,
    pageLimit: 1200,
    kind: 'parish register',
    group: 'other',
    window: 'lifetime',
    description:
      'Baptisms, marriages and burials at St. Jean-Baptiste, Annapolis Royal. Search a principal, spouse or parent by name. Years refer to the register date.',
    catalogueYears: [1702, 1755],
    parties: [
      { name: 'acname', role: 'principal' },
      { name: 'acbaptism', role: 'child' },
      { name: 'acgroom', role: 'groom' },
      { name: 'acburial', role: 'decedent' },
      { name: 'acfather', role: 'father' },
      { name: 'acmother', role: 'mother' },
      { name: 'acbride', role: 'bride' },
      { name: 'acbfather', role: 'father of bride' },
      { name: 'acbmother', role: 'mother of bride' },
    ],
    date: 'acregdate',
    rowYears: true,
    readDate: (row) => {
      const raw = cell(row, 'acregdate');
      return raw ? readDate(raw, { years: [1702, 1755] }) : undefined;
    },
    places: [],
    detail: [
      'id',
      'acregbook',
      'acregpage',
      'acreginsert',
      'acevent',
      'acregdatefr',
      'acdate',
      'acofficial',
      'acname',
      'acbaptism',
      'acgroom',
      'acburial',
      'acnote',
      'acfnote',
      'acmnote',
      'acbnote',
      'acbfnote',
      'acbmnote',
      ...[1, 2, 3, 4, 5, 6].flatMap((i) => [`acname${i}`, `acnote${i}`]),
    ],
  },
  {
    ...novaScotia,
    id: 'ns_births',
    dataset: 'hr8e-zhmr',
    observedRows: 460532,
    pageLimit: 1400,
    kind: 'birth',
    catalogueYears: [1823, 1938],
    description:
      'Nova Scotia birth registrations, 1864–1877 and 1908–1924, with delayed registrations of births from 1823. Names match the child. About 61,000 rows name the parents.',
    parties: [{ role: 'child', first: 'firstname', last: 'lastname' }],
    relatives: [
      { role: 'father', first: 'father_first_name', last: 'father_last_name' },
      { role: 'mother', first: 'mother_first_name', last: 'mother_maiden_name' },
    ],
    readDate: datePart([1818, 1944]),
    firstYear: 1818,
    protectedEvent: true,
    detail: [
      ...register('regnum'),
      'gender',
      ['note_', 'note'],
      'twin',
      ['alive', 'born_alive'],
      ['married_status', 'parents_married'],
      ['age_father', 'father_age'],
      ['birth_father', 'father_birthplace'],
      ['residence_father', 'father_residence'],
      ['race_father', 'father_origin'],
      ['occupation_father', 'father_occupation'],
      ['business_father', 'father_industry'],
      ['age_mother', 'mother_age'],
      ['birth_mother', 'mother_birthplace'],
      ['residence_mother', 'mother_residence'],
      ['race_mother', 'mother_origin'],
      ['occupation_mother', 'mother_occupation'],
      ['number_living', 'mother_children_living'],
      ['number_dead', 'mother_children_dead'],
      ['number_still_born', 'mother_children_stillborn'],
      ['circumstances', 'delayed_registration_evidence'],
      ['date_application', 'delayed_registration_date'],
    ],
  },
  {
    ...novaScotia,
    id: 'ns_marriages',
    dataset: 'nvp4-84se',
    observedRows: 302088,
    pageLimit: 1100,
    kind: 'marriage',
    catalogueYears: [1763, 1954],
    description:
      'Nova Scotia marriage bonds, 1763–1864, and marriage registrations, 1864–1949. Names match the groom or the bride. About 18,500 rows name both sets of parents.',
    parties: [
      { role: 'groom', first: 'groomfirstname', last: 'groomlastname' },
      { role: 'bride', first: 'bridefirstname', last: 'bridelastname' },
    ],
    relatives: [
      { role: 'groom’s father', first: 'groom_father_first_name', last: 'groom_father_last_name' },
      { role: 'groom’s mother', first: 'groom_mother_first_name', last: 'groom_mother_last_name' },
      { role: 'bride’s father', first: 'bride_father_first_name', last: 'bride_father_last_name' },
      { role: 'bride’s mother', first: 'bride_mother_first_name', last: 'bride_mother_last_name' },
      { role: 'witness', name: 'witness_1' },
      { role: 'witness', name: 'witness_2' },
    ],
    readDate: datePart([1763, 1954]),
    firstYear: 1763,
    protectedEvent: true,
    detail: [
      ...register('regnumber'),
      ...(['groom', 'bride'] as const).flatMap((side) => [
        `${side}_age`,
        [`${side}_status`, `${side}_marital_status`] as const,
        [`${side}_birth`, `${side}_birthplace`] as const,
        `${side}_residence`,
        `${side}_occupation`,
        `${side}_industry`,
        `${side}_denomination`,
        `${side}_citizenship`,
        [`${side}_race`, `${side}_origin`] as const,
        [`${side}_father_birth`, `${side}_father_birthplace`] as const,
        [`${side}_mother_birth`, `${side}_mother_birthplace`] as const,
      ]),
      ['address', 'marriage_venue'],
      ['denomination', 'marriage_denomination'],
      'clergy',
      'license',
      'notes',
    ],
  },
  {
    ...novaScotia,
    id: 'ns_deaths',
    dataset: '77h9-je62',
    observedRows: 520936,
    pageLimit: 900,
    kind: 'death',
    catalogueYears: [1862, 1974],
    description:
      'Nova Scotia death registrations, 1864–1877 and 1908–1974, with City of Halifax deaths, 1890–1908. The rows for 1970 and 1971 add parents, spouse, birthplace, burial place and cause of death.',
    parties: [{ role: 'decedent', first: 'firstname', last: 'lastname' }],
    relatives: [
      { role: 'father', first: 'father_first_name', last: 'father_last_name' },
      { role: 'mother', first: 'mother_first_name', last: 'mother_maiden_name' },
    ],
    readDate: datePart([1862, 1974]),
    age: {
      read: (row) => {
        const age = Number(cell(row, 'age_years') ?? Number.NaN);
        return age >= 0 && age <= 120 ? age : undefined;
      },
      year: (row) => Number(cell(row, 'year')) || undefined,
      sql: { age: 'age_years', year: 'year' },
    },
    // One row in twenty states an age.
    sparseBirthYears: true,
    detail: [
      ...register('regnumber'),
      'gender',
      'age_years',
      'age_months',
      'age_days',
      'birth_year',
      'birth_month',
      'birth_day',
      ['birth_place', 'birthplace'],
      ['married_status', 'marital_status'],
      'spouse',
      'occupation',
      'industry',
      'citizenship',
      ['race', 'origin'],
      ['birth_father', 'father_birthplace'],
      ['birth_mother', 'mother_birthplace'],
      'hospital',
      'burial_place',
      'burial_date',
      ['cause_1a', 'cause_of_death'],
      ['cause_1b', 'cause_of_death_due_to'],
      ['cause_1c', 'cause_of_death_due_to_underlying'],
      ['cause2', 'contributing_conditions'],
      'note',
    ],
  },
];
