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
  let name = input.query ?? [input.first_name, input.last_name].filter(Boolean).join(' ');
  if (input.year_from !== undefined || input.year_to !== undefined) {
    if (input.query && /\b\d{4}\b/u.test(input.query))
      throw invalidParams('Use years in the query or the structured year fields, once.');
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
  const { response } = searchPage.parse(
    await archiveJson(
      'records/search',
      {
        name,
        archive_code: input.archive_code,
        sourcetype: sourceType,
        relationtype: role,
        eventplace: input.event_place ?? input.place,
        birthplace: input.birth_place,
        country_code: input.country?.toLowerCase(),
        sort: input.sort,
        number_show: input.limit,
        start: input.offset,
        lang: 'nl',
      },
      signal,
    ),
  );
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
  const notices: string[] = [];
  if (!records.length)
    notices.push(
      response.number_found
        ? 'Restart at a smaller offset.'
        : 'No records matched. Widen the years or remove an archive or place. See genealogy_list_reference with topic=search_syntax.',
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
