/** @fileoverview Map the Open Archives person-index response, retaining documentary identifiers and source language. */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, serializationError } from '@cyanheads/mcp-ts-core/errors';
import type { RecordPage, RecordQuery, SourceDescriptor } from '../genealogy/records.js';
import { archiveJson, publicUrl } from './client.js';
import { displayText } from './display-text.js';
import { recordDate } from './record-date.js';
import {
  archiveReference,
  eventLabels,
  relationLabels,
  relations,
  resolveLabel,
} from './reference.js';
export const archiveSource: SourceDescriptor = {
  id: 'openarchieven',
  kind: 'archival records',
  country: ['NL', 'BE', 'FR', 'SR'],
  publisher: 'Open Archives and holding archives',
  url: 'https://www.openarchieven.nl/',
  filters: [
    'first_name',
    'last_name',
    'query',
    'year_from',
    'year_to',
    'place',
    'event_place',
    'birth_place',
    'country',
    'archive_code',
    'source_type',
    'relation_type',
    'sort',
  ],
  access: 'live',
  place_filter: 'event place',
  description: 'Person entries, source records and transcriptions from participating archives.',
};
const date = z.object({
  year: z.coerce.number().int().optional(),
  month: z.coerce.number().int().optional(),
  day: z.coerce.number().int().optional(),
});
const docSchema = z.object({
  archive_code: z.string(),
  identifier: z.string(),
  pid: z.string().optional(),
  personname: z.string(),
  relationtype: z.string().nullish(),
  _relationtype: z.string().nullish(),
  archive_org: z.string().nullish(),
  archive: z.string().nullish(),
  eventtype: z.string().nullish(),
  _eventtype: z.string().nullish(),
  eventdate: date.nullish(),
  eventplace: z.union([z.string(), z.array(z.string())]).nullish(),
  sourcetype: z.string().nullish(),
  url: z.string().nullish(),
});
const searchPage = z.object({
  response: z.object({
    number_found: z.number().int().nonnegative(),
    docs: z.array(docSchema).optional(),
  }),
});
const lowercaseParticles = new Set([
  'aan',
  'bij',
  'de',
  'den',
  'der',
  'en',
  'het',
  'in',
  'op',
  'sur',
  'te',
  'ten',
  'ter',
  'van',
  'la',
  'le',
  'les',
]);
const alwaysLowerPlaceTokens = new Set(["'s", "'t", 'c.a.']);

function capitalizePlaceSegment(segment: string, isFirst: boolean): string {
  const lower = segment.toLocaleLowerCase('nl');
  if (alwaysLowerPlaceTokens.has(lower)) return lower;
  if (!isFirst && lowercaseParticles.has(lower)) return lower;
  if (/^ij/u.test(lower)) return `IJ${lower.slice(2)}`;
  return lower.replace(/\p{L}/u, (ch) => ch.toLocaleUpperCase('nl'));
}

/** Capitalize an Open Archives place string according to Dutch/French archive conventions. */
export function capitalizeArchivePlace(place: string): string {
  const cleaned = place.replace(/[’‘]/gu, "'").trim();
  if (!cleaned) return cleaned;
  let wordIndex = 0;
  return cleaned.replace(/\S+/gu, (word) => {
    const isFirstWord = wordIndex++ === 0;
    return word
      .split('-')
      .map((seg, segIdx) => capitalizePlaceSegment(seg, isFirstWord && segIdx === 0))
      .join('-');
  });
}

/** Normalize curly apostrophes and uniform-case Open Archives places; keep mixed case as typed. */
export function normalizeArchivePlace(place: string): string {
  const cleaned = place.replace(/[’‘]/gu, "'").trim();
  if (!cleaned) return cleaned;
  const hasLetters = /\p{L}/u.test(cleaned);
  if (
    hasLetters &&
    (cleaned === cleaned.toLocaleLowerCase('nl') || cleaned === cleaned.toLocaleUpperCase('nl'))
  ) {
    return capitalizeArchivePlace(cleaned);
  }
  return cleaned;
}

function fallbackArchivePlace(place: string): string {
  const head = place.split(',')[0]?.trim() || place.trim();
  return capitalizeArchivePlace(head.toLocaleLowerCase('nl'));
}

