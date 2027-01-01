/** @fileoverview Dispatch one deep search after validating the chosen source's filter contract. */
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../config/server-config.js';
import { mirrorStatus } from '../mirror/mirror-service.js';
import { resolveNycPlace } from '../socrata/indexes.js';
import { searchProfilesInput } from '../wikitree/search-profiles.js';
import { requireSearchTerms } from './name-folding.js';
import { recordProviders } from './record-providers.js';
import { historicalCutoffYear, type RecordQuery, type SourceDescriptor } from './records.js';
import { unavailableHint, withCallDeadline } from './upstream.js';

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
  if (!registry.get(source.id)?.historical || !getServerConfig().withholdLiving) return;
  const policy = historicalCutoffYear(source.kind);
  if (source.access === 'mirror') {
    const built = mirrorStatus(source.id)?.cutoff;
    if (built !== undefined) return Math.min(policy, built);
  }
  return policy;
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
  ['DE', ['GERMANY', 'DEUTSCHLAND']],
  ['ES', ['SPAIN', 'ESPANA', 'ESPANYA']],
  ['FI', ['FINLAND', 'SUOMI']],
  ['FR', ['FRANCE']],
  ['GB', ['UNITED KINGDOM', 'GREAT BRITAIN', 'ENGLAND', 'SCOTLAND', 'WALES']],
  ['IE', ['IRELAND']],
  ['NL', ['NETHERLANDS', 'THE NETHERLANDS', 'NEDERLAND', 'PAYS-BAS']],
  ['RO', ['ROMANIA']],
  ['SE', ['SWEDEN', 'SVERIGE']],
  ['SR', ['SURINAME', 'SURINAM']],
  ['US', ['US', 'USA', 'UNITED STATES', 'UNITED STATES OF AMERICA']],
  ['ZA', ['SOUTH AFRICA']],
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

/** ISO code for a country stated explicitly in a record or subject place. */
export function countryCode(value: string) {
  const name = foldPlaceName(value);
  for (const [code, names] of countryNames) {
    if (name === code || names.includes(name)) return code;
  }
  return;
}

type OwnRegionResult =
  { kind: 'whole' } | { kind: 'place'; place: string } | { kind: 'recorded_place'; place: string };

/**
 * Drop trailing names of the source's own region and country, so `Hartford, CT, USA` becomes
 * `Hartford`. Returns `whole` when every part stripped, or `recorded_place` when the last
 * remaining part is a literally recorded place name given without a disambiguating region tail.
 */
function withoutOwnRegion(id: string, place: string): OwnRegionResult {
  const { descriptor, region = [], recordedPlaces = [] } = recordSource(id);
  // Arrival collections are discoverable by country of origin too. Only the destination is common to all entries.
  const country =
    descriptor.kind === 'passenger arrival' && descriptor.country.includes('US')
      ? 'US'
      : descriptor.country.length === 1
        ? descriptor.country[0]
        : undefined;
  const regionSet = new Set(region);
  const countrySet = new Set((country && countryNames.get(country)) || []);
  const own = new Set([...regionSet, ...countrySet]);
  const recorded = new Set(recordedPlaces);
  const parts = place
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  let kept = parts.length;
  let strippedRegion = false;
  while (kept > 0 && own.has(foldPlaceName(parts[kept - 1] ?? ''))) {
    const folded = foldPlaceName(parts[kept - 1] ?? '');
    if (kept === 1 && recorded.has(folded)) {
      const head = parts[0] ?? place.trim();
      return strippedRegion
        ? { kind: 'place', place: head }
        : { kind: 'recorded_place', place: head };
    }
    if (regionSet.has(folded)) strippedRegion = true;
    kept--;
  }
  if (kept === parts.length) return { kind: 'place', place: place.trim() };
  return kept ? { kind: 'place', place: parts.slice(0, kept).join(', ') } : { kind: 'whole' };
}

const allNycBoroughsNotice =
  'New York City covers all five boroughs, so the search ran without a borough filter.';

/** A place as the source should receive it. `notice` is set when a place drops or disambiguates. */
export type ResolvedRecordPlace =
  { place: string; notice?: string } | { place: undefined; notice: string };

/** Resolve an accepted place to its effective query value, or return undefined if unsupported. */
export function resolveRecordPlace(
  source: SourceDescriptor,
  place: string,
): ResolvedRecordPlace | undefined {
  const own = withoutOwnRegion(source.id, place);
  if (own.kind === 'whole')
    return {
      place: undefined,
      notice: `${place.trim()} covers every ${source.id} record, so the search ran without a place filter.`,
    };
  if (own.kind === 'recorded_place') {
    const shortRegion = recordSource(source.id).region?.[0];
    const wholeHint = shortRegion ? `omit place or pass ${shortRegion}` : 'omit place';
    return {
      place: own.place,
      notice: `${own.place} matched recorded ${own.place} place entries in ${source.id}. To search the whole index, ${wholeHint}.`,
    };
  }
  if (source.place_values) {
    const resolved = resolveNycPlace(own.place);
    if (!resolved) return undefined;
    return resolved.kind === 'all_boroughs'
      ? { place: undefined, notice: allNycBoroughsNotice }
      : { place: resolved.county };
  }
  return { place: own.place };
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
export async function searchRecords(
  q: RecordQuery,
  signal: AbortSignal,
  options?: { resolvedPlace?: ResolvedRecordPlace },
) {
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
  requireSearchTerms(q, 'first_name', 'last_name', 'place', 'event_place', 'birth_place', 'ship');
  const resolvedPlace =
    options?.resolvedPlace !== undefined
      ? options.resolvedPlace
      : q.place === undefined
        ? undefined
        : resolveRecordPlace(source, q.place);
  if (!q.query && !q.first_name && !q.last_name && !q.voyage_id && !q.manifest_id) {
    if (!q.certificate_number)
      throw invalidParams(
        source.filters.includes('voyage_id')
          ? 'Supply a name or a voyage_id.'
          : source.filters.includes('manifest_id')
            ? 'Supply a name or a manifest_id.'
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
  const page = await withCallDeadline(
    signal,
    48_000,
    'The record search reached its 48-second deadline before completing.',
    { reason: 'upstream_timeout', recovery: unavailableHint },
    (scoped) => registered.provider.search(input, scoped, cutoff),
  );
  if (resolvedPlace?.notice) page.notices = [resolvedPlace.notice, ...(page.notices ?? [])];
  if (!page.total && q.first_name) {
    const [first, middle] = q.first_name.trim().split(/\s+/u, 2);
    if (first && middle)
      page.notices = [
        ...(page.notices ?? []),
        `Try first_name "${first}" alone. Some records omit middle names.`,
      ];
  }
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
