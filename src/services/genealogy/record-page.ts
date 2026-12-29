/**
 * @fileoverview Build a page of records and the notices every live source gives with it.
 * @module services/genealogy/record-page
 */
import type { GenealogyRecord, RecordPage, RecordQuery } from './records.js';

/** States the entries a year filter left out because their date cannot be read. */
export function undatedNotice(count: number) {
  const [has, it] = count === 1 ? ['entry has', 'it'] : ['entries have', 'them'];
  return `${count} more matching ${has} no readable date, so the year filter leaves ${it} out. Search without years to see ${it}.`;
}

export const cutoffNotice = (cutoff: number) =>
  `Historical privacy filtering includes known event years through ${cutoff}.`;

/** A filter rule, independent of whether any matching entries lack a date. */
export const undatedFilterNotice = 'Event-year filters exclude undated entries.';

export const recordedBirthNotice =
  'Birth-year filtering excludes index rows without a recorded birth year.';

export const estimatedBirthNotice =
  'Birth years are estimated from the age in each entry, which leaves two possible years. Entries without an age are left out.';

/** Someone aged `age` in `year` was born in `year - age` or the year before. */
export const birthYearRange = (year: number, age: number) => [year - age - 1, year - age] as const;

/** A birth year range as a record detail. */
export const yearRangeText = ([from, to]: readonly [number, number]) => `${from}–${to}`;

/**
 * One page of a source's matches, with the offset that continues it. `positions` is set when the
 * upstream lists some matches twice: how many positions the page read, and how many there are.
 */
export function toRecordPage(
  input: Pick<RecordQuery, 'limit' | 'offset' | 'source'>,
  found: {
    asOf: string | undefined;
    notices: string[];
    positions?: { read: number; total: number };
    records: GenealogyRecord[];
    total: number;
  },
): RecordPage {
  const { asOf, records, total } = found;
  const { positions = { read: records.length, total } } = found;
  const notices = [...found.notices];
  if (!positions.read)
    notices.push(
      total
        ? 'Offset is past the last visible match. Restart at offset 0.'
        : 'No matching entries in this index. Try a wider year range or fewer name or place filters.',
    );
  const next = input.offset + positions.read;
  const hasMore = positions.read > 0 && next < positions.total;
  return {
    source: input.source,
    offset: input.offset,
    limit: input.limit,
    ...(asOf !== undefined && { as_of: asOf }),
    total,
    records,
    has_more: hasMore,
    next_offset: hasMore ? next : undefined,
    notices,
  };
}
