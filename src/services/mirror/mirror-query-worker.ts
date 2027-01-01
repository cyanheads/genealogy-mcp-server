/**
 * @fileoverview One-shot SQLite query subprocess for a pinned published snapshot.
 * @module services/mirror/mirror-query-worker
 */
import { realpathSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { text } from 'node:stream/consumers';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';

const searchRequestSchema = z
  .object({
    mode: z.literal('search').optional(),
    path: z.string(),
    match: z.string().optional(),
    /** FTS5 expression over `record_parties_fts` enforcing same-party matching on multi-party stores. */
    partyMatch: z.string().optional(),
    /** Rows that also match this come before the others. */
    leading: z.string().optional(),
    limit: z.number().int(),
    offset: z.number().int(),
    yearFrom: z.number().int().optional(),
    yearTo: z.number().int().optional(),
    birthYearFrom: z.number().int().optional(),
    birthYearTo: z.number().int().optional(),
    /** Optional store kind + parameters passed to a custom worker entry point (e.g. `us_ssdi`). */
    storeKind: z.string().optional(),
    custom: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (value) =>
      value.match !== undefined || value.partyMatch !== undefined || value.storeKind !== undefined,
    { message: 'Mirror query requires match, partyMatch, or storeKind.' },
  );

const recordRequestSchema = z.object({
  mode: z.literal('record'),
  dbPath: z.string(),
  recordId: z.string(),
});

const workerRequestSchema = z.union([recordRequestSchema, searchRequestSchema]);

export type MirrorQuery = z.infer<typeof searchRequestSchema>;
export type MirrorRecordQuery = z.infer<typeof recordRequestSchema>;
export type MirrorWorkerRequest = z.infer<typeof workerRequestSchema>;

export interface MirrorSearchRow {
  body: string;
  duplicate_file_index: number | null;
  file_index: number;
}

export interface MirrorSearchResult {
  rows: MirrorSearchRow[];
  total: number;
  /** Matching rows excluded only because the event year is missing. */
  undated?: number | undefined;
}

export type MirrorRecordResult = { body: string; found: true } | { found: false };

/**
 * Open a published immutable SQLite store read-only. Publication checkpoints and closes the store
 * before exposing it; the caller pins that immutable generation through this process's exit.
 */
export function openImmutableDatabase(path: string): DatabaseSync {
  const location = pathToFileURL(path);
  location.searchParams.set('immutable', '1');
  return new DatabaseSync(location, { readOnly: true });
}

/** Execute a standard or multi-party FTS5 search against an immutable published SQLite store. */
export function executeSearchQuery({
  path,
  match,
  partyMatch,
  leading,
  limit,
  offset,
  yearFrom,
  yearTo,
  birthYearFrom,
  birthYearTo,
}: MirrorQuery): MirrorSearchResult {
  using db = openImmutableDatabase(path);
  const filterArgs: SQLInputValue[] = [];
  const years: string[] = [];
  if (yearFrom !== undefined) {
    years.push('records.year >= ?');
    filterArgs.push(yearFrom);
  }
  if (yearTo !== undefined) {
    years.push('records.year <= ?');
    filterArgs.push(yearTo);
  }
  const byYear = years.length > 0;
  const clauses = byYear ? [`(records.year IS NULL OR (${years.join(' AND ')}))`] : [];
  // An age gives two possible birth years. Either endpoint can intersect the requested interval.
  const born = "json_extract(records.body, '$.details.birth_date.year')";
  const estimated = "json_extract(records.body, '$.details.estimated_birth_year')";
  if (birthYearFrom !== undefined) {
    clauses.push(`coalesce(${born}, cast(substr(${estimated}, -4) AS INTEGER)) >= ?`);
    filterArgs.push(birthYearFrom);
  }
  if (birthYearTo !== undefined) {
    clauses.push(`coalesce(${born}, cast(substr(${estimated}, 1, 4) AS INTEGER)) <= ?`);
    filterArgs.push(birthYearTo);
  }
  const filtered = clauses.length > 0;
  const where = clauses.join(' AND ');
  const onlyDated = byYear ? ' AND records.year IS NOT NULL' : '';

  // Count both populations in the same FTS scan, after applying any independent birth-year bounds.
  function count(from: string, args: SQLInputValue[], cte = '') {
    const fields = byYear
      ? 'COUNT(records.year) AS total, COUNT(*) - COUNT(records.year) AS undated'
      : 'COUNT(*) AS total';
    const row = db.prepare(`${cte} SELECT ${fields} ${from}`).get(...args);
    if (typeof row?.total !== 'number' || (byYear && typeof row.undated !== 'number'))
      throw new Error('Mirror count did not return a number.');
    return {
      total: row.total,
      ...(typeof row.undated === 'number' && row.undated > 0 && { undated: row.undated }),
    };
  }
  if (partyMatch !== undefined) {
    const args: SQLInputValue[] = [partyMatch];
    let cte =
      'WITH matched(id) AS (SELECT DISTINCT rp.record_rowid FROM record_parties_fts JOIN record_parties AS rp ON rp.id = record_parties_fts.rowid WHERE record_parties_fts MATCH ?';
    if (match !== undefined) {
      cte += ' INTERSECT SELECT rowid FROM records_fts WHERE records_fts MATCH ?';
      args.push(match);
    }
    cte += ')';
    args.push(...filterArgs);
    const counted = filtered
      ? `FROM matched JOIN records ON records.rowid = matched.id WHERE ${where}`
      : 'FROM matched';
    const counts = count(counted, args, cte);
    const from = counted + onlyDated;
    const rows =
      counts.total > offset
        ? (db
            .prepare(
              `${cte}
               SELECT records.body, records.file_index, records.duplicate_file_index
               FROM (SELECT matched.id ${from} ORDER BY matched.id LIMIT ? OFFSET ?) AS page
               JOIN records ON records.rowid = page.id
               ORDER BY records.rowid`,
            )
            .all(...args, limit, offset) as unknown as MirrorSearchRow[])
        : [];
    return { ...counts, rows };
  }

  if (match === undefined) throw new Error('Mirror query requires match or partyMatch.');
  const args: SQLInputValue[] = [match, ...filterArgs];
  const counted = filtered
    ? `FROM records_fts CROSS JOIN records ON records.rowid = records_fts.rowid WHERE records_fts MATCH ? AND ${where}`
    : 'FROM records_fts WHERE records_fts MATCH ?';
  const counts = count(counted, args);
  const from = counted + onlyDated;
  const later =
    leading === undefined
      ? ''
      : ', records_fts.rowid NOT IN (SELECT rowid FROM records_fts WHERE records_fts MATCH ?) AS later';
  const order = later && 'later, ';
  const rows =
    counts.total > offset
      ? (db
          .prepare(
            `SELECT body, file_index, duplicate_file_index
             FROM (SELECT records_fts.rowid AS id${later} ${from}
                   ORDER BY ${order}records_fts.rowid LIMIT ? OFFSET ?) AS page
             CROSS JOIN records ON records.rowid = page.id
             ORDER BY ${order}records.rowid`,
          )
          .all(
            ...(leading === undefined ? [] : [leading]),
            ...args,
            limit,
            offset,
          ) as unknown as MirrorSearchRow[])
      : [];
  return { ...counts, rows };
}

/** Look up one full archival case record by its primary key from `case_records`. */
export function executeRecordQuery({ dbPath, recordId }: MirrorRecordQuery): MirrorRecordResult {
  using db = openImmutableDatabase(dbPath);
  const row = db.prepare('SELECT body FROM case_records WHERE record_id = ?').get(recordId) as
    | { body?: unknown }
    | null
    | undefined;
  return row != null && typeof row.body === 'string'
    ? { found: true, body: row.body }
    : { found: false };
}

/** Dispatch a validated worker request to either record lookup or FTS search. */
export function executeWorkerRequest(request: MirrorWorkerRequest) {
  return request.mode === 'record' ? executeRecordQuery(request) : executeSearchQuery(request);
}

/** Read one JSON request from stdin, run `execute`, and write the JSON response to stdout. */
export async function runWorkerMain(execute: (raw: unknown) => unknown): Promise<void> {
  const payload = JSON.parse(await text(process.stdin)) as unknown;
  process.stdout.write(JSON.stringify(execute(payload)));
}

function isMainModule(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(entry);
  } catch {
    return false;
  }
}

if (isMainModule(import.meta.url)) {
  await runWorkerMain((raw) => executeWorkerRequest(workerRequestSchema.parse(raw)));
}
