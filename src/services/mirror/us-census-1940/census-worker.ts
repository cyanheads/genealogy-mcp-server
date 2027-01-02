/**
 * @fileoverview One-shot SQLite query subprocess for the compact columnar 1940 US Census mirror store.
 * @module services/mirror/us-census-1940/census-worker
 */
import { realpathSync } from 'node:fs';
import { extname } from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { MirrorSearchResult, MirrorSearchRow } from '../mirror-query-worker.js';
import type { CompactCensusRow, CompactHouseholdMember } from './census-codec.js';

const extension = extname(fileURLToPath(import.meta.url));
const { openImmutableDatabase, runWorkerMain } = (await import(
  new URL(`../mirror-query-worker${extension}`, import.meta.url).href
)) as typeof import('../mirror-query-worker.js');
const { CENSUS_FULL_HOUSEHOLD_MAX, CENSUS_YEAR, decodeCensusFileIndex, materializeCensusRecord } =
  (await import(
    new URL(`./census-codec${extension}`, import.meta.url).href
  )) as typeof import('./census-codec.js');

const censusRequestSchema = z.object({
  mode: z.literal('search').optional(),
  path: z.string(),
  match: z.string().min(1),
  limit: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  yearFrom: z.number().int().optional(),
  yearTo: z.number().int().optional(),
  birthYearFrom: z.number().int().optional(),
  birthYearTo: z.number().int().optional(),
  storeKind: z.literal('us_census_1940').optional(),
  custom: z
    .object({
      placeMatch: z.string().min(1).optional(),
      state: z.string().min(1).optional(),
    })
    .optional(),
});

export type CensusWorkerQuery = z.infer<typeof censusRequestSchema>;

const INLINE_DISTRICT_LIMIT = 64;

/**
 * Query a published immutable compact 1940 US Census store using FTS5 name matching, district
 * place matching, and integer age-derived birth-year bounds, then hydrate each matched row's
 * visible household in line order.
 */
