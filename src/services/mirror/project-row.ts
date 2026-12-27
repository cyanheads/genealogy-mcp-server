/**
 * @fileoverview Explicit public field projections for reviewed mirror layouts.
 * @module services/mirror/project-row
 */
import type { RecordPage } from '../genealogy/records.js';
import { africanNames } from './african-names.js';
import { minnesota } from './minnesota.js';
import type { MirrorLayout } from './mirror-sources.js';
import { nameTokens, surnameIndex } from './name-tokens.js';
import { convicts } from './new-south-wales/convicts.js';
import { estates } from './new-south-wales/estates.js';
import type { RowReader } from './row-reader.js';
import { deaths } from './sweden/deaths.js';
import { enrolments, voyages } from './sweden/seafarers.js';
import { soldiers } from './sweden/soldiers.js';

type RecordResult = RecordPage['records'][number];
type EventDate = NonNullable<RecordResult['event_date']>;
type Fields = Record<string, string>;

interface Projection {
  birthDate?: string | readonly [string, string, string];
  date: string | readonly [string, string, string];
  details?: Readonly<Record<string, string>>;
  name: readonly [string, string, (string | undefined)?, string?, string?];
  place?: readonly string[];
  role?: 'bride' | 'groom';
}

/** Layouts whose rows need more than a column-by-column projection. */
const rowReaders = new Map<string, RowReader>(
  Object.entries<RowReader>({
    african_names: africanNames,
    mn_legacy: minnesota,
    mn_2019: minnesota,
    mn_modern: minnesota,
    nsw_convict: convicts,
    nsw_estate: estates,
    se_death: deaths,
    se_seafarer_enrolment: enrolments,
    se_seafarer_voyage: voyages,
    se_soldier: soldiers,
  }),
);

/** Register a custom row reader for a mirror layout. */
export function registerRowReader(layout: string, reader: RowReader): void {
  rowReaders.set(layout, reader);
}

type ColumnProjectionLayout =
  | 'birls_main'
  | 'birls_update'
  | 'ny'
  | 'nj_short'
  | 'nj_parts'
  | 'hi_death'
  | 'ne'
  | 'vt'
  | 'oh'
  | 'mo_birth'
  | 'mo_birth_recent'
  | 'sd'
  | 'hi_bride'
  | 'hi_groom'
  | 'mo_initial'
  | 'mo_full'
  | 'mo_2020'
  | 'mo_recent';

const projections: Record<ColumnProjectionLayout, Projection> = {
  birls_main: {
    name: ['FIRST_NM', 'LAST_NM', 'MIDDLE_NM', 'SUFFIX'],
    date: 'DOD',
    birthDate: 'DOB',
    details: { sex: 'GENDER', cause_class: 'CAUSE_OF_DEATH', code: 'CODE' },
  },
  birls_update: {
    name: ['first', 'last', 'middle', 'suffix'],
    date: 'dod',
    birthDate: 'dob',
    details: { sex: 'gender' },
  },
  ny: {
    name: ['Given', 'Surname', undefined, 'Suffix', 'Prefix'],
    date: ['DeathYear', 'DeathMonth', 'DeathDay'],
    place: ['DeathCity'],
    details: {
      certificate_number: 'CertificateNumber',
      soundex: 'Soundex',
      age: 'DeathAge',
      sex: 'Gender',
    },
  },
  nj_short: {
    name: ['FirstName', 'LastName', 'MiddleName'],
    date: 'DateOfDeath',
    birthDate: 'DateOfBirth',
    details: { state_file_number: 'StateFileNumber' },
  },
  nj_parts: {
    name: ['FNAME', 'LNAME', 'MIDDLE_NAME'],
    date: ['DEATH_YEAR', 'DEATH_MONTH', 'DEATH_DAY'],
    birthDate: ['BIRTH_YEAR', 'BIRTH_MONTH', 'BIRTH_DAY'],
    place: ['DEATH_STATE'],
    details: {
      state_file_number: 'STATE_FILE_NUMBER',
      birth_city: 'BIRTH_CITY',
      birth_state: 'BIRTH_STATE',
      birth_country: 'BIRTH_COUNTRY',
    },
  },
  hi_death: {
    name: ['FIRST_NAME', 'LAST_NAME', 'MIDDLE_NAME', 'SUFFIX'],
    date: 'YEAR',
    details: { sex: 'SEX', index_type: 'TYPE' },
  },
  ne: {
    name: ['First Name', 'Last Name', 'Middle'],
    date: 'Death Date',
    place: ['County'],
    details: { state_file_number: 'State File #' },
  },
  vt: {
    name: ['FirstName', 'LastName', 'MiddleName'],
    date: ['DOD_Year', 'DOD_Month', 'DOD_Day'],
    place: ['Town of Death'],
    details: { sex: 'Sex', father_surname: 'FatherLastName' },
  },
  oh: {
    name: ['CHILD FIRST NAME', 'CHILD LAST NAME', 'CHILD MIDDLE NAME', 'CHILD SUFFIX'],
    date: 'DATE OF BIRTH',
    place: ['CITY OF BIRTH'],
    details: {
      state_file_number: 'STATE FILE NUMBER',
      sex: 'CHILD SEX',
      mother_maiden_name: 'MOTHER MAIDEN NAME',
    },
  },
  mo_birth: { name: ['FIRST NAME', 'LAST NAME', 'MIDDLE NAME'], date: 'DATE OF BIRTH' },
  mo_birth_recent: { name: ['First Name', 'Last Name', 'Middle Name'], date: 'Date of Birth' },
  sd: {
    name: ['FirstName', 'LastName'],
    date: 'EventDate',
    place: ['CityCounty'],
    details: { filing_date: 'FileDate', state_file_number: 'StateFileNumber', sex: 'Sex' },
  },
  hi_bride: {
    name: [
      'MARR_BR_FIRST_NAME',
      'MARR_BR_MAIDEN_NAME',
      'MARR_BR_MIDDLE_NAME',
      'MARR_BR_SUFFIX_NAME',
    ],
    date: 'YEAR',
    details: { sex: 'BR_SEX', index_type: 'TYPE' },
    role: 'bride',
  },
  hi_groom: {
    name: ['MARR_GR_FIRST_NAME', 'MARR_GR_LAST_NAME', 'MARR_GR_MIDDLE_NAME', 'MARR_GR_SUFFIX_NAME'],
    date: 'YEAR',
    details: { sex: 'GR_SEX', index_type: 'TYPE' },
    role: 'groom',
  },
  mo_initial: { name: ['FIRST NAME', 'LAST NAME', 'MIDDLE INITIAL'], date: 'DATE OF DEATH' },
  mo_full: { name: ['FIRST NAME', 'LAST NAME', 'MIDDLE NAME'], date: 'DATE OF DEATH' },
  mo_2020: { name: ['First_Name', 'Last_Name', 'Middle_Name'], date: 'Date_of_Death' },
  mo_recent: { name: ['First Name', 'Last Name', 'Middle Name'], date: 'Date of Death' },
};

