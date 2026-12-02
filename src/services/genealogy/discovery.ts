/** @fileoverview Attribute each independent search and preserve partial availability. */
import { invalidParams, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { searchProfiles } from '../wikitree/search-profiles.js';
import { wikiTreeDeadline } from '../wikitree/tool-output.js';
import type { RecordQuery, SourceDescriptor } from './records.js';
import { effectiveYearTo, profileSource, recordSources, searchRecords } from './search-records.js';

export interface PersonQuery {
  birth_year?: number | undefined;
  country?: string | undefined;
  death_year?: number | undefined;
  first_name?: string | undefined;
  last_name?: string | undefined;
  place?: string | undefined;
}
async function available<T>(source: string, signal: AbortSignal, task: () => Promise<T>) {
  try {
    return { source, status: 'ok' as const, ...(await task()) };
  } catch (e) {
    signal.throwIfAborted();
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
    query.year_from = q.birth_year ?? q.death_year;
    query.year_to = q.death_year ?? q.birth_year;
  } else if (s.kind.toLowerCase().includes('birth')) query.year_from = query.year_to = q.birth_year;
  else if (
    s.kind.toLowerCase().includes('death') ||
    s.kind.toLowerCase().includes('burial') ||
    s.id === 'va_birls'
  )
    query.year_from = query.year_to = q.death_year;
  else {
    query.year_from = q.birth_year;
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
      date_spread_years: 2,
      limit: 10,
      offset: 0,
    };
    const r = await searchProfiles(filters, wikiTreeDeadline(signal));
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
      const lastYear = effectiveYearTo(s);
      if (q.country && !s.country.some((code) => code.toUpperCase() === q.country?.toUpperCase()))
        return { source: s.id, status: 'skipped' as const, reason: 'country_outside_coverage' };
      if (
        (s.year_from !== undefined && (input.year_to ?? q.death_year ?? Infinity) < s.year_from) ||
        (lastYear !== undefined && (input.year_from ?? q.birth_year ?? 0) > lastYear)
      )
        return { source: s.id, status: 'skipped' as const, reason: 'years_outside_coverage' };
      return available(s.id, signal, async () => {
        const r = await searchRecords(input, signal);
        return {
          rows: r.records,
          total: r.total,
          has_more: r.has_more,
          as_of: r.as_of,
          applied_filters: {
            ...input,
            ...(lastYear !== s.year_to && {
              year_to: Math.min(input.year_to ?? Infinity, lastYear ?? Infinity),
            }),
          },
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
      year_from: s.year_from,
      year_to: effectiveYearTo(s),
    })),
  };
}
