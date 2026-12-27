/** @fileoverview One-shot SQLite query subprocess for a pinned published snapshot. */

import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const requestSchema = z.object({
  path: z.string(),
  match: z.string(),
  /** Rows that also match this come before the others. */
  leading: z.string().optional(),
  limit: z.number().int(),
  offset: z.number().int(),
  yearFrom: z.number().int().optional(),
  yearTo: z.number().int().optional(),
  birthYearFrom: z.number().int().optional(),
  birthYearTo: z.number().int().optional(),
});

export type MirrorQuery = z.infer<typeof requestSchema>;

function query({
  path,
  match,
  leading,
  limit,
  offset,
  yearFrom,
  yearTo,
  birthYearFrom,
  birthYearTo,
}: MirrorQuery) {
  const location = pathToFileURL(path);
  // Publication checkpoints and closes the store before exposing it. The
  // caller pins that immutable generation through this process's exit.
  location.searchParams.set('immutable', '1');
  using db = new DatabaseSync(location, { readOnly: true });
  const args: SQLInputValue[] = [match];
  let from = 'FROM records_fts WHERE records_fts MATCH ?';
  if (
    yearFrom !== undefined ||
    yearTo !== undefined ||
    birthYearFrom !== undefined ||
    birthYearTo !== undefined
  ) {
    from =
      'FROM records_fts CROSS JOIN records ON records.rowid = records_fts.rowid WHERE records_fts MATCH ?';
    if (yearFrom !== undefined) {
      from += ' AND records.year >= ?';
      args.push(yearFrom);
    }
    if (yearTo !== undefined) {
      from += ' AND records.year <= ?';
      args.push(yearTo);
    }
    if (birthYearFrom !== undefined) {
      from += " AND json_extract(records.body, '$.details.birth_date.year') >= ?";
      args.push(birthYearFrom);
    }
    if (birthYearTo !== undefined) {
      from += " AND json_extract(records.body, '$.details.birth_date.year') <= ?";
      args.push(birthYearTo);
    }
  }
  const total = db.prepare(`SELECT COUNT(*) AS total ${from}`).get(...args)?.total;
  if (typeof total !== 'number') throw new Error('Mirror count did not return a number.');
  const later =
    leading === undefined
      ? ''
      : ', records_fts.rowid NOT IN (SELECT rowid FROM records_fts WHERE records_fts MATCH ?) AS later';
  const order = later && 'later, ';
  const rows =
    total > offset
      ? db
          .prepare(
            `SELECT body, file_index, duplicate_file_index
             FROM (SELECT records_fts.rowid AS id${later} ${from}
                   ORDER BY ${order}records_fts.rowid LIMIT ? OFFSET ?) AS page
             CROSS JOIN records ON records.rowid = page.id
             ORDER BY ${order}records.rowid`,
          )
          .all(...(leading === undefined ? [] : [leading]), ...args, limit, offset)
      : [];
  return { total, rows };
}

const request = requestSchema.parse(JSON.parse(await text(process.stdin)));
process.stdout.write(JSON.stringify(query(request)));
