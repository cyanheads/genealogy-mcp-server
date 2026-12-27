/**
 * @fileoverview One-shot SQLite query subprocess for the compact columnar US SSDI mirror store.
 * @module services/mirror/us-ssdi/ssdi-worker
 */
import { realpathSync } from 'node:fs';
import { extname } from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { MirrorSearchResult, MirrorSearchRow } from '../mirror-query-worker.js';
import type { CompactSsdiRow } from './ssdi-codec.js';

const extension = extname(fileURLToPath(import.meta.url));
const { openImmutableDatabase, runWorkerMain } = (await import(
  new URL(`../mirror-query-worker${extension}`, import.meta.url).href
)) as typeof import('../mirror-query-worker.js');
const { stateLabelByCode } = (await import(
  new URL(`./ssa-areas${extension}`, import.meta.url).href
)) as typeof import('./ssa-areas.js');
const { decodeSsdiFileIndex, materializeSsdiRecord } = (await import(
  new URL(`./ssdi-codec${extension}`, import.meta.url).href
)) as typeof import('./ssdi-codec.js');

const ssdiRequestSchema = z.object({
  mode: z.literal('search').optional(),
  path: z.string(),
  match: z.string().min(1),
  limit: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  yearFrom: z.number().int().optional(),
  yearTo: z.number().int().optional(),
  birthYearFrom: z.number().int().optional(),
  birthYearTo: z.number().int().optional(),
  storeKind: z.literal('us_ssdi').optional(),
  custom: z
    .object({
      stateCodes: z.array(z.number().int().nonnegative()).optional(),
    })
    .optional(),
});

export type SsdiWorkerQuery = z.infer<typeof ssdiRequestSchema>;

/**
 * Query a published immutable compact SSDI store using integer `death_date`, `birth_date`, and
 * `state_code` filters (no `json_extract`) and materialize `GenealogyRecord` JSON on read.
 */
export function executeSsdiSearchQuery(raw: unknown): MirrorSearchResult {
  const { path, match, limit, offset, yearFrom, yearTo, birthYearFrom, birthYearTo, custom } =
    ssdiRequestSchema.parse(raw);

  const stateCodes = custom?.stateCodes;
  if (stateCodes !== undefined && stateCodes.length === 0) {
    return { total: 0, rows: [] };
  }

  using db = openImmutableDatabase(path);
  const args: SQLInputValue[] = [match];
  const clauses: string[] = [];

  if (yearFrom !== undefined) {
    clauses.push('records.death_date >= ?');
    args.push(yearFrom * 10000);
  }
  if (yearTo !== undefined) {
    clauses.push('records.death_date >= 10000 AND records.death_date <= ?');
    args.push(yearTo * 10000 + 9999);
  }
  if (birthYearFrom !== undefined) {
    clauses.push('records.birth_date >= ?');
    args.push(birthYearFrom * 10000);
  }
  if (birthYearTo !== undefined) {
    clauses.push('records.birth_date >= 10000 AND records.birth_date <= ?');
    args.push(birthYearTo * 10000 + 9999);
  }
  if (stateCodes !== undefined && stateCodes.length > 0) {
    const [singleCode] = stateCodes;
    if (stateCodes.length === 1 && singleCode !== undefined) {
      clauses.push('records.state_code = ?');
      args.push(singleCode);
    } else {
      clauses.push(`records.state_code IN (${stateCodes.map(() => '?').join(', ')})`);
      args.push(...stateCodes);
    }
  }

  const hasRecordFilters = clauses.length > 0;
  const from = hasRecordFilters
    ? `FROM records_fts CROSS JOIN records ON records.id = records_fts.rowid WHERE records_fts MATCH ? AND ${clauses.join(' AND ')}`
    : 'FROM records_fts WHERE records_fts MATCH ?';

  const totalRow = db.prepare(`SELECT COUNT(*) AS total ${from}`).get(...args) as
    | { total?: unknown }
    | null
    | undefined;
  const total = totalRow != null ? totalRow.total : undefined;
  if (typeof total !== 'number') {
    throw new Error('SSDI mirror count did not return a number.');
  }
  if (total <= offset || limit === 0) {
    return { total, rows: [] };
  }

  const compactRows = db
    .prepare(
      `SELECT records.id, records.last_name, records.first_name, records.middle_name,
              records.suffix, records.death_date, records.birth_date, records.state_code, records.proof_code
       FROM (SELECT records_fts.rowid AS row_id ${from} ORDER BY records_fts.rowid LIMIT ? OFFSET ?) AS page
       CROSS JOIN records ON records.id = page.row_id
       ORDER BY records.id`,
    )
    .all(...args, limit, offset) as unknown as CompactSsdiRow[];

  const rows: MirrorSearchRow[] = compactRows.map((row) => ({
    body: JSON.stringify(materializeSsdiRecord(row, stateLabelByCode)),
    file_index: decodeSsdiFileIndex(row.id),
    duplicate_file_index: null,
  }));
  return { total, rows };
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
  await runWorkerMain(executeSsdiSearchQuery);
}