function dateFrom(raw: string, yearText: string, monthText = '', dayText = ''): EventDate {
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (!/^\d{4}$/.test(yearText) || year < 1) return { raw };
  if (monthText === '' && dayText === '') return { raw, year };
  if (!/^\d{1,2}$/.test(monthText) || month < 1 || month > 12) return { raw };
  if (dayText === '') return { raw, year, month };
  if (!/^\d{1,2}$/.test(dayText) || day < 1) return { raw };
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  return probe.getUTCMonth() === month - 1 ? { raw, year, month, day } : { raw };
}

const monthNames = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');

function readDate(
  value: (field?: string) => string,
  key: Projection['date'],
  yearFirst = false,
): EventDate | undefined {
  if (typeof key !== 'string') {
    const [y, m, d] = key.map(value);
    if (!y && !m && !d) return undefined;
    const raw = [y, m, d].filter(Boolean).join('-');
    const month = monthNames.indexOf(m?.toUpperCase().replace(/\.$/, '') ?? '') + 1;
    const parsed = dateFrom(raw, y ?? '', month ? String(month) : m, d);
    if (yearFirst && parsed.year === undefined && y && /^\d{4}$/.test(y) && Number(y) > 0) {
      return { raw, year: Number(y) };
    }
    return parsed;
  }
  const raw = value(key);
  if (!raw) return undefined;
  const iso = /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?(?:[ T]00:00:00(?:\.\d+)?Z?)?$/.exec(
    raw,
  );
  if (iso?.[1]) return dateFrom(raw, iso[1], iso[2], iso[3]);
  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T]00:00:00(?:\.\d+)?Z?)?$/.exec(raw);
  if (us?.[3]) return dateFrom(raw, us[3], us[1], us[2]);
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  if (compact?.[1]) return dateFrom(raw, compact[1], compact[2], compact[3]);
  return { raw };
}

/** Fields that may leave a parsed CSV row. Omitted columns never enter the projected object. */
export function allowedColumns(layout: MirrorLayout | string): ReadonlySet<string> {
  const reader = rowReaders.get(layout);
  if (reader) return reader.columns;
  const spec = Object.hasOwn(projections, layout)
    ? projections[layout as ColumnProjectionLayout]
    : undefined;
  if (!spec) throw new Error(`No column projection registered for layout ${layout}.`);
  const keys = [
    ...spec.name,
    ...[spec.date, spec.birthDate].flat(),
    ...(spec.place ?? []),
    ...Object.values(spec.details ?? {}),
  ];
  if (layout === 'sd')
    keys.push('MotherFirstName', 'MotherMaidenName', 'FatherFirstName', 'FatherLastName');
  if (layout === 'birls_main' || layout === 'birls_update') {
    for (const n of [1, 2, 3]) {
      keys.push(
        ...(layout === 'birls_main'
          ? [
              `BRANCH_OF_SERVICE_${n}`,
              `BRANCH_NAME_${n}`,
              `ENTERED_ON_DUTY_DATE_${n}`,
              `RLS_ACTIVE_DUTY_DATE_${n}`,
            ]
          : [`branch_${n}`, `entered_${n}`, `seperated_${n}`]),
      );
    }
  }
  return new Set(keys.filter((key): key is string => key !== undefined));
}

