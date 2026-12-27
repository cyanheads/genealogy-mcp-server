/**
 * @fileoverview Search one Walloon table: the portal narrows the rows by name and place, and this
 * module decides each match.
 * @module services/odwb/search-table
 */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { datasetDate } from '../genealogy/dataset-date.js';
import {
  commaParts,
  foldWords,
  givenNameMatcher,
  phraseMatcher,
  spacedWords,
  surnameMatcher,
  surnameSpacings,
} from '../genealogy/name-folding.js';
import {
  cutoffNotice,
  recordedBirthNotice,
  toRecordPage,
  undatedNotice,
} from '../genealogy/record-page.js';
import type { GenealogyRecord, RecordPage, RecordQuery } from '../genealogy/records.js';
import { overlapsYears } from '../genealogy/source-date.js';
import { requestJson } from '../genealogy/upstream.js';
import type { FrenchDate } from './french-date.js';
import { type Entry, metadataUrl, portal, type Table, tables } from './tables.js';

const pacer = createPacer({
  name: portal,
  maxConcurrent: 3,
  minStartGapMs: 50,
  maxQueueDepth: 100,
});

/**
 * Text as the words the portal indexes. It drops elided articles (`d'Enghien` is found as `enghien`)
 * and matches no single letter beside other words.
 */
function portalWords(value: string) {
  const words = spacedWords(value).split(' ');
  const long = words.filter((word) => word.length > 1);
  return long.length ? long : words;
}

/** Rows whose column holds every word, in any order. `like` ignores case and accents. */
const like = (column: string, words: readonly string[]) => `${column} like "${words.join(' ')}"`;

/** Rows that can hold a surname in any spacing. `surnameMatcher` then decides each one. */
function surnameClause(column: string, surname: string) {
  const stems = surnameSpacings(surname).map((spacing) => portalWords(spacing).at(-1) ?? spacing);
  return `(${[...new Set(stems)].map((stem) => like(column, [stem])).join(' or ')})`;
}

const provinces = new Set(['HAINAUT', 'NAMUR', 'BRABANT WALLON', 'WALLOON BRABANT']);

/** The comma-separated parts of a place. A province after a town is dropped, as the tables name towns only. */
function placeParts(place: string) {
  const parts = commaParts(place);
  const towns = parts.filter((part) => !provinces.has(foldWords(part)));
  return towns.length ? towns : parts;
}

function whereClause(table: Table, input: RecordQuery) {
  const { first_name: first, last_name: last, place, birth_place: birthPlace } = input;
  const clauses = [
    `(${table.nameColumns
      .map(
        ([surname, given]) =>
          `(${[last && surnameClause(surname, last), first && like(given, portalWords(first))]
            .filter(Boolean)
            .join(' and ')})`,
      )
      .join(' or ')})`,
  ];
  if (place)
    for (const part of placeParts(place))
      clauses.push(
        `(${table.placeColumns.map((column) => like(column, portalWords(part))).join(' or ')})`,
      );
  if (birthPlace && table.birthPlaceColumn)
    for (const part of placeParts(birthPlace))
      clauses.push(like(table.birthPlaceColumn, portalWords(part)));
  return clauses.join(' and ');
}

/** A test for the entries that match the names and places asked for. */
function textFilter(input: RecordQuery) {
  const { first_name: first, last_name: last, place, birth_place: birthPlace } = input;
  const isSurname = last ? surnameMatcher(last) : () => true;
  const isGiven = first ? givenNameMatcher(first) : () => true;
  const inPlace = place ? placeParts(place).map(phraseMatcher) : [];
  const inBirthPlace = birthPlace ? placeParts(birthPlace).map(phraseMatcher) : [];
  return (entry: Entry) =>
    entry.people.some(({ given = '', surname = '' }) => isSurname(surname) && isGiven(given)) &&
    inPlace.every((matches) => entry.places.some((text) => text && matches(text))) &&
    inBirthPlace.every((matches) => matches(entry.birthPlace ?? ''));
}

/** Whether a date can fall in a range. A date that states no usable year never does. */
function inYears(read: FrenchDate | undefined, from: number | undefined, to: number | undefined) {
  return !!read?.years && overlapsYears(read.years, from, to);
}

const personName = (person: Entry['people'][number]) =>
  person.shown ?? ([person.given, person.surname].filter(Boolean).join(' ') || undefined);

