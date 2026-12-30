/**
 * @fileoverview WWII Army enlistment cards, NARA 1263923. Layout and E.R.C. variant in 100.1ND_NC.pdf, reference pages 41–42.
 * @module services/mirror/nara/army
 */
import type { SourceDescriptor } from '../../genealogy/records.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import { nameTokens, surnameIndex } from '../name-tokens.js';
import type { ProjectedRow } from '../project-row.js';
import { present, wordsIndex } from '../row-reader.js';
import { parseNaraArrivalDate } from './code-tables.js';
import { fixedRecords } from './fixed-records.js';

/** Includes both general enlistment and Enlisted Reserve Corps cards. */
export const armySource: SourceDescriptor = {
  id: 'us_army_enlistments',
  kind: 'military enlistment',
  country: ['US'],
  access: 'mirror',
  year_from: 1938,
  year_to: 1946,
  source_rows: 9039840,
  count_date: '2026-12-29',
  publisher: 'U.S. National Archives (NARA)',
  url: 'https://catalog.archives.gov/id/1263923',
  filters: [
    'first_name',
    'last_name',
    'year_from',
    'year_to',
    'birth_year_from',
    'birth_year_to',
    'place',
  ],
  place_filter:
    'residence county and state (Marion, Indiana), distinct from the enlistment station. About one card in seven has no readable county',
  description:
    'U.S. Army enlistment and Reserve Corps cards, circa 1938–1946, including the Women’s Army Corps. About 1.5 million cards were never converted, so a missing name proves nothing. Names are surname first and can include initials. The scans have reading errors and repeated serial numbers. Unmapped codes are retained. Cards from before July 1940 rarely have readable personal details. The historical policy withholds entries without a reliable birth year more than 100 years ago or a plausible age at enlistment.',
};

/** Single fixed-width member published by NARA. */
export const armyFile: MirrorFile = {
  source: armySource.id,
  item: 'https://catalog.archives.gov/medialz/electronic-records/rg-064/asnf/',
  page: armySource.url,
  name: 'ASNEF.FIN.zip',
  members: ['ASNEF.FIN.DAT'],
  date: '2026-08-31',
  bytes: 185043578,
  md5: 'bffe41fed64fff3e4b08a08c297791d5',
  layout: 'nara_army',
};

type Codes = typeof import('./army-codes.js');

const decode = (table: ReadonlyMap<string, string>, key: string) => table.get(key) ?? key.trim();

/** The scanner read the numeric code and the abbreviation independently. Preserve conflicts. */
function militaryCode(
  key: string,
  abbreviation: string,
  numeric: ReadonlyMap<string, string>,
  alpha: ReadonlyMap<string, string>,
) {
  const meaning = numeric.get(key);
  const alternative = alpha.get(abbreviation.replaceAll(' ', '#'));
  return {
    value: meaning ?? key.trim(),
    alternative: alternative && alternative !== meaning ? alternative : undefined,
  };
}

// The card joins surname, given names and suffix into one field, surname first.
const tripleSurname = /^(?:DE LA|VAN DE|VAN DER|VAN DEN|VON DER) /u;
const doubleSurname = /^(?:MC|MAC|VAN|VON|DE|DEL|DELLA|DES|DI|DA|DU|ST|LA|LE|LES|TEN|TER|FITZ|O) /u;

/** Share the card's surname boundary between indexing and comparison. */
export function splitArmyName(name: string) {
  const searchable = name.replace(/ +(JR|SR|II|III|IV|3RD)$/u, '').replace(/ +/gu, ' ');
  const parts = searchable.split(' ');
  const split =
    parts.length > 3 && tripleSurname.test(searchable)
      ? 3
      : parts.length > 2 && doubleSurname.test(searchable)
        ? 2
        : 1;
  return { last: parts.slice(0, split).join(' '), first: parts.slice(split).join(' ') };
}

