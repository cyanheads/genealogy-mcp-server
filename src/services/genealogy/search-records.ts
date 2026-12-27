/** @fileoverview Dispatch one deep search after validating the chosen source's filter contract. */
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../config/server-config.js';
import { resolveNycPlace } from '../socrata/indexes.js';
import { searchProfilesInput } from '../wikitree/search-profiles.js';
import { recordProviders } from './record-providers.js';
import type { RecordQuery, SourceDescriptor } from './records.js';

const registry = new Map(
  recordProviders.flatMap((provider) =>
    provider.sources.map((source) => [source.descriptor.id, { ...source, provider }] as const),
  ),
);

/** Every record source's coverage entry, in listing and search order. */
export const recordSources = [...registry.values()].map((source) => source.descriptor);

/** The search rules registered for a record source. Throws for a source no provider registered. */
export function recordSource(id: string) {
  const source = registry.get(id);
  if (!source) throw new Error(`Record source ${id} is not registered.`);
  return source;
}

/** The publication or update date a live source states, or undefined when it states none. */
export async function recordAsOf(id: string, signal: AbortSignal): Promise<string | undefined> {
  return await recordSource(id).provider.asOf?.(id, signal);
}

/** The latest year visible under the active historical privacy policy. */
export function historicalYearTo(source: SourceDescriptor) {
  return registry.get(source.id)?.historical && getServerConfig().withholdLiving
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

/** Uppercase, unaccented country names a caller can append to a place or give alone, by ISO code. */
const countryNames = new Map<string, readonly string[]>([
  ['AU', ['AUSTRALIA']],
  ['BE', ['BELGIUM', 'BELGIQUE', 'BELGIE']],
  ['CA', ['CANADA']],
  ['ES', ['SPAIN', 'ESPANA', 'ESPANYA']],
  ['SE', ['SWEDEN', 'SVERIGE']],
  ['US', ['US', 'USA', 'UNITED STATES', 'UNITED STATES OF AMERICA']],
]);

/** Marks are dropped before NFD as well as after, which keeps the fold linear in the caller's text. */
const foldPlaceName = (name: string) =>
  name
    .replace(/\p{M}/gu, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('.', '')
    .trim()
    .toUpperCase();

/**
 * Drop trailing names of the source's own region and country, so `Hartford, CT, USA` becomes
 * `Hartford`. Returns undefined when nothing else is left and the place means the whole source.
 */
function withoutOwnRegion(id: string, place: string): string | undefined {
  const { descriptor, region = [], regionIsPlace } = recordSource(id);
  const [country] = descriptor.country;
  const own = new Set([
    ...region,
    ...((descriptor.country.length === 1 && country && countryNames.get(country)) || []),
  ]);
  const parts = place
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  let kept = parts.length;
  while (kept > (regionIsPlace ? 1 : 0) && own.has(foldPlaceName(parts[kept - 1] ?? ''))) kept--;
  if (kept === parts.length) return place.trim();
  return kept ? parts.slice(0, kept).join(', ') : undefined;
}

const allNycBoroughsNotice =
  'New York City covers all five boroughs, so the search ran without a borough filter.';

/** A place as the source should receive it. `notice` is set when the place covers the whole source. */
export type ResolvedRecordPlace = { place: string } | { place: undefined; notice: string };

/** Resolve an accepted place to its effective query value, or return undefined if unsupported. */
export function resolveRecordPlace(
  source: SourceDescriptor,
  place: string,
): ResolvedRecordPlace | undefined {
  const own = withoutOwnRegion(source.id, place);
  if (own === undefined)
    return {
      place: undefined,
      notice: `${place.trim()} covers every ${source.id} record, so the search ran without a place filter.`,
    };
  if (source.place_values) {
    const resolved = resolveNycPlace(own);
    if (!resolved) return undefined;
    return resolved.kind === 'all_boroughs'
      ? { place: undefined, notice: allNycBoroughsNotice }
      : { place: resolved.county };
  }
  return { place: own };
}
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
/** The page cap of a record source. Throws for a source no provider registered. */
export function recordLimit(s: SourceDescriptor) {
  return recordSource(s.id).pageLimit;
}
export async function searchRecords(q: RecordQuery, signal: AbortSignal) {
  const registered = registry.get(q.source);
  if (!registered)
    throw invalidParams(
      'Unknown record source. Consult genealogy_list_reference with topic=sources.',
      { reason: 'unsupported_filter' },
    );
  const source = registered.descriptor;
  const allowed = new Set(['source', 'limit', 'offset', ...source.filters]);
  for (const [key, v] of Object.entries(q))
    if (v !== undefined && !allowed.has(key))
      throw invalidParams(
        `Filter ${key} is unsupported for ${source.id}. Available filters: ${source.filters.join(', ')}.`,
        { reason: 'unsupported_filter', field: key },
      );
  const resolvedPlace = q.place === undefined ? undefined : resolveRecordPlace(source, q.place);
  if (!q.query && !q.first_name && !q.last_name && !q.voyage_id) {
    if (!q.certificate_number)
      throw invalidParams(
        source.filters.includes('voyage_id')
          ? 'Supply a name or a voyage_id.'
          : 'Supply a name or an Open Archives query.',
        { reason: 'name_required' },
      );
    if (
      !q.place ||
      resolvedPlace?.place === undefined ||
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
  const page = await registered.provider.search(input, scoped, cutoff);
  if (resolvedPlace && 'notice' in resolvedPlace)
    page.notices = [resolvedPlace.notice, ...(page.notices ?? [])];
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