const protectedSources = new Set(['hi_marriages', 'mo_births', 'oh_births', 'se_seafarers']);

/** Register a mirror source whose event rows are gated at build time by the historical privacy cutoff. */
export function registerProtectedSource(source: string): void {
  protectedSources.add(source);
}

/** Whether rows about people who may be living are left out of the store under the privacy policy. */
export const protectedSource = (source: string): boolean => protectedSources.has(source);

export interface ProjectedParty {
  first: string;
  last: string;
}

export interface ProjectedRow {
  candidate?: string;
  /** Index tokens for given names, surnames and places. `place` defaults to the event place. */
  first: string;
  last: string;
  /** Optional per-party name tokens for same-party FTS matching on multi-party sources. */
  parties?: readonly ProjectedParty[];
  place?: string;
  record: RecordResult;
}

function completeDate(value: EventDate | undefined): string | undefined {
  return value?.year && value.month && value.day
    ? `${value.year}-${value.month}-${value.day}`
    : undefined;
}

/** Project historical evidence before the caller constructs any persisted row or index. */
export function projectRow(
  layout: MirrorLayout | string,
  kind: string,
  values: Fields,
  eventYearCutoff?: number,
): ProjectedRow | undefined {
  const reader = rowReaders.get(layout);
  if (reader) return reader.project(values, eventYearCutoff);
  const spec = Object.hasOwn(projections, layout)
    ? projections[layout as ColumnProjectionLayout]
    : undefined;
  if (!spec) throw new Error(`No row projection registered for layout ${layout}.`);
  const value = (key?: string) => (key ? (values[key]?.trim() ?? '') : '');
  const date = readDate(value, spec.date, layout === 'ny');
  if (eventYearCutoff !== undefined && (date?.year === undefined || date.year >= eventYearCutoff))
    return undefined;
  const [first, last, middle, suffix, prefix] = spec.name.map(value);
  if (!first && !last) return undefined;
  const name = [prefix, first, middle, last, suffix].filter(Boolean).join(' ');
  const role =
    spec.role ??
    (kind === 'birth' ? 'child' : layout.startsWith('birls_') ? 'veteran' : 'decedent');
  const persons = [{ name, role }];
  const details: RecordResult['details'] = Object.fromEntries(
    Object.entries(spec.details ?? {}).flatMap(([key, col]) =>
      value(col) ? [[key, value(col)]] : [],
    ),
  );
  const birthDate = spec.birthDate === undefined ? undefined : readDate(value, spec.birthDate);
  if (birthDate) {
    const { raw, year, month, day } = birthDate;
    details.birth_date = {
      raw,
      ...(year && { year }),
      ...(month && { month }),
      ...(day && { day }),
    };
  }
  if (layout === 'sd') {
    const mother = [value('MotherFirstName'), value('MotherMaidenName')].filter(Boolean).join(' ');
    const father = [value('FatherFirstName'), value('FatherLastName')].filter(Boolean).join(' ');
    if (mother) persons.push({ name: mother, role: 'mother' });
    if (father) persons.push({ name: father, role: 'father' });
  }
  const birth = completeDate(birthDate);
  const death = completeDate(date);
  let candidate: string | undefined;
  if (layout === 'birls_main' || layout === 'birls_update') {
    const periods = [1, 2, 3]
      .map((n) => {
        const keys =
          layout === 'birls_main'
            ? {
                branch_code: `BRANCH_OF_SERVICE_${n}`,
                branch: `BRANCH_NAME_${n}`,
                entered: `ENTERED_ON_DUTY_DATE_${n}`,
                separated: `RLS_ACTIVE_DUTY_DATE_${n}`,
              }
            : { branch_code: `branch_${n}`, entered: `entered_${n}`, separated: `seperated_${n}` };
        return Object.fromEntries(
          Object.entries(keys).flatMap(([key, col]) => (value(col) ? [[key, value(col)]] : [])),
        );
      })
      .filter((period) => Object.keys(period).length > 0);
    if (periods.length) details.service_periods = periods;
    if (first && last && birth && death)
      candidate = JSON.stringify([nameTokens(name), birth, death]);
  }
  const place = spec.place?.map(value).filter(Boolean).join(', ');
  return {
    first: nameTokens(first ?? '').join(' '),
    last: surnameIndex(last ?? ''),
    record: {
      record_type: kind,
      persons,
      ...(date && { event_date: date }),
      ...(place && { event_place: place }),
      details,
    },
    ...(candidate && { candidate }),
  };
}