/** Each card keeps its own archive ordinal, including repeated Army serial numbers. */
export function projectCard(
  line: string,
  cutoff: number | undefined,
  codes: Codes,
): ProjectedRow | undefined {
  if (line.startsWith('ONE OR MORE CARDS WERE UNREADABLE')) return;
  const reserve = line[79] === '3';
  if (reserve !== (line[58] === ' ')) return;
  const delta = Number(reserve);
  const raw = line.slice(41, 47);
  const yy = raw.slice(4);
  const year = /^\d{2}$/u.test(yy) ? 1900 + Number(yy) : undefined;
  /**
   * Cards dated before July 1940 predate the documented layout. On 82,860 of 86,523 the race column
   * is blank, and the scanner read noise such as 65566666661 from the personal and service columns.
   */
  const undocumented =
    line[67 + delta] === ' ' &&
    (/^3[89]$/u.test(yy) || (yy === '40' && !/^(?:0[7-9]|1[0-2])$/u.test(raw.slice(2, 4))));
  const birth = line.slice(65 + delta, 67 + delta);
  // Unrecorded fields filled with nines or zeros are not evidence of a birth in 1899 or 1900. Marital status has no 0.
  const filler =
    (birth === '99' && line.slice(68 + delta, 73 + delta) === '99999') ||
    (birth === '00' && line[72 + delta] === '0');
  const born =
    !undocumented && !filler && /^(?:[0-3]|[789])\d$/u.test(birth)
      ? Number(birth) + (Number(birth) >= 70 ? 1800 : 1900)
      : undefined;
  if (
    cutoff !== undefined &&
    (born === undefined ||
      born >= cutoff ||
      year === undefined ||
      year < 1938 ||
      year > 1946 ||
      year - born < 17)
  )
    return;
  const name = line.slice(8, 32).trim();
  if (!/[A-Z]/u.test(name)) return;
  const { first, last } = splitArmyName(name);
  const stateCode = line.slice(32, 34);
  const countyCode = line.slice(34, 37);
  const state = codes.residenceStates.get(stateCode);
  // An X punch uses A–I for 1–9. A high punch (J–R) can instead denote a foreign country.
  const countyState = /^[A-I]\d$/u.test(stateCode)
    ? `${stateCode.charCodeAt(0) - 64}${stateCode[1]}`
    : stateCode;
  const county = codes.counties.get(countyState + countyCode);
  const station = line.slice(37, 41);
  const stationName = codes.stations.get(station);
  // An unreadable day or month leaves the year standing.
  const parsed =
    year !== undefined && year >= 1938 && year <= 1946
      ? { year, ...parseNaraArrivalDate(`${year}-${raw.slice(2, 4)}-${raw.slice(0, 2)}`) }
      : undefined;
  const documented = (from: number, to: number) => (undocumented ? '' : line.slice(from, to));
  const gradeText = line.slice(47, 51);
  const branchText = line.slice(52, 55);
  const grade = militaryCode(documented(51, 52), gradeText, codes.grades, codes.gradeAbbreviations);
  const branch = militaryCode(
    documented(55, 57),
    branchText,
    codes.branches,
    codes.branchAbbreviations,
  );
  return {
    first: nameTokens(first).join(' '),
    last: surnameIndex(last),
    place: wordsIndex(county ?? '', state?.split(',')[0] ?? ''),
    record: {
      record_type: armySource.kind,
      persons: [{ name, role: 'enlistee' }],
      ...(raw.trim() && { event_date: { ...parsed, raw } }),
      ...(stationName && { event_place: stationName }),
      details: present({
        serial_number: line.slice(0, 8).trim(),
        card_type: reserve ? 'Enlisted Reserve Corps' : 'Enlistment',
        enlistment_station_code: station.trim(),
        residence_state: state ?? stateCode.trim(),
        residence_county: county ?? countyCode.trim(),
        birth_date: born !== undefined ? { raw: birth, year: born } : undefined,
        birth_place: decode(codes.nativity, documented(63 + delta, 65 + delta)),
        education: decode(codes.education, documented(68 + delta, 69 + delta)),
        civilian_occupation: decode(codes.occupations, documented(69 + delta, 72 + delta)),
        marital_status: decode(codes.maritalStatus, documented(72 + delta, 73 + delta)),
        grade: grade.value,
        grade_abbreviation: gradeText.trim(),
        grade_from_abbreviation: grade.alternative,
        branch: branch.value,
        branch_abbreviation: branchText.trim(),
        branch_from_abbreviation: branch.alternative,
        catalog_naid: '1263923',
      }),
    },
  };
}

/** Load the lookup tables only during import. */
export const armyHook: SourceStoreHook = {
  async *readFileRows(file, chunks, { signal, cutoff }) {
    const codes = await import('./army-codes.js');
    for await (const line of fixedRecords(file, chunks, 89, signal))
      yield projectCard(line, cutoff, codes);
  },
};
