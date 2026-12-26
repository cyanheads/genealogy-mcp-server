/** @fileoverview Attribute each independent search and preserve partial availability. */
import { invalidParams, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { birthDateRestricted, searchProfiles } from '../wikitree/search-profiles.js';
import { wikiTreeDeadline } from '../wikitree/wiki-request.js';
import type { RecordQuery, SourceDescriptor } from './records.js';
import {
  allNycBoroughsNotice,
  historicalYearTo,
  recordSources,
  recordYearExclusion,
  resolveRecordPlace,
  searchRecords,
} from './search-records.js';

export interface PersonQuery {
  birth_year?: number | undefined;
  country?: string | undefined;
  death_year?: number | undefined;
  first_name?: string | undefined;
  last_name?: string | undefined;
  limit: number;
  place?: string | undefined;
}
/** Matches per source when the caller sets no limit. */
export const perSourceDefault = 5;
/** Matches per source in one discovery call. Each source's own search tool pages past it. */
export const perSourceMaximum = 10;
const yearTolerance = 2;
const earliestMarriageAge = 12;
const wikiTreeDeclines = new Map([
  [
    birthDateRestricted,
    'WikiTree searches birth years before 1940 only. Search it with genealogy_search_profiles without birth_date, narrowing by death_date or birth_location.',
  ],
]);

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
    throw e;
  }
}
function recordLookup(q: PersonQuery, s: SourceDescriptor, limit: number): RecordQuery {
  const query: RecordQuery = {
    source: s.id,
    first_name: q.first_name,
    last_name: q.last_name,
    limit,
    offset: 0,
  };
  if (q.place && s.filters.includes('place')) query.place = q.place;
  if (q.birth_year !== undefined && s.filters.includes('birth_year_from')) {
    query.birth_year_from = Math.max(1, q.birth_year - yearTolerance);
    query.birth_year_to = Math.min(9999, q.birth_year + yearTolerance);
  }
  if (s.id === 'openarchieven') {
    query.country = q.country;
    if (q.birth_year !== undefined) query.year_from = Math.max(1, q.birth_year - yearTolerance);
    if (q.death_year !== undefined) query.year_to = Math.min(9999, q.death_year + yearTolerance);
  } else if (s.kind === 'birth') {
    if (q.birth_year !== undefined) {
      query.year_from = Math.max(1, q.birth_year - yearTolerance);
      query.year_to = Math.min(9999, q.birth_year + yearTolerance);
    } else if (q.death_year !== undefined) {
      query.year_to = Math.min(9999, q.death_year + yearTolerance);
    }
  } else if (s.kind === 'death' || s.kind === 'burial') {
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
export async function discover(q: PersonQuery, callerSignal: AbortSignal) {
  if (!q.first_name && !q.last_name)
    throw invalidParams('Supply at least one first or last name.', { reason: 'name_required' });
  if (q.birth_year !== undefined && q.death_year !== undefined && q.birth_year > q.death_year)
    throw invalidParams('birth_year must be no later than death_year.', {
      reason: 'reversed_years',
    });
  const limit = Math.min(q.limit, perSourceMaximum);
  // A failure that ends the call also stops the sibling searches still in flight.
  const abandon = new AbortController();
  const signal = AbortSignal.any([callerSignal, abandon.signal]);
  const searchWikiTree = async () => {
    const deadline = wikiTreeDeadline(signal);
    const filters = {
      first_name: q.first_name,
      last_name: q.last_name,
      birth_date: q.birth_year?.toString(),
      death_date: q.death_year?.toString(),
      birth_location: q.place,
      date_spread_years: yearTolerance,
      limit,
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
  };
  const profile = available('wikitree', signal, searchWikiTree, wikiTreeDeclines);
  const indexes = Promise.all(
    recordSources.map((s) => {
      const input = recordLookup(q, s, limit);
      if (q.country && !s.country.some((code) => code.toUpperCase() === q.country?.toUpperCase()))
        return { source: s.id, status: 'skipped' as const, reason: 'country_outside_coverage' };
      const exclusion = recordYearExclusion(s, {
        year_from: input.year_from ?? q.birth_year,
        year_to: input.year_to ?? q.death_year,
      });
      if (exclusion) return { source: s.id, status: 'skipped' as const, reason: exclusion.reason };
      let allNycBoroughs = false;
      if (input.place !== undefined) {
        const resolved = resolveRecordPlace(s, input.place);
        if (resolved === undefined)
          return { source: s.id, status: 'skipped' as const, reason: 'unsupported_place' };
        allNycBoroughs = Boolean(resolved.allNycBoroughs);
        input.place = resolved.place;
      }
      const { year_from: requestedStart, year_to: requestedEnd } = input;
      const isEventIndex = s.kind === 'birth' || s.kind === 'death' || s.kind === 'burial';
      if (isEventIndex && requestedStart !== undefined && s.searchable_year_from !== undefined)
        input.year_from = Math.max(requestedStart, s.searchable_year_from);
      if (isEventIndex && requestedEnd !== undefined && s.searchable_year_to !== undefined)
        input.year_to = Math.min(requestedEnd, s.searchable_year_to);
      const cutoff = historicalYearTo(s);
      if (cutoff !== undefined) input.year_to = Math.min(input.year_to ?? cutoff, cutoff);
      if (
        input.year_from !== undefined &&
        input.year_to !== undefined &&
        input.year_from > input.year_to
      )
        return { source: s.id, status: 'skipped' as const, reason: 'empty_event_window' };
      return available(s.id, signal, async () => {
        const r = await searchRecords(input, signal);
        return {
          rows: r.records,
          total: r.total,
          has_more: r.has_more,
          next_offset: r.next_offset,
          as_of: r.as_of,
          applied_filters: input,
          notices: [
            ...(allNycBoroughs ? [allNycBoroughsNotice] : []),
            ...(r.notices ?? []),
            ...(q.place && !s.filters.includes('place') ? ['This index has no place filter.'] : []),
          ],
        };
      });
    }),
  );
  try {
    const [profiles, records] = await Promise.all([profile, indexes]);
    return {
      query: { ...q },
      profiles,
      records,
      has_more: [profiles, ...records].some((outcome) => 'has_more' in outcome && outcome.has_more),
      ...(q.limit > limit && {
        notices: [`The requested limit was capped at ${perSourceMaximum} matches per source.`],
      }),
    };
  } finally {
    abandon.abort();
  }
}
