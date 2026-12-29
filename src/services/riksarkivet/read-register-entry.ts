/**
 * @fileoverview Read one Swedish birth or marriage entry in full for genealogy_get_record.
 * @module services/riksarkivet/read-register-entry
 */
import { invalidParams, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { readPartialDate } from '../genealogy/source-date.js';
import { readRegisterEntry, registerUrl, volumeUrl } from './client.js';

const source = 'riksarkivet' as const;

/** The register ID in a record ID or register URL, or undefined for another provider's identifier. */
export function registerId(input: string): string | undefined {
  const url = URL.parse(input);
  const given =
    url?.protocol === 'https:' && url.hostname === 'data.riksarkivet.se'
      ? url.pathname.replace(/^\/register\//u, '')
      : /^riksarkivet:(.*)$/iu.exec(input)?.[1];
  if (given === undefined) return;
  if (!/^[A-Za-z0-9]+$/u.test(given))
    throw invalidParams('Use riksarkivet:ID or the register URL from genealogy_search_records.', {
      reason: 'invalid_identifier',
    });
  return given;
}

/** English for the fixed Swedish terms. Occupations and remarks stay as recorded. */
const english = new Map([
  ['BirthRecord', 'birth or baptism'],
  ['dop', 'baptism'],
  ['födelse', 'birth'],
  ['inom äktenskapet', 'born in wedlock'],
  ['Ja', 'yes'],
  ['Kvinna', 'female'],
  ['lysning', 'banns'],
  ['Man', 'male'],
  ['MarriageRecord', 'marriage or banns'],
  ['ogift', 'unmarried'],
  ['Okänt', 'unknown'],
  ['utom äktenskapet', 'born out of wedlock'],
  ['vigsel', 'wedding'],
  ['änka', 'widow'],
  ['änkling', 'widower'],
]);
function labeled(value: string) {
  const label = english.get(value) ?? english.get(value.toLowerCase());
  return { value, ...(label && { label_en: label }) };
}

/** The entry's fields for each person, by the name each field takes in the output. */
const people = [
  ['child', { name: 'childsName', gender: 'gender', birth_place: 'birthPlace' }],
  [
    'father',
    {
      name: 'fathersName',
      occupation: 'fathersOccupation',
      residence: 'fathersPlaceOfResidence',
      birth_date_or_age: 'fathersBirthdayAge',
    },
  ],
  [
    'mother',
    {
      name: 'mothersName',
      occupation: 'mothersOccupation',
      residence: 'mothersPlaceOfResidence',
      birth_date_or_age: 'mothersBirthdayAge',
    },
  ],
  ['baptism witnesses', { name: 'witnessOfBaptism' }],
  [
    'groom',
    {
      name: 'groomsName',
      occupation: 'groomsOccupation',
      residence: 'groomsHomePlace',
      marital_status: 'groomsMaritalStatus',
      birth_date_or_age: 'groomsBirthDateAge',
      household_examination_page: 'pageInHouseHoldExaminationRollsForGroom',
    },
  ],
  [
    'bride',
    {
      name: 'bridesName',
      occupation: 'bridesOccupation',
      residence: 'bridesHomePlace',
      marital_status: 'bridesMaritalStatus',
      birth_date_or_age: 'bridesBirthDateAge',
      household_examination_page: 'pageInHouseHoldExaminationRollsForBride',
    },
  ],
] as const;
const codedFields = new Set(['gender', 'marital_status']);

/** Fields with a place of their own in the output. `caption` repeats the names. Any other is an attribute. */
const placedFields = new Set<string>([
  ...people.flatMap(([, fields]) => Object.values(fields)),
  ...'archive,caption,createdBy,date,dateRefersTo,image,note,parish,register,type,volume'.split(
    ',',
  ),
]);

/** Historical privacy cutoffs for Swedish register entries: marriage entries use the 85-year limit, all others the 100-year limit. */
export interface RegisterCutoffs {
  default: number | undefined;
  marriage: number | undefined;
}

/**
 * Read one entry. `cutoffs` gives the latest visible event year under the historical privacy policy
 * (marriage entries use `marriage`, all other entries use `default`), which also withholds an entry
 * with no readable year.
 */
export async function readRegisterRecord(
  id: string,
  cutoffs: RegisterCutoffs,
  signal: AbortSignal,
) {
  const missing = (guidance: string) => ({
    source,
    record_id: `${source}:${id}`,
    found: false as const,
    guidance,
  });
  let entry: Awaited<ReturnType<typeof readRegisterEntry>>;
  try {
    entry = await readRegisterEntry(id, signal);
  } catch (e) {
    if (e instanceof McpError && e.data?.status === 400)
      throw invalidParams(
        'Riksarkivet rejected the register identifier.',
        {
          reason: 'invalid_identifier',
          field: 'record_id',
        },
        { cause: e },
      );
    if (e instanceof McpError && e.code === JsonRpcErrorCode.NotFound)
      return missing(
        'Search genealogy_search_records with source=se_births or source=se_marriages for another record ID.',
      );
    throw e;
  }
  const date = entry.date === undefined ? undefined : readPartialDate(entry.date);
  const cutoff = entry.type === 'MarriageRecord' ? cutoffs.marriage : cutoffs.default;
  if (cutoff !== undefined && !(date?.year && date.year <= cutoff))
    return missing(
      `Historical privacy filtering withholds this record. It shows known event years through ${cutoff}.`,
    );
  const volume = volumeUrl(entry.image);
  const attributes = Object.entries(entry)
    .filter(([field]) => !placedFields.has(field))
    .map(([field, value]) => [field, labeled(value)]);
  return {
    source,
    record_id: `${source}:${id}`,
    found: true as const,
    citation: {
      institution: 'Riksarkivet',
      archive: entry.archive,
      volume: entry.volume,
      register: entry.register,
      indexed_by: entry.createdBy,
      ...(volume && { scan_url: volume }),
      ...(entry.image && { iiif_manifest: entry.image }),
    },
    event: {
      ...(entry.type && { type: labeled(entry.type) }),
      ...(date && { date }),
      ...(entry.dateRefersTo && { date_refers_to: labeled(entry.dateRefersTo) }),
      ...(entry.parish && { place: entry.parish }),
      ...(entry.note && { remarks: entry.note }),
      ...(attributes.length && { attributes: Object.fromEntries(attributes) }),
    },
    persons: people.flatMap(([role, fields]) => {
      const found = Object.entries(fields).flatMap(([key, field]) => {
        const value = entry[field];
        return value ? [[key, codedFields.has(key) ? labeled(value) : value] as const] : [];
      });
      return found.length ? [{ roles: [{ value: role }], ...Object.fromEntries(found) }] : [];
    }),
    url: registerUrl(id),
  };
}