function definedOnly(details: Entry['details']) {
  const stated: GenealogyRecord['details'] = {};
  for (const [key, value] of Object.entries(details)) if (value !== undefined) stated[key] = value;
  return stated;
}

/** The same marriage under either spouse. */
function pairKey(entry: Entry) {
  const names = entry.people.map((person) => foldWords(personName(person) ?? '')).sort();
  return JSON.stringify([names, entry.date?.date.raw, foldWords(entry.eventPlace ?? '')]);
}

/** Keep one row of a marriage listed under each spouse, with the reference either row states. */
function mergePairs(entries: Entry[]) {
  const merged = new Map<string, Entry>();
  for (const entry of entries) {
    const key = entry.people.length > 1 ? pairKey(entry) : undefined;
    const twin = key === undefined ? undefined : merged.get(key);
    if (twin) twin.details = { ...entry.details, ...definedOnly(twin.details) };
    else merged.set(key ?? String(merged.size), entry);
  }
  return [...merged.values()];
}

function toRecord(table: Table, entry: Entry): GenealogyRecord {
  const { descriptor } = table.source;
  return {
    record_type: descriptor.kind,
    persons: entry.people.flatMap((person) => {
      const name = personName(person);
      return name ? [{ name, role: person.role }] : [];
    }),
    event_date: entry.date?.date,
    event_place: entry.eventPlace,
    details: {
      publisher: descriptor.publisher,
      dataset: table.dataset,
      ...definedOnly(entry.details),
    },
    url: descriptor.url,
  };
}

const metadataSchema = z.object({
  metas: z.object({ default: z.object({ data_processed: z.iso.datetime({ offset: true }) }) }),
});

function tableAsOf(table: Table, signal: AbortSignal) {
  return datasetDate(
    metadataUrl(table.dataset),
    (body) => metadataSchema.safeParse(body).data?.metas.default.data_processed.slice(0, 10),
    signal,
  );
}

/** The day a table was last loaded, or undefined when the portal does not say. */
export function odwbAsOf(sourceId: string, signal: AbortSignal): Promise<string | undefined> {
  const table = tables.find(({ source }) => source.descriptor.id === sourceId);
  return table ? tableAsOf(table, signal) : Promise.resolve(undefined);
}

/**
 * Read every row that can match, then filter, merge and page here. The portal's row endpoint stops at
 * 10,000 rows, so rows come from its export endpoint, which has no limit.
 */
export async function searchTable(
  input: RecordQuery,
  signal: AbortSignal,
  cutoff: number | undefined,
): Promise<RecordPage> {
  const table = tables.find(({ source }) => source.descriptor.id === input.source);
  if (!table) throw invalidParams('Unknown Walloon record table.');
  const url = new URL(`${metadataUrl(table.dataset)}/exports/json`);
  url.search = new URLSearchParams({
    where: whereClause(table, input),
    order_by: [...new Set(table.nameColumns.flat())].join(','),
    limit: '-1',
  }).toString();
  const asOf = tableAsOf(table, signal).catch(() => undefined);
  const entries = table
    .read(await requestJson(url, pacer, signal, portal))
    .filter(textFilter(input));
  const { birth_year_from: bornFrom, birth_year_to: bornTo, year_from: from, year_to: to } = input;
  const byBirth = bornFrom !== undefined || bornTo !== undefined;
  const byYear = from !== undefined || to !== undefined;
  let undated = 0;
  const visible = entries.filter(({ birth, date }) => {
    if (byBirth && !inYears(birth, bornFrom, bornTo)) return false;
    if (cutoff !== undefined && (!date?.years || date.openEnded || date.years[1] > cutoff))
      return false;
    if (!byYear) return true;
    if (!date?.years) undated++;
    return inYears(date, from, to);
  });
  const matches = mergePairs(visible);
  const notices: string[] = [];
  if (cutoff !== undefined) notices.push(cutoffNotice(cutoff));
  if (byBirth) notices.push(recordedBirthNotice);
  if (undated) notices.push(undatedNotice(undated));
  return toRecordPage(input, {
    total: matches.length,
    records: matches
      .slice(input.offset, input.offset + input.limit)
      .map((entry) => toRecord(table, entry)),
    asOf: await asOf,
    notices,
  });
}
