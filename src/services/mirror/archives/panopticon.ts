/**
 * @fileoverview Digital Panopticon register projections and the Middlesex sessions lookup.
 * @module services/mirror/archives/panopticon
 */
import type { GenealogyDate } from '../../genealogy/records.js';
import { monthAndDay, readColumnDate, readPartialDate } from '../../genealogy/source-date.js';
import { csvRows } from '../csv-rows.js';
import { SourceIdentityError } from '../download.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import { checkedBytes, openSourceFile } from '../mirror-sync.js';
import { shipTokens, surnameIndex } from '../name-tokens.js';
import { dated, present, type RowReader, wordsIndex } from '../row-reader.js';
import { archiveAliases } from './aliases.js';
import { credit, panopticon, type Register, sessionsFile } from './manifest.js';

type Fields = Record<string, string>;
const definitions = {
  uk_transportation_registers: {
    given: 'firstname',
    alias: 'aliases',
    event: 'departure',
    date: 'date_transported',
    places: ['convicted_at'],
    details: [
      'ship',
      'ajcp_tna',
      'date_convicted',
      'sentence',
      'sentence_type',
      'fate',
      'relationship_information',
      'transported_day',
      'transported_month',
      'transported_year',
    ],
  },
  uk_habitual_criminals: {
    given: 'given',
    alias: 'aliases',
    event: 'liberation',
    date: 'liberation',
    places: ['prison', 'placeBirth', 'placeLastOffence', 'placeConviction', 'destination'],
    details: [
      'TNA_reference',
      'yearBirth',
      'gender',
      'nameAdditional',
      'trade',
      'offence',
      'dateConviction',
      'sentence',
      'Remarks',
    ],
  },
  uk_middlesex_prisoners: {
    given: 'given_name',
    alias: 'aliases_alternative_names',
    event: 'session',
    date: 'session_date',
    places: ['session_location', 'prison'],
    details: [
      'age',
      'reference',
      'prisoner_calendar_number',
      'trade_status',
      'offence_tried',
      'tried_date',
      'verdict',
      'sentence_order_outcome',
    ],
  },
  uk_middlesex_criminal_registers: {
    given: 'given_name',
    alias: 'alias',
    event: 'committal',
    date: 'date_committed',
    places: ['prison', 'court'],
    details: [
      'll_image_ref',
      'age',
      'gender',
      'crime',
      'date_tried',
      'sentence',
      'acquit',
      'outcome',
      'remarks',
    ],
  },
  uk_old_bailey_judges_reports: {
    given: 'given',
    alias: 'aliases',
    event: 'trial',
    date: 'trial_date',
    places: ['court'],
    details: [
      'age',
      'crime',
      'initial_sentence',
      'sentence_commuted',
      'grounds_clemency',
      'recommendation',
      'tna_reference',
      'tna_discovery_id',
      'doc_date',
    ],
  },
} satisfies Record<
  Register,
  { given: string; alias: string; event: string; date: string; places: string[]; details: string[] }
>;

function releaseDate(raw: string): GenealogyDate {
  const parts = /^(\d{1,2})[-/\\](\d{1,2})[-/\\](\d{2}|\d{4})[.,]?$/u.exec(raw);
  if (!parts) return { raw };
  const short = Number(parts[3]);
  // Only one century can put the two-digit liberation year in the register's period.
  const year = short < 100 ? (short >= 81 ? 1800 : 1900) + short : short;
  if (year < 1881 || year > 1925) return { raw };
  return { raw, year, ...monthAndDay(Number(parts[2]), Number(parts[1])) };
}

function eventDate(id: Register, fields: Fields, raw: string) {
  if (id === 'uk_transportation_registers') {
    const year = Number(fields.transported_year);
    if (year >= 1787 && year <= 1867) {
      const { month, day } = readColumnDate(String(year), {
        yearOnly: true,
        month: fields.transported_month,
        day: fields.transported_day,
      });
      return {
        raw: raw || String(year),
        year,
        ...monthAndDay(month, day),
      };
    }
  }
  if (!raw) return;
  return id === 'uk_habitual_criminals' ? releaseDate(raw) : readPartialDate(raw);
}