export function executeCensusSearchQuery(raw: unknown): MirrorSearchResult {
  const { path, match, limit, offset, yearFrom, yearTo, birthYearFrom, birthYearTo, custom } =
    censusRequestSchema.parse(raw);

  if (
    (yearFrom !== undefined && yearFrom > CENSUS_YEAR) ||
    (yearTo !== undefined && yearTo < CENSUS_YEAR)
  ) {
    return { total: 0, rows: [] };
  }

  using db = openImmutableDatabase(path);
  const args: SQLInputValue[] = [match];
  const joins: string[] = [];
  const clauses: string[] = [];

  const state = custom?.state;
  const placeMatch = custom?.placeMatch;

  if (placeMatch !== undefined) {
    const matchedDistricts = (
      state !== undefined
        ? db
            .prepare(
              `SELECT d.id
               FROM districts_fts f
               JOIN districts d ON d.id = f.rowid
               WHERE districts_fts MATCH ? AND d.state = ?`,
            )
            .all(placeMatch, state)
        : db
            .prepare('SELECT rowid AS id FROM districts_fts WHERE districts_fts MATCH ?')
            .all(placeMatch)
    ) as Array<{ id: number }>;

    if (matchedDistricts.length === 0) {
      return { total: 0, rows: [] };
    }
    const [onlyDistrict] = matchedDistricts;
    if (matchedDistricts.length === 1 && onlyDistrict !== undefined) {
      clauses.push('records.district_id = ?');
      args.push(onlyDistrict.id);
    } else if (matchedDistricts.length <= INLINE_DISTRICT_LIMIT) {
      clauses.push(`records.district_id IN (${matchedDistricts.map(() => '?').join(', ')})`);
      for (const d of matchedDistricts) args.push(d.id);
    } else {
      clauses.push('records.district_id IN (SELECT +value FROM json_each(?))');
      args.push(JSON.stringify(matchedDistricts.map((d) => d.id)));
    }
  } else if (state !== undefined) {
    joins.push('CROSS JOIN districts d ON d.id = records.district_id');
    clauses.push('d.state = ?');
    args.push(state);
  }

  /**
   * An age `A` on April 1, 1940 implies birth in `[1940 - A - 1, 1940 - A]`.
   * - `birthYearFrom`: interval upper bound `1940 - A >= birthYearFrom` => `A <= 1940 - birthYearFrom`.
   * - `birthYearTo`: interval lower bound `1940 - A - 1 <= birthYearTo` => `A >= 1939 - birthYearTo`.
   * In local unprotected stores, infant fractions (`6/12`) stored as TEXT represent age 0 (`1939–1940`).
   */
  if (birthYearFrom !== undefined) {
    const maxAge = CENSUS_YEAR - birthYearFrom;
    clauses.push(
      `((typeof(records.age) = 'integer' AND records.age <= ?) OR (typeof(records.age) = 'text' AND 0 <= ?))`,
    );
    args.push(maxAge, maxAge);
  }
  if (birthYearTo !== undefined) {
    const minAge = CENSUS_YEAR - 1 - birthYearTo;
    clauses.push(
      `((typeof(records.age) = 'integer' AND records.age >= ?) OR (typeof(records.age) = 'text' AND 0 >= ?))`,
    );
    args.push(minAge, minAge);
  }

  const hasRecordFilters = joins.length > 0 || clauses.length > 0;
  const from = hasRecordFilters
    ? `FROM records_fts CROSS JOIN records ON records.id = records_fts.rowid ${joins.join(' ')} WHERE records_fts MATCH ? AND ${clauses.join(' AND ')}`
    : 'FROM records_fts WHERE records_fts MATCH ?';

  const totalRow = db.prepare(`SELECT COUNT(*) AS total ${from}`).get(...args) as
    | { total?: unknown }
    | null
    | undefined;
  const total = totalRow != null ? totalRow.total : undefined;
  if (typeof total !== 'number') {
    throw new Error('1940 census mirror count did not return a number.');
  }
  if (total <= offset || limit === 0) {
    return { total, rows: [] };
  }

  const compactRows = db
    .prepare(
      `SELECT r.id, r.district_id, r.page_id, r.household_id, r.line, r.last_name, r.first_name,
              r.name_as_read, r.flags, r.name_conf_x100, r.age, r.rel_id, r.bp_id,
              r.res_1935, r.occupation, r.industry,
              d.state, d.county, d.ed, d.description,
              p.path,
              h.first_rowid, h.last_rowid, h.withheld_count
       FROM (SELECT records_fts.rowid AS row_id ${from} ORDER BY records_fts.rowid LIMIT ? OFFSET ?) AS page
       CROSS JOIN records r ON r.id = page.row_id
       JOIN districts d ON d.id = r.district_id
       JOIN pages p ON p.id = r.page_id
       JOIN households h ON h.id = r.household_id
       ORDER BY r.id`,
    )
    .all(...args, limit, offset) as unknown as CompactCensusRow[];

  const hhProbeStmt = db.prepare(
    `SELECT line, first_name, last_name, name_as_read, flags, age, rel_id
     FROM records
     WHERE id BETWEEN ? AND ? AND household_id = ?
     ORDER BY id
     LIMIT ?`,
  );
  const hhCountStmt = db.prepare(
    `SELECT COUNT(*) AS total
     FROM records
     WHERE id BETWEEN ? AND ? AND household_id = ?`,
  );
  const hhPageStmt = db.prepare(
    `SELECT line, first_name, last_name, name_as_read, flags, age, rel_id
     FROM records
     WHERE id BETWEEN ? AND ? AND household_id = ? AND page_id = ?
     ORDER BY id`,
  );

  type HouseholdCacheEntry =
    | { kind: 'full'; members: CompactHouseholdMember[] }
    | {
        kind: 'oversized';
        pages: Map<number, CompactHouseholdMember[]>;
        visibleTotal: number;
      };
  const householdCache = new Map<number, HouseholdCacheEntry>();
  const neededDictIds = new Set<number>();

  for (const row of compactRows) {
    if (row.rel_id > 0) neededDictIds.add(row.rel_id);
    if (row.bp_id > 0) neededDictIds.add(row.bp_id);
    let entry = householdCache.get(row.household_id);
    if (!entry) {
      const probe = hhProbeStmt.all(
        row.first_rowid,
        row.last_rowid,
        row.household_id,
        CENSUS_FULL_HOUSEHOLD_MAX + 1,
      ) as unknown as CompactHouseholdMember[];
      if (probe.length <= CENSUS_FULL_HOUSEHOLD_MAX) {
        entry = { kind: 'full', members: probe };
        for (const m of probe) {
          if (m.rel_id > 0) neededDictIds.add(m.rel_id);
        }
      } else {
        const countRow = hhCountStmt.get(row.first_rowid, row.last_rowid, row.household_id) as
          | { total?: unknown }
          | null
          | undefined;
        const visibleTotal = typeof countRow?.total === 'number' ? countRow.total : probe.length;
        entry = { kind: 'oversized', visibleTotal, pages: new Map() };
      }
      householdCache.set(row.household_id, entry);
    }
    if (entry.kind === 'oversized' && !entry.pages.has(row.page_id)) {
      const pageMembers = hhPageStmt.all(
        row.first_rowid,
        row.last_rowid,
        row.household_id,
        row.page_id,
      ) as unknown as CompactHouseholdMember[];
      entry.pages.set(row.page_id, pageMembers);
      for (const m of pageMembers) {
        if (m.rel_id > 0) neededDictIds.add(m.rel_id);
      }
    }
  }

  const dictById = new Map<number, string>();
  if (neededDictIds.size > 0) {
    const ids = [...neededDictIds];
    const dictRows = db
      .prepare('SELECT id, val FROM dict WHERE id IN (SELECT +value FROM json_each(?))')
      .all(JSON.stringify(ids)) as Array<{ id: number; val: string }>;
    for (const d of dictRows) dictById.set(d.id, d.val);
  }
  const lookupDict = (id: number) => dictById.get(id);

  const rows: MirrorSearchRow[] = compactRows.map((row) => {
    const entry = householdCache.get(row.household_id);
    const members =
      entry?.kind === 'oversized' ? (entry.pages.get(row.page_id) ?? []) : (entry?.members ?? []);
    const visibleTotal = entry?.kind === 'oversized' ? entry.visibleTotal : undefined;
    return {
      body: JSON.stringify(materializeCensusRecord(row, members, lookupDict, visibleTotal)),
      file_index: decodeCensusFileIndex(row.id),
      duplicate_file_index: null,
    };
  });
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
  await runWorkerMain(executeCensusSearchQuery);
}
