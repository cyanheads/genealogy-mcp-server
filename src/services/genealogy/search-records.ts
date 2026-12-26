/** @fileoverview Dispatch one deep search after validating the chosen source's filter contract. */
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../config/server-config.js';
import { searchMirror } from '../mirror/mirror-service.js';
import { mirrorSources } from '../mirror/mirror-sources.js';
import { protectedSource } from '../mirror/project-row.js';
import { archiveSource, searchArchiveRecords } from '../open-archives/search-records.js';
import { indexes, resolveNycPlace, socrataSources } from '../socrata/indexes.js';
import { searchIndex } from '../socrata/search-index.js';
import { searchProfilesInput } from '../wikitree/search-profiles.js';
import type { RecordQuery, SourceDescriptor } from './records.js';

export const recordSources = [archiveSource, ...socrataSources, ...mirrorSources];
const historicalSources = new Set([
  ...indexes.filter((index) => index.protectedEvent).map((index) => index.id),
  ...mirrorSources.map((source) => source.id).filter(protectedSource),
]);
/** The latest year visible under the active historical privacy policy. */
export function historicalYearTo(source: SourceDescriptor) {
  return historicalSources.has(source.id) && getServerConfig().withholdLiving
    ? new Date().getUTCFullYear() - 101
    : undefined;
}

/** Keep catalogue dates distinct from verified year bounds and the active privacy cutoff. */
export function recordYearCoverage(source: SourceDescriptor) {
  const cutoff = historicalYearTo(source);
  const yearTo = cutoff === undefined ? source.year_to : Math.min(source.year_to ?? cutoff, cutoff);
  return {
    year_from: source.year_from,
    year_to: yearTo,
    ...(yearTo !== source.year_to && { published_year_to: source.year_to }),
    searchable_year_from: source.searchable_year_from,
    searchable_year_to: source.searchable_year_to,
    privacy_year_to: cutoff,
  };
}

type YearRange = Pick<RecordQuery, 'year_from' | 'year_to'>;

function outsideYears(range: YearRange, start: number | undefined, end: number | undefined) {
  return (
    (start !== undefined && (range.year_to ?? Infinity) < start) ||
    (end !== undefined && (range.year_from ?? 0) > end)
  );
}

/** Year constraints that can safely decide a query before searching the source. */
export function recordYearExclusion(source: SourceDescriptor, range: YearRange) {
  if (source.access === 'mirror' && !getServerConfig().mirrorEnabled) return;
  const { searchable_year_from: start, searchable_year_to: end } = source;
  if (start !== undefined && end !== undefined && outsideYears(range, start, end))
    return { reason: 'years_outside_coverage', year_from: start, year_to: end } as const;
  const cutoff = historicalYearTo(source);
  if (cutoff !== undefined && outsideYears(range, undefined, cutoff))
    return { reason: 'years_outside_privacy', year_to: cutoff } as const;
  return;
}

const sourceOwnStateTails = new Map<string, readonly string[]>([
  ['ct_deaths', ['CT', 'CONNECTICUT']],
  ['ct_marriages', ['CT', 'CONNECTICUT']],
  ['ct_divorces', ['CT', 'CONNECTICUT']],
  ['ny_deaths_pre1957', ['NY', 'NEW YORK']],
  ['mn_deaths', ['MN', 'MINNESOTA']],
  ['ne_deaths', ['NE', 'NEBRASKA']],
  ['vt_deaths', ['VT', 'VERMONT']],
  ['oh_births', ['OH', 'OHIO']],
  ['sd_births', ['SD', 'SOUTH DAKOTA']],
]);

function stripStateTail(place: string, tails: readonly string[]): string {
  const trimmed = place.trim();
  const comma = trimmed.lastIndexOf(',');
  if (comma <= 0) return trimmed;
  const prefix = trimmed.slice(0, comma).trim();
  const suffix = trimmed
    .slice(comma + 1)
    .trim()
    .toUpperCase();
  if (prefix && tails.includes(suffix)) return prefix;
  return trimmed;
}

export const allNycBoroughsNotice =
  'New York City covers all five boroughs, so the search ran without a borough filter.';

export type ResolvedRecordPlace = {
  allNycBoroughs?: true;
  place: string | undefined;
};

