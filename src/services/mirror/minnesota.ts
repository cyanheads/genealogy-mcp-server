/**
 * @fileoverview Read Minnesota death index rows with living-relative gates and maiden-name indexing.
 * @module services/mirror/minnesota
 */
import type { GenealogyDate } from '../genealogy/records.js';
import { nameTokens, surnameIndex } from './name-tokens.js';
import { dated, present, rowReader } from './row-reader.js';

const placeholderName = /^(?:unknown|not\s+known|not\s+obtainable|refused)$/iu;
const cleanPart = (value: string) => (placeholderName.test(value) ? '' : value);
const joinPerson = (...parts: string[]) => parts.map(cleanPart).filter(Boolean).join(' ');

const otherFallback = (primary: string, other: string) =>
  !primary || primary.toUpperCase() === 'OTHER' ? other : primary;

function combineSurnames(...surnames: string[]): string {
  return [...new Set(surnames.flatMap((s) => (s ? surnameIndex(s).split(' ') : [])))]
    .filter(Boolean)
    .join(' ');
}

function dateFrom(raw: string, yearText: string, monthText = '', dayText = ''): GenealogyDate {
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

function parseMinnesotaDate(raw: string): GenealogyDate | undefined {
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

/**
 * Shared reader for `mn_legacy`, `mn_2019`, and `mn_modern` (all three layouts share identical column
 * names for every approved field). `cutoff`, when set (`withholdLiving: true`), is the exclusive
 * decedent birth-year boundary (`current_utc_year - 84`, i.e. `1942` in 2026 -> birth year `<= 1941`)
 * that gates parent projection alongside the widowed-only spouse gate; decedent rows are never dropped
 * on `cutoff`.
 */
export const minnesota = rowReader(
  [
    'st_file_nbr',
    'decd_first_name',
    'decd_middle_name',
    'decd_last_name',
    'decd_maiden_name',
    'decd_suffix',
    'alias_first_name',
    'alias_middle_name',
    'alias_last_name',
    'alias_suffix',
    'decd_gender',
    'birth_date',
    'death_date',
    'decd_birth_city',
    'decd_birth_state',
    'decd_birth_country',
    'decd_death_city',
    'decd_death_county',
    'decd_death_state',
    'decd_death_country',
    'decd_marital_status',
    'decd_marital_status_code',
    'decedent_occupation',
    'decedent_industry',
    'decd_armed_flag',
    'disposition_cemetery_place',
    'disp_cemetery_place_other',
    'disposition_cemetery_city',
    'residence_city',
    'residence_city_other',
    'residence_county',
    'residence_state',
    'father_first_name',
    'father_middle_name',
    'father_last_name',
    'father_suffix_name',
    'mother_first_name',
    'mother_middle_name',
    'mother_maiden_name',
    'mother_suffix_name',
    'spouse_first_name',
    'spouse_middle_name',
    'spouse_last_name',
  ],
  (read, cutoff) => {
    const first = read('decd_first_name');
    const middle = read('decd_middle_name');
    const last = read('decd_last_name');
    const suffix = read('decd_suffix');
    if (!first && !last) return;

    const name = [first, middle, last, suffix].filter(Boolean).join(' ');
    const deathDate = parseMinnesotaDate(read('death_date'));
    const birthDate = parseMinnesotaDate(read('birth_date'));
    const maiden = read('decd_maiden_name');
    const alias = [
      read('alias_first_name'),
      read('alias_middle_name'),
      read('alias_last_name'),
      read('alias_suffix'),
    ]
      .filter(Boolean)
      .join(' ');

    const maritalStatus = read('decd_marital_status');
    const maritalCode = read('decd_marital_status_code');
    const unprotected = cutoff === undefined;
    const allowParents = unprotected || (birthDate?.year !== undefined && birthDate.year < cutoff);
    const widowed = maritalCode.toUpperCase() === 'W' || /^widowed\b/iu.test(maritalStatus);
    const allowSpouse = unprotected || widowed;

    const persons: Array<{ name: string; role: string }> = [{ name, role: 'decedent' }];
    if (allowParents) {
      const father = joinPerson(
        read('father_first_name'),
        read('father_middle_name'),
        read('father_last_name'),
        read('father_suffix_name'),
      );
      const mother = joinPerson(
        read('mother_first_name'),
        read('mother_middle_name'),
        read('mother_maiden_name'),
        read('mother_suffix_name'),
      );
      if (father) persons.push({ name: father, role: 'father' });
      if (mother) persons.push({ name: mother, role: 'mother' });
    }
    if (allowSpouse) {
      const spouse = joinPerson(
        read('spouse_first_name'),
        read('spouse_middle_name'),
        read('spouse_last_name'),
      );
      if (spouse) persons.push({ name: spouse, role: 'spouse' });
    }

    const deathCity = read('decd_death_city');
    const deathCounty = read('decd_death_county');
    const deathState = read('decd_death_state');
    const deathCountry = read('decd_death_country');
    const place = [deathCity, deathCounty, deathState, deathCountry].filter(Boolean).join(', ');
    const cemetery = otherFallback(
      read('disposition_cemetery_place'),
      read('disp_cemetery_place_other'),
    );
    const residenceCity = otherFallback(read('residence_city'), read('residence_city_other'));

    return {
      first: nameTokens(first).join(' '),
      last: combineSurnames(last, maiden),
      record: {
        record_type: 'death',
        persons,
        ...(deathDate && { event_date: deathDate }),
        ...(place && { event_place: place }),
        details: present({
          state_file_number: read('st_file_nbr'),
          sex: read('decd_gender'),
          maiden_name: maiden,
          alias,
          marital_status: maritalStatus,
          occupation: read('decedent_occupation'),
          industry: read('decedent_industry'),
          armed_forces: read('decd_armed_flag'),
          birth_date: dated(birthDate),
          birth_city: read('decd_birth_city'),
          birth_state: read('decd_birth_state'),
          birth_country: read('decd_birth_country'),
          death_city: deathCity,
          death_county: deathCounty,
          death_state: deathState,
          death_country: deathCountry,
          cemetery,
          cemetery_city: read('disposition_cemetery_city'),
          residence_city: residenceCity,
          residence_county: read('residence_county'),
          residence_state: read('residence_state'),
        }),
      },
    };
  },
);
