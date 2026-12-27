/**
 * @fileoverview Build readers for mirror layouts whose rows need more than a column-by-column projection.
 * @module services/mirror/row-reader
 */
import type { GenealogyDate, GenealogyRecord } from '../genealogy/records.js';
import { nameTokens } from './name-tokens.js';
import type { ProjectedRow } from './project-row.js';

/** How one layout's rows become records. Only the listed columns are ever decoded. */
export interface RowReader {
  columns: ReadonlySet<string>;
  project(values: Record<string, string>, cutoff: number | undefined): ProjectedRow | undefined;
}

type Read<Column extends string> = (column: Column) => string;

/**
 * Build a reader whose columns are checked against the list it declares. `clean` turns a stored field into
 * its text. A field with no letter or digit, such as `-` or `?`, stands for a missing value and reads as ''.
 */
export function rowReader<const Column extends string>(
  columns: readonly Column[],
  project: (read: Read<Column>, cutoff: number | undefined) => ProjectedRow | undefined,
  clean = (field: string) => field.trim(),
): RowReader {
  return {
    columns: new Set(columns),
    project: (values, cutoff) =>
      project((column) => {
        const text = clean(values[column] ?? '');
        return /[\p{L}\p{N}]/u.test(text) ? text : '';
      }, cutoff),
  };
}

type Details = GenealogyRecord['details'];

/** Only the details that have a value. */
export function present(details: Record<string, Details[string] | undefined>): Details {
  return Object.fromEntries(
    Object.entries(details).filter(
      (entry): entry is [string, Details[string]] => entry[1] !== undefined && entry[1] !== '',
    ),
  );
}

/** A group of details, or undefined when none has a value. */
export function group(details: Parameters<typeof present>[0]): Details | undefined {
  const kept = present(details);
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** A date as a detail value. */
export function dated(date: GenealogyDate | undefined): Details[string] | undefined {
  if (!date) return;
  const { raw, year, month, day } = date;
  return { raw, ...(year && { year }), ...(month && { month }), ...(day && { day }) };
}

/** Place names in the given order, without blanks or repeats. */
export const joined = (...parts: string[]) => [...new Set(parts)].filter(Boolean).join(', ');

/** Index text for names in several spellings, each kept as its own run of words. */
export const wordsIndex = (...texts: string[]) =>
  [...new Set(texts.map((text) => nameTokens(text).join(' ')))].filter(Boolean).join(' ');
