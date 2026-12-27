/**
 * @fileoverview Rows as the Socrata portals return them, and how one field is read.
 * @module services/socrata/socrata-row
 */
import { z } from '@cyanheads/mcp-ts-core';

export const rowSchema = z.array(
  z.record(
    z.string(),
    z.union([z.string(), z.object({ url: z.string(), description: z.string().optional() })]),
  ),
);
export type Row = z.infer<typeof rowSchema>[number];

/** Whether a published value stands for an empty field: punctuation alone, `N/A`, or a stray entity. */
function isBlank(value: string) {
  return /^(?:[\s\p{P}`=~+|]*|n\/a|null|&nbsp;)$/iu.test(value.trim());
}

/** A field's trimmed text, or its link target. Undefined for a field that is absent or blank. */
export function cell(row: Row, column: string): string | undefined {
  const value = row[column];
  if (typeof value !== 'string') return value?.url;
  return isBlank(value) ? undefined : value.trim();
}

/** A surname field's trimmed text. Null is a surname, so there the word is not an empty field. */
export function surnameCell(row: Row, column: string): string | undefined {
  const value = row[column];
  const surname = typeof value === 'string' ? value.trim() : undefined;
  return surname?.toLowerCase() === 'null' ? surname : cell(row, column);
}

/** A calendar date without the midnight time the portals append to it. */
export function calendarDay(value: string) {
  return value.replace(/T00:00:00(?:\.000)?$/u, '');
}
