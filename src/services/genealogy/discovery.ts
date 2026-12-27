/** @fileoverview Attribute each independent search and preserve partial availability. */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { birthDateRestricted, searchProfiles } from '../wikitree/search-profiles.js';
import type { RecordGroup, RecordQuery, SourceDescriptor } from './records.js';
import {
  historicalYearTo,
  profileSource,
  type ResolvedRecordPlace,
  recordLimit,
  recordSource,
  recordSources,
  recordYearExclusion,
  resolveRecordPlace,
  searchRecords,
} from './search-records.js';
import { unavailableHint, withCallDeadline } from './upstream.js';

export interface PersonQuery {
  birth_year?: number | undefined;
  country?: string | undefined;
  death_year?: number | undefined;
  first_name?: string | undefined;
  kinds?: readonly RecordGroup[] | undefined;
  last_name?: string | undefined;
  limit: number;
  place?: string | undefined;
  sources?: readonly string[] | undefined;
  year_from?: number | undefined;
  year_to?: number | undefined;
}
/** Matches per source when the caller sets no limit. */
export const perSourceDefault = 5;
/** Record sources whose birth-year filter discovery applies to an approximate birth year. */
export const birthYearSources = recordSources
  .filter((s) => s.filters.includes('birth_year_from') && !recordSource(s.id).sparseBirthYears)
  .map((s) => s.id);
/** Matches per source in one unfiltered discovery call. Filtered calls scale up to 100 rows total. */
export const perSourceMaximum = 10;
const filteredRowBudget = 100;
const wikiTreePageMaximum = 100;
const yearTolerance = 2;
const earliestMarriageAge = 12;
const wikiTreeDeclines = new Map([
  [
    birthDateRestricted,
    'WikiTree searches birth years before 1940 only. Search it with genealogy_search_profiles without birth_date, narrowing by death_date or birth_location.',
  ],
]);
/** Some sources match whole words, so a lone `*`, `?` or `-` gives them nothing to look for. */
const recordDeclines = new Map([
  [
    'empty_term',
    'This source needs at least one letter or digit in each name and place, so it was not searched.',
  ],
]);

/**
 * Why a source's response could not be used, or undefined for an error the caller or this server
 * caused. A source that rejects the request or changes its layout must not hide the others.
 */
function unusableResponse(e: unknown): string | undefined {
  if (e instanceof z.ZodError) return 'invalid_response';
  if (!(e instanceof McpError)) return;
  const reason = typeof e.data?.reason === 'string' ? e.data.reason : undefined;
  if (e.code === JsonRpcErrorCode.InvalidParams)
    return reason === 'upstream_rejected' ? reason : undefined;
  return reason ?? 'invalid_response';
}

/**
 * Run one source's search, reporting an outage as unavailable. `declines` maps the input-error
 * reasons by which a source refuses this query to a notice; those report the source as skipped.
 */
async function available<T>(
  source: string,
  signal: AbortSignal,
  task: () => Promise<T>,
  declines: ReadonlyMap<string, string> = new Map(),
) {
  try {
    return { source, status: 'ok' as const, ...(await task()) };
  } catch (e) {
    signal.throwIfAborted();
    // A source's own deadline (AbortSignal.timeout) rejects with a raw TimeoutError, not an McpError.
    if (e instanceof DOMException && e.name === 'TimeoutError')
      return { source, status: 'unavailable' as const, reason: 'upstream_timeout' };
    if (
      e instanceof McpError &&
      e.code === JsonRpcErrorCode.InvalidParams &&
      typeof e.data?.reason === 'string'
    ) {
      const notice = declines.get(e.data.reason);
      if (notice)
        return { source, status: 'skipped' as const, reason: e.data.reason, notices: [notice] };
    }
    if (
      e instanceof McpError &&
      [
        JsonRpcErrorCode.ServiceUnavailable,
        JsonRpcErrorCode.RateLimited,
        JsonRpcErrorCode.Timeout,
      ].includes(e.code)
    )
      return {
        source,
        status: 'unavailable' as const,
        reason: typeof e.data?.reason === 'string' ? e.data.reason : 'upstream_unavailable',
      };
    const reason = unusableResponse(e);
    if (reason) return { source, status: 'unavailable' as const, reason };
    throw e;
  }
}