/** Resolve an accepted place to its effective query value, or return undefined if unsupported. */
export function resolveRecordPlace(
  source: SourceDescriptor,
  place: string,
): ResolvedRecordPlace | undefined {
  if (source.place_values) {
    const resolved = resolveNycPlace(place);
    if (!resolved) return undefined;
    return resolved.kind === 'all_boroughs'
      ? { place: undefined, allNycBoroughs: true }
      : { place: resolved.county };
  }
  const tails = sourceOwnStateTails.get(source.id);
  return { place: tails ? stripStateTail(place, tails) : place };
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
/**
 * Rows per page for every record source. A full page stays near 1 MB of `content[]` text, the
 * larger MCP result surface. Open Archives returns at most 100 rows, well under that, so its cap is
 * the upstream maximum. Socrata indexes and the mirror have no practical maximum, so each cap is the
 * row count whose page measures about 1 MB; a mirror cap is 1 MiB divided by the measured
 * `content[]` bytes per row, rounded down to the hundred, wherever 2,000 rows would outweigh the
 * largest live page.
 */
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
  ['va_birls', 1000],
  ['ny_deaths_pre1957', 1300],
  ['nj_deaths', 1300],
  ['mn_deaths', 900],
  ['hi_deaths', 1500],
  ['ne_deaths', 1500],
  ['vt_deaths', 1400],
  ['oh_births', 1300],
  ['mo_births', 2000],
  ['sd_births', 1100],
  ['hi_marriages', 1600],
  ['mo_deaths', 2000],
]);
/** The page cap of a record source. Throws for a source missing from the table above. */
export function recordLimit(s: SourceDescriptor) {
  const cap = pageLimits.get(s.id);
  if (cap === undefined) throw new Error(`No page limit is defined for record source ${s.id}.`);
  return cap;
}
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
  const resolvedPlace = q.place === undefined ? undefined : resolveRecordPlace(source, q.place);
  if (!q.query && !q.first_name && !q.last_name) {
    if (!q.certificate_number)
      throw invalidParams('Supply a name or an Open Archives query.', { reason: 'name_required' });
    if (
      !q.place ||
      !resolvedPlace ||
      resolvedPlace.allNycBoroughs ||
      q.year_from === undefined ||
      q.year_from !== q.year_to
    )
      throw invalidParams(
        'A certificate lookup without names requires a borough and a single year.',
        { reason: 'certificate_scope_required' },
      );
  }
  if ((q.query && (q.first_name || q.last_name)) || (q.event_place && q.place))
    throw invalidParams(
      'Supply either a query or name fields, and use only one event-place filter.',
      { reason: 'conflicting_filters' },
    );
  if (q.year_from !== undefined && q.year_to !== undefined && q.year_from > q.year_to)
    throw invalidParams('year_from must be no later than year_to.', { reason: 'reversed_years' });
  if (
    q.birth_year_from !== undefined &&
    q.birth_year_to !== undefined &&
    q.birth_year_from > q.birth_year_to
  )
    throw invalidParams('birth_year_from must be no later than birth_year_to.', {
      reason: 'reversed_years',
    });
  const exclusion = recordYearExclusion(source, q);
  if (exclusion)
    throw invalidParams(
      exclusion.reason === 'years_outside_coverage'
        ? `The ${source.id} index covers ${exclusion.year_from}–${exclusion.year_to}.`
        : `Historical privacy filtering permits known event years through ${exclusion.year_to}.`,
      exclusion,
    );
  const cutoff = historicalYearTo(source);
  if (q.place !== undefined && resolvedPlace === undefined)
    throw invalidParams(
      `Use one of these places for ${source.id}: ${source.place_values?.join(', ')}.`,
      { reason: 'unsupported_place', field: 'place' },
    );
  const cap = recordLimit(source);
  const input = { ...q, place: resolvedPlace?.place, limit: Math.min(q.limit, cap) };
  const scoped = AbortSignal.any([signal, AbortSignal.timeout(48_000)]);
  const page = await (source.id === 'openarchieven'
    ? searchArchiveRecords(input, scoped)
    : source.access === 'mirror'
      ? searchMirror(input, scoped)
      : searchIndex(input, scoped, cutoff));
  if (resolvedPlace?.allNycBoroughs) page.notices = [allNycBoroughsNotice, ...(page.notices ?? [])];
  if (!page.total && (input.place || input.event_place) && source.place_filter)
    page.notices = [...(page.notices ?? []), `Place matched against ${source.place_filter}.`];
  if (!page.total && outsideYears(input, source.year_from, source.year_to))
    page.notices = [
      ...(page.notices ?? []),
      `The requested years fall outside the catalogue span (${source.year_from ?? 'unknown'}–${source.year_to ?? 'unknown'}). The search ran over the available years in the request.`,
    ];
  if (input.limit !== q.limit)
    page.notices = [
      ...(page.notices ?? []),
      `The ${source.id} source returns up to ${cap} rows per page.`,
    ];
  return page;
}
