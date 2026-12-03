/** @fileoverview Attribute each independent search and preserve partial availability. */
import { invalidParams, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { searchProfiles } from '../wikitree/search-profiles.js';
import { wikiTreeDeadline } from '../wikitree/wiki-request.js';
import type { RecordQuery, SourceDescriptor } from './records.js';
import {
  historicalYearTo,
  profileSource,
  recordSources,
  recordYearCoverage,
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
  place?: string | undefined;
}
const yearTolerance = 2;
const earliestMarriageAge = 12;

async function available<T>(source: string, signal: AbortSignal, task: () => Promise<T>) {
  try {
    return { source, status: 'ok' as const, ...(await task()) };
  } catch (e) {
    signal.throwIfAborted();
    // A source's own deadline (AbortSignal.timeout) rejects with a raw TimeoutError, not an McpError.
    if (e instanceof DOMException && e.name === 'TimeoutError')
      return { source, status: 'unavailable' as const, reason: 'upstream_timeout' };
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
function recordLookup(q: PersonQuery, s: SourceDescriptor): RecordQuery {
  const query: RecordQuery = {
    source: s.id,
    first_name: q.first_name,
    last_name: q.last_name,
    limit: 10,
    offset: 0,
  };
  if (q.place && s.filters.includes('place')) query.place = q.place;
  if (s.id === 'openarchieven') {
    query.country = q.country;
    if (q.birth_year !== undefined) query.year_from = Math.max(1, q.birth_year - yearTolerance);
    if (q.death_year !== undefined) query.year_to = Math.min(9999, q.death_year + yearTolerance);
  } else if (s.kind === 'birth' || s.kind === 'death' || s.kind === 'burial') {
    const year = s.kind === 'birth' ? q.birth_year : q.death_year;
    if (year !== undefined) {
      query.year_from = Math.max(1, year - yearTolerance);
      query.year_to = Math.min(9999, year + yearTolerance);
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
export async function discover(q: PersonQuery, signal: AbortSignal) {
  if (!q.first_name && !q.last_name) throw invalidParams('Supply at least one first or last name.');
  if (q.birth_year !== undefined && q.death_year !== undefined && q.birth_year > q.death_year)
    throw invalidParams('birth_year must be no later than death_year.');
  const profile = available('wikitree', signal, async () => {
    const filters = {
      first_name: q.first_name,
      last_name: q.last_name,
      birth_date: q.birth_year?.toString(),
      death_date: q.death_year?.toString(),
      birth_location: q.place,
      date_spread_years: yearTolerance,
      limit: 10,
      offset: 0,
    };
    const r = await searchProfiles(filters, wikiTreeDeadline(signal), 'discovery');
    return {
      rows: r.profiles,
      total: r.total,
      has_more: r.has_more,
      notices: [
        ...(r.notices ?? []),
        ...(q.country
          ? ['Country scopes the record indexes. WikiTree profiles are searched worldwide.']
          : []),
      ],
      applied_filters: filters,
    };
  });
  const indexes = Promise.all(
    recordSources.map((s) => {
      const input = recordLookup(q, s);
      if (q.country && !s.country.some((code) => code.toUpperCase() === q.country?.toUpperCase()))
        return { source: s.id, status: 'skipped' as const, reason: 'country_outside_coverage' };
      const exclusion = recordYearExclusion(s, {
        year_from: input.year_from ?? q.birth_year,
        year_to: input.year_to ?? q.death_year,
      });
      if (exclusion) return { source: s.id, status: 'skipped' as const, reason: exclusion.reason };
      if (input.place !== undefined) {
        const place = resolveRecordPlace(s, input.place);
        if (place === undefined)
          return { source: s.id, status: 'skipped' as const, reason: 'unsupported_place' };
        input.place = place;
      }
      const { year_from: requestedStart, year_to: requestedEnd } = input;
      const hasEventWindow =
        (s.kind === 'birth' || s.kind === 'death' || s.kind === 'burial') &&
        requestedStart !== undefined &&
        requestedEnd !== undefined;
      if (hasEventWindow && s.searchable_year_from !== undefined)
        input.year_from = Math.max(requestedStart, s.searchable_year_from);
      if (hasEventWindow && s.searchable_year_to !== undefined)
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
          as_of: r.as_of,
          applied_filters: input,
          notices: [
            ...(r.notices ?? []),
            ...(q.place && !input.place ? ['This index has no place filter.'] : []),
          ],
        };
      });
    }),
  );
  const [profiles, records] = await Promise.all([profile, indexes]);
  return {
    query: { ...q },
    profiles,
    records,
    coverage: [profileSource, ...recordSources].map((s) => ({
      source: s.id,
      description: s.description,
      country: s.country,
      ...recordYearCoverage(s),
    })),
  };
}
