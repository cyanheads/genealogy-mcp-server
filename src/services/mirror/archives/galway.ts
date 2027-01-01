/**
 * @fileoverview Galway's export has one survey entry per subject, often on shared memorials.
 * @module services/mirror/archives/galway
 */
import { createHash } from 'node:crypto';
import type { GenealogyDate } from '../../genealogy/records.js';
import { readColumnDate } from '../../genealogy/source-date.js';
import { csvRows } from '../csv-rows.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import { checkedBytes } from '../mirror-sync.js';
import { surnameIndex } from '../name-tokens.js';
import { dated, present, rowReader, wordsIndex } from '../row-reader.js';

const fields = [
  'OBJECTID',
  'surveyDate',
  'memorialID',
  'Inscription',
  'Memorial Type',
  'Memorial Type Other',
  'Grave Stonecutter',
  'Comments',
  'Survey Notes',
  'Graveyard',
  'cemeteryID',
  'plotID',
  'First Name',
  'Surname',
  'Age at Death',
  'Occupation',
  'Date of Birth (Day)',
  'Date of Birth (Month)',
  'Date of Birth (Year)',
  'Date of Death (Day)',
  'Date of Death (Month)',
  'Date of Death (Year)',
  'GlobalID_2',
  'x',
  'y',
] as const;
const evidence = fields.filter((key) => key !== 'OBJECTID' && key !== 'GlobalID_2');
const absent = new Set([
  'NOT RECORDED',
  'NOT GIVEN',
  'NOT KNOWN',
  'NOT APPLICABLE',
  'UNKNOWN',
  'NO INFORMATION AVAILABLE',
]);
function surveyDate(year: string, month: string, day: string): GenealogyDate | undefined {
  const known = year === '0' ? '' : year;
  if (!known && !month && !day) return;
  const date = readColumnDate(known, { yearOnly: true, month, day });
  const raw = [day, month, known].filter(Boolean).join(' ');
  // Malformed years include truncated centuries and four-digit transcription errors.
  if (known && (!date.year || date.year < 1500 || date.year > new Date().getUTCFullYear()))
    return { raw };
  return {
    raw,
    ...(date.year && { year: date.year }),
    ...(date.month && { month: date.month }),
    ...(date.day && { day: date.day }),
  };
}

const survey = rowReader(
  fields,
  (read) => {
    const first = read('First Name'),
      last = read('Surname');
    if (!first && !last) return;
    const years = Number(read('Age at Death'));
    const age = Number.isInteger(years) && years > 0 && years <= 120 ? years : undefined;
    const birth = surveyDate(
      read('Date of Birth (Year)'),
      read('Date of Birth (Month)'),
      read('Date of Birth (Day)'),
    );
    const death = surveyDate(
      read('Date of Death (Year)'),
      read('Date of Death (Month)'),
      read('Date of Death (Day)'),
    );
    if (!death?.year && !age) return;
    const reversed =
      birth?.year &&
      death?.year &&
      (birth.year > death.year ||
        (birth.year === death.year &&
          birth.month &&
          death.month &&
          (birth.month > death.month ||
            (birth.month === death.month && birth.day && death.day && birth.day > death.day))));
    const place = read('Graveyard');
    return {
      first: wordsIndex(first),
      last: surnameIndex(last),
      record: {
        record_type: 'burial',
        persons: [{ name: [first, last].filter(Boolean).join(' '), role: 'decedent' }],
        ...(place && { event_place: place }),
        ...(death && {
          event_date: reversed ? { raw: death.raw, status: 'conflicting dates' } : death,
        }),
        details: present({
          event_type: 'death',
          first_name: first,
          last_name: last,
          birth_date: dated(reversed ? { raw: birth.raw } : birth),
          age: age ? String(age) : undefined,
          occupation: read('Occupation'),
          graveyard: place,
          plot_id: read('plotID'),
          memorial_id: read('memorialID'),
          memorial_type: read('Memorial Type'),
          memorial_type_other: read('Memorial Type Other'),
          object_id: read('OBJECTID'),
        }),
      },
    };
  },
  (field) => (absent.has(field.trim().toUpperCase()) ? '' : field.trim()),
);

/** Retain the original transcription including whitespace. It can describe multiple burials. */
export const galway = {
  columns: survey.columns,
  project(values: Record<string, string>) {
    const row = survey.project(values, undefined);
    const text = values.Inscription;
    if (row && text?.trim() && !absent.has(text.trim().toUpperCase()))
      row.record.details.inscription = text;
    return row;
  },
};

/** Deduplicate within one checked export, redoing the same pass on resume. */
export const galwayHook: SourceStoreHook = {
  async *readFileRows(file, chunks, { signal }) {
    const seen = new Set<string>();
    for await (const read of csvRows(checkedBytes(file, chunks), file, galway.columns, signal)) {
      const values = read();
      const row = galway.project(values);
      if (!row) {
        yield;
        continue;
      }
      const key = createHash('sha256')
        .update(JSON.stringify(evidence.map((field) => values[field])))
        .digest('hex');
      if (seen.has(key)) {
        yield;
        continue;
      }
      seen.add(key);
      yield row;
    }
  },
};
