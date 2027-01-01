/**
 * @fileoverview New York State death index after the Socrata series ends.
 * @module services/mirror/new-york/deaths
 */
import { birthYearRange, yearRangeText } from '../../genealogy/record-page.js';
import type { SourceDescriptor } from '../../genealogy/records.js';
import { yearsOfAge } from '../../socrata/county-indexes.js';
import type { MirrorFile } from '../mirror-sources.js';
import { surnameIndex } from '../name-tokens.js';
import { parseNaraArrivalDate } from '../nara/code-tables.js';
import { present, rowReader, wordsIndex } from '../row-reader.js';

const item = 'New_York_State_Death_Index_-_collected_data_files_-_1880-2017';
const prefix = 'Reclaim_The_Records_-_New_York_State_Death_Index_-_';

/** Public Domain Mark collection, limited to years absent from the two earlier state indexes. */
export const nyDeathSource: SourceDescriptor = {
  id: 'ny_deaths_post1972',
  kind: 'death',
  country: ['US'],
  access: 'mirror',
  year_from: 1973,
  year_to: 2017,
  source_rows: 4323549,
  count_date: '2027-01-01',
  publisher: 'New York State Department of Health; Reclaim The Records',
  url: `https://archive.org/details/${item}`,
  filters: ['first_name', 'last_name', 'year_from', 'year_to', 'birth_year_from', 'birth_year_to'],
  description:
    'New York State death index, 1973–2017. Birth years are estimated from recorded ages. County, registration district and residence are codes, not place names.',
};

/** All selected yearly files have the same ordered header. */
export const nyDeathLayoutSignature =
  '8a688c0b6bbbb55afc23b2f0a3700a7f2ae1ef2d74f2e0905ff54c5c2960c51b';
/** The 2017 file uses single-byte accented letters. */
export const nyDeathDialect = { encoding: 'windows-1252' } as const;
/** Enumerating the reviewed root members also excludes Apple resource forks. */
export const nyDeathFile: MirrorFile = {
  source: nyDeathSource.id,
  item,
  name: `${prefix}collected_data_files_1880-2017.zip`,
  layout: 'ny_deaths_post1972',
  date: '2025-12-03',
  bytes: 240064837,
  md5: '2f125df17c54c2cae1bec121769b55e1',
  members: Array.from({ length: 45 }, (_, i) => `${prefix + (1973 + i)}.csv`),
};

/** Residence, county and district can differ. Preserve leading zeros on every identifier. */
export const nyDeathReader = rowReader(
  [
    'Year',
    'State File Number',
    'Recorded District',
    'Decedent First Name',
    'Decedent Middle Name',
    'Decedent Last Name',
    'Age',
    'Age Units',
    'Gender',
    'County',
    'Date of Death',
    'Local Register Number',
    'Residence Code',
  ],
  (read) => {
    const first = read('Decedent First Name'),
      middle = read('Decedent Middle Name'),
      last = read('Decedent Last Name');
    const name = [first, middle, last].filter(Boolean).join(' ');
    if (!name) return;
    const raw = read('Date of Death');
    const date = parseNaraArrivalDate(raw);
    const year = date?.year ?? Number(read('Year'));
    const age = read('Age'),
      units = read('Age Units');
    const years =
      /^\d{1,3}$/u.test(age) && /^(?:Yrs|Mon|Day|Hrs|Min)$/u.test(units)
        ? yearsOfAge(`${age} ${units}`)
        : undefined;
    return {
      first: wordsIndex(first, middle),
      last: surnameIndex(last),
      record: {
        record_type: nyDeathSource.kind,
        persons: [{ role: 'decedent', name }],
        event_date: date?.year ? date : { raw: raw || read('Year'), ...(year && { year }) },
        details: present({
          first_name: first,
          middle_name: middle,
          last_name: last,
          data_year: read('Year'),
          state_file_number: read('State File Number'),
          recorded_district: read('Recorded District'),
          local_register_number: read('Local Register Number'),
          county: read('County'),
          residence_code: read('Residence Code'),
          gender: read('Gender'),
          decedent_age: age,
          age_units: units,
          estimated_birth_year:
            year && years !== undefined ? yearRangeText(birthYearRange(year, years)) : undefined,
        }),
      },
    };
  },
);