/** Page sizes arrive capped at the API's 100-row maximum by the shared record search. */
export async function searchArchiveRecords(
  input: RecordQuery,
  signal: AbortSignal,
): Promise<RecordPage> {
  if (input.country && !archiveSource.country.includes(input.country.toUpperCase())) {
    throw invalidParams(
      `Open Archives supports country filters ${archiveSource.country.join(', ')}. Omit country for an unrestricted search.`,
      { reason: 'unsupported_filter', field: 'country' },
    );
  }
  if (input.offset > 10000)
    throw invalidParams(
      'Narrow the query and restart at offset 0. Open Archives accepts record starts through 10000.',
      { reason: 'page_out_of_range' },
    );
  // A leading minus is an exclusion in free queries. Within a name (Marie-Louise, J.-B.) it is punctuation.
  let name =
    input.query !== undefined
      ? input.query.replace(/(?<=[\p{L}\p{M}.])-(?=\p{L})/gu, ' ')
      : [input.first_name, input.last_name].filter(Boolean).join(' ').replaceAll('-', ' ');
  const queryYear = input.query !== undefined && /\b\d{4}\b/u.test(input.query);
  if (input.year_from !== undefined || input.year_to !== undefined) {
    if (queryYear)
      throw invalidParams('Use years in the query or the structured year fields, once.', {
        reason: 'conflicting_filters',
      });
    const from = input.year_from ?? 1,
      to = input.year_to ?? 9999;
    const years = from === to ? String(from) : `${String(from).padStart(4, '0')}-${to}`;
    name += ` ${years}`;
  }
  const sourceType = input.source_type
    ? resolveLabel(
        input.source_type,
        (await archiveReference('source_types', signal)).entries,
        'source_types',
      )
    : undefined;
  const role = input.relation_type
    ? resolveLabel(input.relation_type, relations, 'relation_types')
    : undefined;
  const rawEventPlace = input.event_place ?? input.place;
  const eventPlace = rawEventPlace !== undefined ? normalizeArchivePlace(rawEventPlace) : undefined;
  const birthPlace =
    input.birth_place !== undefined ? normalizeArchivePlace(input.birth_place) : undefined;
  const runSearch = (ep: string | undefined, bp: string | undefined) =>
    archiveJson(
      'records/search',
      {
        name,
        archive_code: input.archive_code,
        sourcetype: sourceType,
        relationtype: role,
        eventplace: ep,
        birthplace: bp,
        country_code: input.country?.toLowerCase(),
        sort: input.sort,
        number_show: input.limit,
        start: input.offset,
        lang: 'nl',
      },
      signal,
    ).then((raw) => searchPage.parse(raw).response);

  let response = await runSearch(eventPlace, birthPlace);
  const placeNotices: string[] = [];
  if (response.number_found === 0 && (eventPlace !== undefined || birthPlace !== undefined)) {
    const retryEvent = eventPlace !== undefined ? fallbackArchivePlace(eventPlace) : undefined;
    const retryBirth = birthPlace !== undefined ? fallbackArchivePlace(birthPlace) : undefined;
    if (retryEvent !== eventPlace || retryBirth !== birthPlace) {
      response = await runSearch(retryEvent, retryBirth);
      const retried = [
        retryEvent !== eventPlace && retryEvent !== undefined ? `event_place "${retryEvent}"` : '',
        retryBirth !== birthPlace && retryBirth !== undefined ? `birth_place "${retryBirth}"` : '',
      ].filter(Boolean);
      placeNotices.push(`Retried place search with ${retried.join(' and ')}.`);
    }
  }
  if (!response.docs && input.offset < response.number_found)
    throw serializationError('Open Archives omitted a populated records page.');
  const records = (response.docs ?? []).map((r) => {
    const d = r.eventdate;
    const role =
      (r._relationtype && displayText(r._relationtype)) ||
      (r.relationtype && displayText(r.relationtype)) ||
      'Registered';
    const event =
      (r._eventtype && displayText(r._eventtype)) || (r.eventtype && displayText(r.eventtype));
    const sourceType = r.sourcetype && displayText(r.sourcetype);
    const details: Record<string, string> = { archive_code: r.archive_code };
    for (const [key, value] of Object.entries({
      archive: r.archive && displayText(r.archive),
      institution: r.archive_org && displayText(r.archive_org),
      source_type: sourceType,
      role_en: relationLabels.get(role),
      event_type_en: event ? eventLabels.get(event) : undefined,
      pid: r.pid,
    }))
      if (value) details[key] = value;
    const id = `${r.archive_code}:${r.identifier}`;
    return {
      record_type: event || sourceType || 'archival record',
      persons: [{ name: displayText(r.personname), role }],
      event_date: recordDate(d?.year, d?.month, d?.day),
      event_place: Array.isArray(r.eventplace)
        ? r.eventplace.map(displayText).join(', ')
        : ((r.eventplace && displayText(r.eventplace)) ?? undefined),
      record_id: id,
      details,
      url:
        publicUrl(r.url) ??
        `https://www.openarchieven.nl/${encodeURIComponent(r.archive_code)}:${encodeURIComponent(r.identifier)}`,
    };
  });
  const next = input.offset + records.length;
  const has_more = records.length > 0 && next < response.number_found && next <= 10000;
  const notices: string[] = [...placeNotices];
  if (queryYear || input.year_from !== undefined || input.year_to !== undefined)
    notices.push(
      'Event years exclude undated entries. Search without years and with sort: 4 to list undated entries first.',
    );
  if (!records.length)
    notices.push(
      response.number_found
        ? 'Restart at a smaller offset.'
        : 'No records matched. Widen the years or remove an archive or place. See genealogy_list_reference with topic=search_syntax.',
    );
  if (response.number_found === 0 && (eventPlace !== undefined || birthPlace !== undefined))
    notices.push(
      "Open Archives matches place names strictly as spelled and capitalized by the holding archive (for example, 's-Gravenhage rather than Den Haag).",
    );
  if (response.number_found === 0 && role)
    notices.push(
      'Open Archives also returns zero matches for an unknown role. Check the exact Dutch spelling and capitalization or use a label from genealogy_list_reference with topic=relation_types.',
    );
  if (next > 10000 && next < response.number_found)
    notices.push(
      `${response.number_found - next} more matches lie beyond this page. Narrow the query by archive, place or year.`,
    );
  return {
    source: archiveSource.id,
    total: response.number_found,
    offset: input.offset,
    limit: input.limit,
    has_more,
    next_offset: has_more ? next : undefined,
    records,
    notices,
  };
}
