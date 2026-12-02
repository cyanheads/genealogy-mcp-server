/** @fileoverview Dispatch one deep search after validating the chosen source's filter contract. */
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../config/server-config.js';
import { mirrorSources, searchMirror } from '../mirror/mirror-service.js';
import { archiveSource, searchArchiveRecords } from '../open-archives/search-records.js';
import { socrataSources } from '../socrata/indexes.js';
import { searchIndex } from '../socrata/search-index.js';
import { searchProfilesInput } from '../wikitree/search-profiles.js';
import type { RecordQuery, SourceDescriptor } from './records.js';

export const recordSources = [archiveSource, ...socrataSources, ...mirrorSources];
const historicalSources = new Set([
  'ct_marriages',
  'nyc_marriages',
  'ct_divorces',
  'oh_births',
  'mo_births',
  'hi_marriages',
]);
/** Latest searchable year under this operator's living-person policy. */
export function effectiveYearTo(source: SourceDescriptor) {
  return historicalSources.has(source.id) && getServerConfig().withholdLiving
    ? Math.min(source.year_to ?? Infinity, new Date().getUTCFullYear() - 101)
    : source.year_to;
}
const descriptorById = new Map(recordSources.map((source) => [source.id, source]));
export const profileSource: SourceDescriptor = {
  id: 'wikitree',
  kind: 'shared tree profiles',
  country: [],
  publisher: 'WikiTree',
  url: 'https://www.wikitree.com/',
  filters: Object.keys(searchProfilesInput.shape).filter(
    (key) => key !== 'offset' && key !== 'limit',
  ),
  access: 'live',
  description:
    'Worldwide shared family tree. Parent links and biographies reflect contributor research.',
};
// The Open Archives API sets its own maximum. Index limits correspond to about 1 MB on the larger MCP result surface.
const pageLimits = new Map<string, number>([
  ['openarchieven', 100],
  ['va_gravesites', 1200],
  ['ny_deaths', 1500],
  ['nyc_deaths', 1500],
  ['ct_deaths', 2000],
  ['ct_marriages', 1700],
  ['nyc_births', 1600],
  ['nyc_marriages', 1600],
  ['ct_divorces', 1500],
]);
export const recordLimit = (s: SourceDescriptor) => pageLimits.get(s.id) ?? 2000;
export async function searchRecords(q: RecordQuery, signal: AbortSignal) {
  const source = descriptorById.get(q.source);
  if (!source)
    throw invalidParams(
      'Unknown record source. Consult genealogy_list_reference with topic=sources.',
      { reason: 'unsupported_filter' },
    );
  const allowed = new Set(['source', 'limit', 'offset', ...source.filters]);
  for (const [key, v] of Object.entries(q))
    if (v !== undefined && !allowed.has(key))
      throw invalidParams(
        `Filter ${key} is unsupported for ${source.id}. Available filters: ${source.filters.join(', ')}.`,
        { reason: 'unsupported_filter', field: key },
      );
  if (!q.query && !q.first_name && !q.last_name)
    throw invalidParams('Supply a name or an Open Archives query.');
  if ((q.query && (q.first_name || q.last_name)) || (q.event_place && q.place))
    throw invalidParams(
      'Supply either a query or name fields, and use only one event-place filter.',
    );
  if (q.year_from !== undefined && q.year_to !== undefined && q.year_from > q.year_to)
    throw invalidParams('year_from must be no later than year_to.');
  const cap = recordLimit(source);
  const input = { ...q, limit: Math.min(q.limit, cap) };
  const scoped = AbortSignal.any([signal, AbortSignal.timeout(48_000)]);
  const page = await (source.id === 'openarchieven'
    ? searchArchiveRecords(input, scoped)
    : source.access === 'mirror'
      ? searchMirror(input, scoped)
      : searchIndex(input, scoped));
  if (input.limit !== q.limit)
    page.notices = [
      ...(page.notices ?? []),
      `The ${source.id} source returns up to ${cap} rows per page.`,
    ];
  return page;
}