function identity(
  first: string,
  last: string,
  aliases: string,
  source: Register,
  reference?: string,
) {
  const given = [first],
    surnames = [last];
  for (const alias of archiveAliases(source, aliases, reference)) {
    if (alias.first) given.push(alias.first);
    if (alias.last) surnames.push(alias.last);
  }
  return {
    first: wordsIndex(...given),
    last: [...new Set(surnames.map(surnameIndex))].filter(Boolean).join(' '),
  };
}

/** Layouts differ in event, alias order, reference and disposition columns. */
export function registerReaderFor(id: Register): RowReader {
  const spec = definitions[id];
  const attribution = credit(id);
  const detailKeys = [...spec.places, ...spec.details].filter((key) => key !== 'yearBirth');
  const columns = new Set([
    'dp_id',
    'surname',
    spec.given,
    spec.alias,
    spec.date,
    ...spec.places,
    ...spec.details,
  ]);
  return {
    columns,
    project(fields, cutoff) {
      const read = (key: string) => {
        const value = fields[key]?.trim();
        return !value || value === 'NULL' ? '' : value;
      };
      const first = read(spec.given),
        last = read('surname'),
        aliases = read(spec.alias);
      if (!first && !last && !aliases) return;
      const event = eventDate(id, fields, read(spec.date));
      const birthYear = read('yearBirth');
      const birth = /^(?:18|19)\d{2}$/u.test(birthYear) ? readPartialDate(birthYear) : undefined;
      if (
        id === 'uk_habitual_criminals' &&
        cutoff !== undefined &&
        (birth?.year ?? event?.year ?? Infinity) >= cutoff
      )
        return;
      const age = Number(read('age'));
      const upper =
        event?.year && Number.isInteger(age) && age > 0 && age <= 120
          ? event.year - age
          : undefined;
      const places = spec.places.map(read);
      const details = Object.fromEntries(detailKeys.map((key) => [key, read(key)]));
      const ship = read('ship');
      const place = places[0];
      return {
        ...identity(
          first,
          last,
          aliases,
          id,
          id === 'uk_habitual_criminals' ? read('TNA_reference') || undefined : undefined,
        ),
        place: [wordsIndex(...places), ...shipTokens(ship)].filter(Boolean).join(' '),
        record: {
          record_type: panopticon[id].kind,
          persons: [{ name: [first, last].filter(Boolean).join(' ') || aliases, role: 'prisoner' }],
          ...(event && { event_date: event }),
          ...(place && { event_place: place }),
          details: present({
            ...details,
            ...attribution,
            dp_id: read('dp_id'),
            first_name: first,
            last_name: last,
            aliases,
            event_type: spec.event,
            birth_date: dated(birth),
            birth_place: read('placeBirth'),
            estimated_birth_year: upper ? `${String(upper - 1)}–${upper}` : undefined,
          }),
        },
      };
    },
  };
}

const sessionColumns = new Set(['reference', 'session_date', 'session_location', 'prison']);
const sessionKey = (fields: Fields) => JSON.stringify([fields.reference, fields.session_date]);
const prisoners = registerReaderFor('uk_middlesex_prisoners');

/** Many calendars share a reference. Only the composite identifies the session. */
export const calendarHook: SourceStoreHook = {
  auxiliaryFiles: () => [sessionsFile],
  async *readFileRows(file, chunks, { signal, auxiliaryFiles, cutoff }) {
    const [lookup] = auxiliaryFiles;
    if (lookup?.layout !== 'uk_middlesex_sessions')
      throw new SourceIdentityError('Missing Middlesex sessions file.');
    const sessions = new Map<string, Fields>();
    const bytes = checkedBytes(lookup, await openSourceFile(lookup, signal));
    for await (const read of csvRows(bytes, lookup, sessionColumns, signal)) {
      const session = read();
      const key = sessionKey(session);
      if (sessions.has(key))
        throw new SourceIdentityError('Duplicate Middlesex session reference and date.');
      sessions.set(key, session);
    }
    for await (const read of csvRows(checkedBytes(file, chunks), file, prisoners.columns, signal)) {
      const fields = read(),
        session = sessions.get(sessionKey(fields));
      if (!session)
        throw new SourceIdentityError('Prisoner calendar has no matching Middlesex session.');
      yield prisoners.project({ ...fields, ...session }, cutoff);
    }
  },
};