const matchesCountry = (s: SourceDescriptor, country: string) =>
  s.country.some((code) => code.toUpperCase() === country.toUpperCase());

function recordLookup(q: PersonQuery, s: SourceDescriptor, limit: number): RecordQuery {
  const { window, sparseBirthYears } = recordSource(s.id);
  const query: RecordQuery = {
    source: s.id,
    first_name: q.first_name,
    last_name: q.last_name,
    limit,
    offset: 0,
  };
  if (q.place && s.filters.includes('place')) query.place = q.place;
  if (q.birth_year !== undefined && s.filters.includes('birth_year_from') && !sparseBirthYears) {
    query.birth_year_from = Math.max(1, q.birth_year - yearTolerance);
    query.birth_year_to = Math.min(9999, q.birth_year + yearTolerance);
  }
  if (s.filters.includes('country')) query.country = q.country;
  if (q.year_from !== undefined || q.year_to !== undefined) {
    if (q.year_from !== undefined) query.year_from = q.year_from;
    if (q.year_to !== undefined) query.year_to = q.year_to;
    return query;
  }
  if (window === 'lifetime') {
    if (q.birth_year !== undefined) query.year_from = Math.max(1, q.birth_year - yearTolerance);
    if (q.death_year !== undefined) query.year_to = Math.min(9999, q.death_year + yearTolerance);
  } else if (window === 'birth') {
    if (q.birth_year !== undefined) {
      query.year_from = Math.max(1, q.birth_year - yearTolerance);
      query.year_to = Math.min(9999, q.birth_year + yearTolerance);
    } else if (q.death_year !== undefined) {
      query.year_to = Math.min(9999, q.death_year + yearTolerance);
    }
  } else if (window === 'estate') {
    if (q.death_year !== undefined) query.year_from = Math.max(1, q.death_year - yearTolerance);
    else if (q.birth_year !== undefined)
      query.year_from = Math.max(1, q.birth_year - yearTolerance);
  } else if (window === 'death') {
    if (q.death_year !== undefined) {
      query.year_from = Math.max(1, q.death_year - yearTolerance);
      query.year_to = Math.min(9999, q.death_year + yearTolerance);
    } else if (q.birth_year !== undefined) {
      query.year_from = Math.max(1, q.birth_year - yearTolerance);
    }
  } else {
    if (q.birth_year !== undefined) {
      // Hawaii's fixed release starts in 1909. Connecticut's catalogue spans are descriptive.
      const coverageStart = s.id === 'hi_marriages' ? s.year_from : s.searchable_year_from;
      query.year_from = Math.max(
        q.birth_year - yearTolerance + earliestMarriageAge,
        coverageStart ?? 1,
      );
    }
    query.year_to = q.death_year;
  }
  return query;
}

type PlannedRecord =
  | { kind: 'skipped'; outcome: { source: string; status: 'skipped'; reason: string } }
  | {
      kind: 'active';
      source: SourceDescriptor;
      input: RecordQuery;
      resolvedPlace: ResolvedRecordPlace | undefined;
    };

