/**
 * @fileoverview Read Östersund prison rolls (Jämtland, 1810–1900) from Riksarkivet's headerless CSV.
 * @module services/mirror/sweden/ostersund-prison
 */
import type { GenealogyDate, RecordSource, SourceDescriptor } from '../../genealogy/records.js';
import { type CsvDialect, csvRows } from '../csv-rows.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import { checkedBytes } from '../mirror-sync.js';
import { present, wordsIndex } from '../row-reader.js';
import { placesIndex, registerReader, surnamesIndex } from './fields.js';

export const ostersundPrisonLayout = 'se_ostersund_prison' as const;

/** Fixed 7-column layout from `postbeskrivning_fångrullor.pdf` (`Faangrullor.csv` has no header row). */
export const ostersundPrisonColumns = [
  'EFTERNAMN',
  'FOERNAMN',
  'AALDER',
  'BONINGORT',
  'BROTT',
  'DATUM_NUMMER',
  'RULLANS_AAR',
] as const;

/** SHA-256 of the fixed 7-column specification for snapshot build-plan tracking. */
export const ostersundPrisonLayoutSignature =
  'a2bf56bf2955ece84a1f4a65bb628362b0b67da7db37f470c48bbae5a2d75fd5';

export const ostersundPrisonDialect: CsvDialect = {
  columns: ostersundPrisonColumns,
  delimiter: ';',
  encoding: 'windows-1252',
};

export type OstersundPrisonMirrorFile = Omit<MirrorFile, 'layout'> & {
  layout: typeof ostersundPrisonLayout;
};

type MirrorTraits = Pick<RecordSource, 'pageLimit'> & Partial<RecordSource>;

const prisonPage = 'https://filer.riksarkivet.se/registerdata/fangrullor-ostersund/';
const prisonYears = [1810, 1900] as const;

/**
 * Parse a 4-digit roll year within `1810–1900`. Typo years (such as `1990`) and malformed values
 * (`185`, `115`, `0`, `183`) remain in `raw` only so they never enter year filters.
 */
function readPrisonYear(raw: string): GenealogyDate | undefined {
  if (!raw) return undefined;
  if (/^\d{4}$/u.test(raw)) {
    const year = Number(raw);
    if (year >= prisonYears[0] && year <= prisonYears[1]) return { raw, year };
  }
  return { raw };
}

/** Index surname aliases joined with `el`, `el.`, `eller`, or `se` (`Abrahamsson el Hägglund`). */
function prisonSurnamesIndex(surname: string): string {
  if (!surname) return '';
  const parts = surname
    .split(/\b(?:el\.?|eller|se)\b/iu)
    .map((part) => part.trim())
    .filter(Boolean);
  return surnamesIndex(surname, ...parts);
}

export const ostersundPrison = registerReader(ostersundPrisonColumns, (read) => {
  const surname = read('EFTERNAMN');
  const given = read('FOERNAMN');
  if (!surname && !given) return;
  const residence = read('BONINGORT');
  const rollDate = readPrisonYear(read('RULLANS_AAR'));

  return {
    first: wordsIndex(given),
    last: prisonSurnamesIndex(surname),
    place: placesIndex(residence),
    record: {
      record_type: 'prison register',
      persons: [{ name: [given, surname].filter(Boolean).join(' '), role: 'prisoner' }],
      ...(rollDate && { event_date: rollDate }),
      event_place: 'Östersund',
      details: present({
        age: read('AALDER'),
        residence,
        offence: read('BROTT'),
        date_or_number: read('DATUM_NUMMER'),
        archive: 'Landsarkivet i Östersund (Riksarkivet)',
      }),
    },
  };
});

export const ostersundPrisonSource: SourceDescriptor = {
  id: 'se_ostersund_prison',
  kind: 'prison register',
  country: ['SE'],
  year_from: 1810,
  year_to: 1900,
  publisher: 'Swedish National Archives (Riksarkivet)',
  url: prisonPage,
  filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
  place_filter:
    'the prisoner’s recorded home parish, town or county (Sunne, Ström, Offerdal, Alingsås)',
  access: 'mirror',
  description:
    'Prison rolls (fångrullor) of Östersund (Jämtland), 1810–1900: 11,568 entries giving prisoner name, age, home place, offence, date or prisoner number, and roll year. Surnames carrying alias markers (el / eller / se) are indexed under each recorded surname. Out-of-range or malformed roll years stay in event_date.raw only.',
};

export const ostersundPrisonFiles: readonly OstersundPrisonMirrorFile[] = [
  {
    source: 'se_ostersund_prison',
    item: 'https://filer.riksarkivet.se/registerdata/fangrullor-ostersund/csv/',
    page: prisonPage,
    name: 'Faangrullor.csv',
    date: '2024-11-28',
    bytes: 766_050,
    md5: 'dd94d4ad8affbab53dc9fac74f5586e3',
    layout: ostersundPrisonLayout,
  },
];

export const ostersundPrisonTraits: MirrorTraits = {
  pageLimit: 1200,
  group: 'court',
  window: 'lifetime',
  historical: false,
};

/** Optional hook for reading `Faangrullor.csv` directly without global dialect/reader registration. */
export const ostersundPrisonHook: SourceStoreHook = {
  async *readFileRows(file, chunks, context) {
    for await (const read of csvRows(
      checkedBytes(file, chunks),
      { name: file.name, dialect: ostersundPrisonDialect },
      ostersundPrison.columns,
      context.signal,
    )) {
      yield ostersundPrison.project(read(), context.cutoff);
    }
  },
};
