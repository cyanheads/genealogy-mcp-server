/** @fileoverview Apply the same source selection and coverage accounting to discovery and matching. */
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import type { RecordGroup, SourceDescriptor } from './records.js';
import { profileSource, recordSource, recordSources } from './search-records.js';

/** Explicit source conflicts are input errors. Country exclusions otherwise count only within the selected groups. */
export function selectRecordSources(
  {
    country,
    kinds,
    sources,
  }: {
    country?: string | undefined;
    kinds?: readonly RecordGroup[] | undefined;
    sources?: readonly string[] | undefined;
  },
  mode: 'discovery' | 'match' = 'discovery',
) {
  const region = country?.toUpperCase();
  const selected = sources && new Set(sources);
  const groups = kinds && new Set(kinds);
  const covered = (s: SourceDescriptor) => !region || s.country.includes(region);
  const acceptsGroup = (id: string) =>
    !groups || (mode === 'match' && id === 'openarchieven') || groups.has(recordSource(id).group);
  if (selected) {
    const conflicts: string[] = [];
    for (const id of selected) {
      if (id === profileSource.id) {
        if (groups) conflicts.push(`${id} (excluded by kinds)`);
        continue;
      }
      const { descriptor, group } = recordSource(id);
      const reasons: string[] = [];
      if (!acceptsGroup(id)) reasons.push(`kind ${group}`);
      if (!covered(descriptor)) reasons.push(`country ${descriptor.country.join('/')}`);
      if (reasons.length) conflicts.push(`${id} (${reasons.join(', ')})`);
    }
    if (conflicts.length)
      throw invalidParams(
        `Requested sources conflict with the other filters: ${conflicts.join('; ')}.`,
        { reason: 'conflicting_filters' },
      );
  }
  const eligible = recordSources.filter(
    (s) => (!selected || selected.has(s.id)) && acceptsGroup(s.id),
  );
  const records = eligible.filter(covered);
  const omitted = eligible.length - records.length;
  const notices: string[] = [];
  if (!records.length && !selected) {
    notices.push(
      `No record source matches country ${region ?? 'any'}${groups ? ` with kinds ${[...groups].join(', ')}` : ''}. Consult genealogy_list_reference with topic=sources or relax the filters.`,
    );
  }
  if (omitted)
    notices.push(
      `${omitted} ${omitted === 1 ? 'source' : 'sources'} outside ${region} ${omitted === 1 ? 'was' : 'were'} not searched.`,
    );
  if (
    !selected &&
    !acceptsGroup('openarchieven') &&
    covered(recordSource('openarchieven').descriptor)
  )
    notices.push(
      'Open Archives (openarchieven) holds mixed record kinds. Include other in kinds to search it.',
    );
  return { records, notices };
}