export async function discover(q: PersonQuery, callerSignal: AbortSignal) {
  if (!q.first_name && !q.last_name)
    throw invalidParams('Supply at least one first or last name.', { reason: 'name_required' });
  if (q.birth_year !== undefined && q.death_year !== undefined && q.birth_year > q.death_year)
    throw invalidParams('birth_year must be no later than death_year.', {
      reason: 'reversed_years',
    });
  if (q.year_from !== undefined && q.year_to !== undefined && q.year_from > q.year_to)
    throw invalidParams('year_from must be no later than year_to.', {
      reason: 'reversed_years',
    });

  const requestedKinds = q.kinds ? [...new Set(q.kinds)] : undefined;
  const requestedSources = q.sources ? [...new Set(q.sources)] : undefined;
  const kindSet = requestedKinds ? new Set(requestedKinds) : undefined;
  const sourceSet = requestedSources ? new Set(requestedSources) : undefined;
  const filtered = kindSet !== undefined || sourceSet !== undefined;
  const hasExplicitEventYears = q.year_from !== undefined || q.year_to !== undefined;

  if (requestedSources) {
    const conflicts: string[] = [];
    for (const id of requestedSources) {
      if (id === profileSource.id) {
        if (kindSet) conflicts.push(`${id} (excluded by kinds)`);
        continue;
      }
      const registered = recordSource(id);
      const reasons: string[] = [];
      if (kindSet && !kindSet.has(registered.group)) reasons.push(`kind ${registered.group}`);
      if (q.country && !matchesCountry(registered.descriptor, q.country))
        reasons.push(`country ${registered.descriptor.country.join('/')}`);
      if (reasons.length) conflicts.push(`${id} (${reasons.join(', ')})`);
    }
    if (conflicts.length)
      throw invalidParams(
        `Requested sources conflict with the other filters: ${conflicts.join('; ')}.`,
        { reason: 'conflicting_filters' },
      );
  }

  const query = {
    ...q,
    ...(requestedKinds && { kinds: requestedKinds }),
    ...(requestedSources && { sources: requestedSources }),
  };

  const includeWikiTree =
    kindSet === undefined && (sourceSet === undefined || sourceSet.has(profileSource.id));

  const candidateRecords = filtered
    ? recordSources.filter(
        (s) =>
          (!sourceSet || sourceSet.has(s.id)) &&
          (!kindSet || kindSet.has(recordSource(s.id).group)) &&
          (!q.country || matchesCountry(s, q.country)),
      )
    : recordSources;

  if (filtered && !includeWikiTree && candidateRecords.length === 0) {
    return {
      query,
      profiles: {
        source: profileSource.id,
        status: 'skipped' as const,
        reason: 'excluded_by_filter',
      },
      records: [],
      has_more: false,
      notices: [
        `No record source matches country ${q.country?.toUpperCase() ?? 'any'} with kinds ${(requestedKinds ?? []).join(', ')}. Consult genealogy_list_reference with topic=sources or relax country or kinds.`,
      ],
    };
  }

  // Evaluate pre-I/O skips before choosing the dynamic per-source limit cap.
  const plans: PlannedRecord[] = candidateRecords.map((s) => {
    const input = recordLookup(q, s, q.limit);
    if (q.country && !matchesCountry(s, q.country))
      return {
        kind: 'skipped',
        outcome: { source: s.id, status: 'skipped' as const, reason: 'country_outside_coverage' },
      };
    const exclusion = recordYearExclusion(s, {
      year_from: hasExplicitEventYears ? input.year_from : (input.year_from ?? q.birth_year),
      year_to: hasExplicitEventYears ? input.year_to : (input.year_to ?? q.death_year),
    });
    if (exclusion)
      return {
        kind: 'skipped',
        outcome: { source: s.id, status: 'skipped' as const, reason: exclusion.reason },
      };
    let resolvedPlace: ResolvedRecordPlace | undefined;
    if (input.place !== undefined) {
      resolvedPlace = resolveRecordPlace(s, input.place);
      if (resolvedPlace === undefined)
        return {
          kind: 'skipped',
          outcome: { source: s.id, status: 'skipped' as const, reason: 'unsupported_place' },
        };
      input.place = resolvedPlace.place;
    }
    const { year_from: requestedStart, year_to: requestedEnd } = input;
    // Marriage searches keep their own derived start unless explicit event years were supplied.
    const clampsToCoverage = hasExplicitEventYears || recordSource(s.id).window !== 'marriage';
    if (clampsToCoverage && requestedStart !== undefined && s.searchable_year_from !== undefined)
      input.year_from = Math.max(requestedStart, s.searchable_year_from);
    if (clampsToCoverage && requestedEnd !== undefined && s.searchable_year_to !== undefined)
      input.year_to = Math.min(requestedEnd, s.searchable_year_to);
    const cutoff = historicalYearTo(s);
    if (cutoff !== undefined) input.year_to = Math.min(input.year_to ?? cutoff, cutoff);
    if (
      input.year_from !== undefined &&
      input.year_to !== undefined &&
      input.year_from > input.year_to
    )
      return {
        kind: 'skipped',
        outcome: { source: s.id, status: 'skipped' as const, reason: 'empty_event_window' },
      };
    return { kind: 'active', source: s, input, resolvedPlace };
  });

  const activeCount =
    (includeWikiTree ? 1 : 0) + plans.filter((plan) => plan.kind === 'active').length;
  const dynamicCap =
    filtered && activeCount > 0
      ? Math.max(perSourceMaximum, Math.floor(filteredRowBudget / activeCount))
      : perSourceMaximum;

  let clampedTo: number | undefined;
  const applyCap = (sourceCap: number) => {
    const cap = Math.min(sourceCap, dynamicCap);
    if (q.limit > cap) clampedTo = clampedTo === undefined ? cap : Math.min(clampedTo, cap);
    return Math.min(q.limit, cap);
  };
  const wikiTreeLimit = includeWikiTree ? applyCap(wikiTreePageMaximum) : 0;
  for (const plan of plans) {
    if (plan.kind === 'active') plan.input.limit = applyCap(recordLimit(plan.source));
  }

  // A failure that ends the call also stops the sibling searches still in flight.
  const abandon = new AbortController();
  const signal = AbortSignal.any([callerSignal, abandon.signal]);
  const searchWikiTree = () =>
    withCallDeadline(
      signal,
      45_000,
      'The WikiTree search reached its 45-second deadline before completing.',
      { reason: 'upstream_timeout', recovery: unavailableHint },
      async (deadline) => {
        const filters = {
          first_name: q.first_name,
          last_name: q.last_name,
          birth_date: q.birth_year?.toString(),
          death_date: q.death_year?.toString(),
          birth_location: q.place,
          date_spread_years: yearTolerance,
          limit: wikiTreeLimit,
          offset: 0,
        };
        const outcome = (
          r: Awaited<ReturnType<typeof searchProfiles>>,
          applied: Record<string, unknown>,
          notices: string[],
        ) => ({
          rows: r.profiles,
          total: r.total,
          has_more: r.has_more,
          // WikiTree's position counts withheld profiles, so it can run ahead of rows.length.
          next_offset: r.next_offset,
          notices: [
            ...notices,
            ...(r.notices ?? []),
            ...(q.country
              ? ['Country scopes the record indexes. WikiTree profiles are searched worldwide.']
              : []),
            ...(hasExplicitEventYears
              ? [
                  'Event years apply to record indexes only; WikiTree searches by birth_year and death_year.',
                ]
              : []),
          ],
          applied_filters: applied,
        });
        try {
          return outcome(await searchProfiles(filters, deadline, 'discovery'), filters, []);
        } catch (e) {
          // A refused birth year leaves WikiTree searchable when a death year or place still narrows it.
          const refused = e instanceof McpError && e.data?.reason === birthDateRestricted;
          if (!refused || (q.death_year === undefined && q.place === undefined)) throw e;
          const { birth_date: _refused, ...withoutBirthYear } = filters;
          return outcome(
            await searchProfiles(withoutBirthYear, deadline, 'discovery'),
            withoutBirthYear,
            [
              'WikiTree searches birth years from 1940 on only for logged-in members, so it was searched without birth_year.',
            ],
          );
        }
      },
    );
  const profile = includeWikiTree
    ? available(profileSource.id, signal, searchWikiTree, wikiTreeDeclines)
    : Promise.resolve({
        source: profileSource.id,
        status: 'skipped' as const,
        reason: 'excluded_by_filter',
      });
  const indexes = Promise.all(
    plans.map((plan) => {
      if (plan.kind === 'skipped') return plan.outcome;
      const { source: s, input, resolvedPlace } = plan;
      const search = async () => {
        const r = await searchRecords(input, signal, resolvedPlace ? { resolvedPlace } : undefined);
        return {
          rows: r.records,
          total: r.total,
          has_more: r.has_more,
          next_offset: r.next_offset,
          as_of: r.as_of,
          applied_filters: input,
          notices: [
            ...(r.notices ?? []),
            ...(q.place && !s.filters.includes('place') ? ['This index has no place filter.'] : []),
          ],
        };
      };
      return available(s.id, signal, search, recordDeclines);
    }),
  );
  try {
    const [profiles, records] = await Promise.all([profile, indexes]);
    return {
      query,
      profiles,
      records,
      has_more: [profiles, ...records].some((outcome) => 'has_more' in outcome && outcome.has_more),
      ...(clampedTo !== undefined && {
        notices: [`The requested limit was capped at ${clampedTo} matches per source.`],
      }),
    };
  } finally {
    abandon.abort();
  }
}
