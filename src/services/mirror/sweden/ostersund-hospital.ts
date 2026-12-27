/**
 * @fileoverview Read Östersund hospital (Kurhuset, ÖLA/11198, 1817–1866) admissions from Riksarkivet.
 * @module services/mirror/sweden/ostersund-hospital
 */
import type { RecordSource, SourceDescriptor } from '../../genealogy/records.js';
import { type CsvDialect, csvRows } from '../csv-rows.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import { checkedBytes } from '../mirror-sync.js';
import { dated, joined, present, wordsIndex } from '../row-reader.js';
import { placesIndex, readRegisterDate, registerReader, surnamesIndex } from './fields.js';

export const ostersundHospitalLayout = 'se_ostersund_hospital' as const;

/** Verified SHA-256 of `kurhuset.csv` Windows-1252 decoded 18-column headers. */
export const ostersundHospitalLayoutSignature =
  'a3d747cecfa47e78b2ae111d65645a9c71558e489592297d7a74d6be1f04db67';

export const ostersundHospitalDialect: CsvDialect = {
  delimiter: ';',
  encoding: 'windows-1252',
};

export type OstersundHospitalMirrorFile = Omit<MirrorFile, 'layout'> & {
  layout: typeof ostersundHospitalLayout;
};

type MirrorTraits = Pick<RecordSource, 'pageLimit'> & Partial<RecordSource>;

const hospitalPage = 'https://filer.riksarkivet.se/registerdata/Kurhuset/';
const hospitalYears = [1815, 1870] as const;

const dischargeStatuses = new Map<string, string>([
  ['frisk', 'recovered'],
  ['förbättrad', 'improved'],
  ['obotad', 'not cured'],
  ['död', 'died'],
  ['rymt', 'absconded'],
  ['avvikit', 'absconded'],
]);

export const ostersundHospital = registerReader(
  [
    'NUMMER',
    'INSKRIVNINGSDATUM',
    'FÖRNAMN',
    'EFTERNAMN',
    'ÅLDER',
    'TITEL',
    'FAMILJ',
    'HEMORT, BY',
    'HEMORT, SOCKEN',
    'SJUKDOM',
    'SJUKDOMSBESKRIVNING',
    'SJUKDOMSBEHANDLING',
    'UTSKRIVNINGSDATUM',
    'UTSKRIVNINGSSTATUS',
    'VÅRDTID',
    'ANMÄRKNING',
    'ARKIV',
    'VOLYM',
  ],
  (read) => {
    const given = read('FÖRNAMN');
    const surname = read('EFTERNAMN');
    if (!given && !surname) return;

    const admissionDate = readRegisterDate(read('INSKRIVNINGSDATUM'), hospitalYears);
    const dischargeRaw = read('UTSKRIVNINGSDATUM');
    const dischargeDate = dischargeRaw
      ? (readRegisterDate(dischargeRaw, hospitalYears) ?? { raw: dischargeRaw })
      : undefined;
    const village = read('HEMORT, BY');
    const parish = read('HEMORT, SOCKEN');
    const statusRaw = read('UTSKRIVNINGSSTATUS');
    const statusEn = statusRaw ? dischargeStatuses.get(statusRaw.toLowerCase()) : undefined;

    return {
      first: wordsIndex(given),
      last: surnamesIndex(surname),
      place: placesIndex(village, parish),
      record: {
        record_type: 'hospital register',
        persons: [{ name: [given, surname].filter(Boolean).join(' '), role: 'patient' }],
        ...(admissionDate && { event_date: admissionDate }),
        event_place: 'Östersund',
        details: present({
          entry_number: read('NUMMER'),
          age: read('ÅLDER'),
          title: read('TITEL'),
          family: read('FAMILJ'),
          residence: joined(village, parish),
          illness: read('SJUKDOM'),
          illness_description: read('SJUKDOMSBESKRIVNING'),
          treatment: read('SJUKDOMSBEHANDLING'),
          discharge_date: dated(dischargeDate),
          discharge_status: statusEn ?? statusRaw,
          discharge_status_original: statusEn ? statusRaw : undefined,
          length_of_stay: read('VÅRDTID'),
          remarks: read('ANMÄRKNING'),
          archive: read('ARKIV'),
          volume: read('VOLYM'),
        }),
      },
    };
  },
);

export const ostersundHospitalSource: SourceDescriptor = {
  id: 'se_ostersund_hospital',
  kind: 'hospital register',
  country: ['SE'],
  year_from: 1817,
  year_to: 1866,
  publisher: 'Swedish National Archives (Riksarkivet)',
  url: hospitalPage,
  filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
  place_filter:
    'the patient’s recorded home village or parish (Stugun, Rödön, Alsen, Brunflo, Frösö)',
  access: 'mirror',
  description:
    'Admission register of Östersund hospital (Kurhuset, Landsarkivet i Östersund ÖLA/11198), 1817–1866: 2,987 named patient entries giving admission date, age, title or family relationship, home village and parish, illness, treatment, discharge date and outcome, length of stay, remarks, and archive volume.',
};

export const ostersundHospitalFiles: readonly OstersundHospitalMirrorFile[] = [
  {
    source: 'se_ostersund_hospital',
    item: 'https://filer.riksarkivet.se/registerdata/Kurhuset/csv/',
    page: hospitalPage,
    name: 'kurhuset.csv',
    date: '2024-11-28',
    bytes: 442_943,
    md5: '829875b60300ed71b200e1e0390cfea7',
    layout: ostersundHospitalLayout,
  },
];

export const ostersundHospitalTraits: MirrorTraits = {
  pageLimit: 800,
  group: 'other',
  window: 'lifetime',
  historical: false,
};

/** Optional hook for reading `kurhuset.csv` directly without global dialect/reader registration. */
export const ostersundHospitalHook: SourceStoreHook = {
  async *readFileRows(file, chunks, context) {
    for await (const read of csvRows(
      checkedBytes(file, chunks),
      {
        name: file.name,
        dialect: ostersundHospitalDialect,
        signature: ostersundHospitalLayoutSignature,
      },
      ostersundHospital.columns,
      context.signal,
    )) {
      yield ostersundHospital.project(read(), context.cutoff);
    }
  },
};
