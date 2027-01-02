/**
 * @fileoverview Compact columnar SQLite store, streaming ZSTD Parquet sync, verification, and query builder for the 1940 US Census.
 * @module services/mirror/us-census-1940/census-store
 */
import { mkdir, open, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';
import { internalError, invalidParams } from '@cyanheads/mcp-ts-core/errors';
import {
  type MirrorRow,
  type MirrorStore,
  type SyncGenerator,
  type SyncPage,
  sqliteMirrorStore,
} from '@cyanheads/mcp-ts-core/mirror';
import { type AsyncBuffer, type Compressors, parquetMetadataAsync, parquetRead } from 'hyparquet';
import { z } from 'zod';
import { expandLatin } from '../../genealogy/name-folding.js';
import type { RecordQuery } from '../../genealogy/records.js';
import { retryPause, SourceIdentityError } from '../download.js';
import type { MirrorQuery } from '../mirror-query-worker.js';
import type { MirrorFile } from '../mirror-sources.js';
import {
  bufferCheckedFile,
  checkedBytes,
  formatFileCheckpoint,
  initSyncResume,
  openSourceFile,
  parseSyncCursor,
  type SyncCursor,
  verifiedFileStats,
} from '../mirror-sync.js';
import {
  CENSUS_DISTRICT_STRIDE,
  CENSUS_FILE_ROW_STRIDE,
  CENSUS_HOUSEHOLD_STRIDE,
  CENSUS_PAGE_STRIDE,
  CENSUS_PARQUET_COLUMNS,
  CENSUS_SHIFTED_PAGE_THRESHOLD,
  cleanCell,
  encodeCensusRowId,
  formatCountySlug,
  formatResidence1935,
  isShiftedAgeMarker,
  packCensusFlags,
  parseCensusAge,
  type RawCensusRow,
  restoreCensusName,
  shouldWithholdCensusRow,
  startsNewHousehold,
  US_STATE_BY_CODE,
  US_STATE_BY_NAME,
} from './census-codec.js';

const extension = extname(fileURLToPath(import.meta.url));
/** Trusted path to the custom 1940 US Census query worker script (resolves `.ts` in `src/` and `.js` in `dist/`). */
export const censusWorkerPath = fileURLToPath(
  new URL(`./census-worker${extension}`, import.meta.url),
);

/** Track each store's SQLite path so per-state staging stays on the same filesystem without changing hooks. */
const storePaths = new WeakMap<MirrorStore, string>();

const zstdCompressors: Compressors = {
  ZSTD: (input: Uint8Array) => {
    const out = zstdDecompressSync(input);
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  },
};

const PARQUET_SLICE_ROWS = 16_384;
const BATCH_SIZE = 5_000;

/**
 * Compact columnar SQLite store for the 1940 US Census (~106 B/kept row, ~11 GB for ~104M eligible rows).
 * - `id INTEGER PRIMARY KEY` encodes `(file_index * 1e8 + ordinal)` (0 extra PK index).
 * - Normalized `districts` (+ `districts_fts(columnsize=0)`), `pages`, `dict` (`relation` + `birthplace`),
 *   and `households` (`first_rowid`, `last_rowid`, `withheld_count`).
 * - External-content `records_fts(first_name, last_name, columnsize=0)` maintained by triggers,
 *   keeping both incremental WAL size and final DB footprint minimal.
 */
export function createCensusStore(path: string): MirrorStore {
  const store = sqliteMirrorStore({
    path,
    table: 'records',
    primaryKey: 'id',
    columns: {
      id: 'INTEGER',
      district_id: 'INTEGER NOT NULL',
      page_id: 'INTEGER NOT NULL',
      household_id: 'INTEGER NOT NULL',
      line: 'INTEGER NOT NULL',
      last_name: 'TEXT NOT NULL',
      first_name: 'TEXT NOT NULL',
      name_as_read: 'TEXT',
      flags: 'INTEGER NOT NULL',
      name_conf_x100: 'INTEGER',
      age: 'INTEGER',
      rel_id: 'INTEGER NOT NULL',
      bp_id: 'INTEGER NOT NULL',
      res_1935: 'TEXT',
      occupation: 'TEXT',
      industry: 'TEXT',
    },
    version: 1,
    migrations: [
      {
        version: 1,
        up(handle) {
          handle.exec(`
            CREATE TABLE IF NOT EXISTS districts (
              id INTEGER PRIMARY KEY,
              state TEXT NOT NULL,
              county TEXT NOT NULL,
              ed TEXT NOT NULL,
              description TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS districts_state_idx ON districts(state);
            CREATE VIRTUAL TABLE IF NOT EXISTS districts_fts USING fts5(
              state,
              county,
              ed,
              description,
              content='districts',
              content_rowid='id',
              tokenize='unicode61 remove_diacritics 2',
              columnsize=0
            );
            CREATE TRIGGER IF NOT EXISTS districts_fts_ai AFTER INSERT ON districts BEGIN
              INSERT INTO districts_fts(rowid, state, county, ed, description)
              VALUES (new.id, new.state, new.county, new.ed, new.description);
            END;
            CREATE TRIGGER IF NOT EXISTS districts_fts_ad AFTER DELETE ON districts BEGIN
              INSERT INTO districts_fts(districts_fts, rowid, state, county, ed, description)
              VALUES ('delete', old.id, old.state, old.county, old.ed, old.description);
            END;
            CREATE TRIGGER IF NOT EXISTS districts_fts_au AFTER UPDATE ON districts
            WHEN old.id IS NOT new.id
              OR CAST(old.state AS TEXT) IS NOT CAST(new.state AS TEXT) COLLATE BINARY
              OR CAST(old.county AS TEXT) IS NOT CAST(new.county AS TEXT) COLLATE BINARY
              OR CAST(old.ed AS TEXT) IS NOT CAST(new.ed AS TEXT) COLLATE BINARY
              OR CAST(old.description AS TEXT) IS NOT CAST(new.description AS TEXT) COLLATE BINARY
            BEGIN
              INSERT INTO districts_fts(districts_fts, rowid, state, county, ed, description)
              VALUES ('delete', old.id, old.state, old.county, old.ed, old.description);
              INSERT INTO districts_fts(rowid, state, county, ed, description)
              VALUES (new.id, new.state, new.county, new.ed, new.description);
            END;

            CREATE TABLE IF NOT EXISTS pages (
              id INTEGER PRIMARY KEY,
              district_id INTEGER NOT NULL,
              path TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS dict (
              id INTEGER PRIMARY KEY,
              val TEXT NOT NULL UNIQUE
            );

            CREATE TABLE IF NOT EXISTS households (
              id INTEGER PRIMARY KEY,
              first_rowid INTEGER NOT NULL,
              last_rowid INTEGER NOT NULL,
              withheld_count INTEGER NOT NULL
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS records_fts USING fts5(
              first_name,
              last_name,
              content='records',
              content_rowid='id',
              tokenize='unicode61 remove_diacritics 2',
              columnsize=0
            );
            CREATE TRIGGER IF NOT EXISTS records_fts_ai AFTER INSERT ON records BEGIN
              INSERT INTO records_fts(rowid, first_name, last_name)
              VALUES (new.id, new.first_name, new.last_name);
            END;
            CREATE TRIGGER IF NOT EXISTS records_fts_ad AFTER DELETE ON records BEGIN
              INSERT INTO records_fts(records_fts, rowid, first_name, last_name)
              VALUES ('delete', old.id, old.first_name, old.last_name);
            END;
            CREATE TRIGGER IF NOT EXISTS records_fts_au AFTER UPDATE ON records
            WHEN old.id IS NOT new.id
              OR CAST(old.first_name AS TEXT) IS NOT CAST(new.first_name AS TEXT) COLLATE BINARY
              OR CAST(old.last_name AS TEXT) IS NOT CAST(new.last_name AS TEXT) COLLATE BINARY
            BEGIN
              INSERT INTO records_fts(records_fts, rowid, first_name, last_name)
              VALUES ('delete', old.id, old.first_name, old.last_name);
              INSERT INTO records_fts(rowid, first_name, last_name)
              VALUES (new.id, new.first_name, new.last_name);
            END;
          `);
        },
      },
    ],
  });
  storePaths.set(store, path);
  return store;
}

/** Verify compact 1940 census store completeness, SQLite/FTS5 integrity, auxiliary tables, and WAL checkpoint. */
export async function verifyCensusStore(
  store: MirrorStore,
  source: string,
  total: number,
  checkpointWal = false,
): Promise<void> {
  const status = await store.readState();
  if (
    !status.completedAt ||
    total <= 0 ||
    (await store.count()) !== total ||
    !(await store.integrityCheck()).ok
  ) {
    throw internalError(`Incomplete or invalid compact 1940 census SQLite store for ${source}.`);
  }
  const db = await store.raw();
  for (const table of [
    'districts',
    'districts_fts',
    'pages',
    'dict',
    'households',
    'records_fts',
  ]) {
    const exists =
      db
        .prepare<{ ok: number }>(
          "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .get(table) != null;
    if (!exists) {
      throw new Error(`Missing ${table} table in compact 1940 census SQLite store for ${source}.`);
    }
  }
  db.prepare('INSERT INTO records_fts(records_fts, rank) VALUES (?, ?)').run('integrity-check', 1);
  db.prepare('INSERT INTO districts_fts(districts_fts, rank) VALUES (?, ?)').run(
    'integrity-check',
    1,
  );
  const badHouseholds =
    db
      .prepare<{ ok: number }>(
        'SELECT 1 AS ok FROM households WHERE first_rowid <= 0 OR first_rowid > last_rowid OR withheld_count < 0 LIMIT 1',
      )
      .get() != null;
  if (badHouseholds) {
    throw new Error(`Invalid household range in compact 1940 census SQLite store for ${source}.`);
  }
  const badRefs =
    db
      .prepare<{ ok: number }>(
        'SELECT 1 AS ok FROM records WHERE district_id <= 0 OR page_id <= 0 OR household_id <= 0 LIMIT 1',
      )
      .get() != null;
  if (badRefs) {
    throw new Error(
      `Invalid district, page, or household reference in compact 1940 census SQLite store for ${source}.`,
    );
  }
  for (const table of ['districts', 'pages', 'households']) {
    const hasRow = db.prepare<{ ok: number }>(`SELECT 1 AS ok FROM ${table} LIMIT 1`).get() != null;
    if (!hasRow) {
      throw new Error(`Empty ${table} table in compact 1940 census SQLite store for ${source}.`);
    }
  }
  if (checkpointWal) {
    const checkpoint = db.prepare<{ busy: number }>('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (checkpoint?.busy !== 0) {
      throw new Error(`Could not checkpoint compact 1940 census SQLite store for ${source}.`);
    }
  }
}

/** Plain folded Unicode alphanumeric tokens matching FTS5 `unicode61 remove_diacritics 2`. */
function plainWordTokens(value: string): string[] {
  return (
    expandLatin(value)
      .replace(/\p{M}/gu, '')
      .normalize('NFKD')
      .toLowerCase()
      .replace(/\p{M}/gu, '')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

function requiredPlainTokens(value: string, field: string): string[] {
  const tokens = plainWordTokens(value);
  if (tokens.length === 0) {
    throw invalidParams('Mirror search terms must contain a letter or number.', {
      reason: 'empty_term',
      field,
    });
  }
  return tokens;
}

function censusNameClause(field: 'first_name' | 'last_name', name: string): string {
  const tokens = requiredPlainTokens(name, field);
  const words = tokens.map((token) => `${field} : "${token}"`).join(' AND ');
  return field === 'last_name' && tokens.length > 1
    ? `((${words}) OR last_name : "${tokens.join('')}")`
    : words;
}

/** Resolve a place filter into optional exact canonical state name and/or `districts_fts` MATCH clause. */
export function resolveCensusPlace(place: string): {
  placeMatch?: string | undefined;
  state?: string | undefined;
} {
  requiredPlainTokens(place, 'place');
  const rawParts = place
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  let state: string | undefined;
  const remaining = [...rawParts];

  const tail = remaining.at(-1);
  if (tail !== undefined) {
    const foldedTail = plainWordTokens(tail.replaceAll('.', '')).join(' ').toUpperCase();
    const matchedState = US_STATE_BY_CODE.get(foldedTail) ?? US_STATE_BY_NAME.get(foldedTail);
    if (matchedState) {
      state = matchedState;
      remaining.pop();
    }
  }

  // NARA DC metadata indexes "District of Columbia", not "Washington".
  const [onlyRemaining] = remaining;
  if (
    state === 'District of Columbia' &&
    remaining.length === 1 &&
    onlyRemaining !== undefined &&
    plainWordTokens(onlyRemaining).join(' ') === 'washington'
  ) {
    remaining.pop();
  }

  const tokens = remaining.flatMap((part) => plainWordTokens(part));
  const placeMatch =
    tokens.length > 0 ? tokens.map((token) => `"${token}"`).join(' AND ') : undefined;
  return {
    ...(state !== undefined && { state }),
    ...(placeMatch !== undefined && { placeMatch }),
  };
}

/** Translate a validated `RecordQuery` into a compact `us_census_1940` worker query. */
export function buildCensusQuery(input: RecordQuery, dbPath: string): MirrorQuery {
  const clauses: string[] = [];
  if (input.first_name !== undefined) {
    clauses.push(censusNameClause('first_name', input.first_name));
  }
  if (input.last_name !== undefined) {
    clauses.push(censusNameClause('last_name', input.last_name));
  }
  if (clauses.length === 0) {
    throw invalidParams('Supply a first_name or last_name for us_census_1940.', {
      reason: 'name_required',
    });
  }
  const place = input.place !== undefined ? resolveCensusPlace(input.place) : undefined;
  return {
    mode: 'search',
    path: dbPath,
    match: clauses.join(' AND '),
    limit: input.limit,
    offset: input.offset,
    ...(input.year_from !== undefined && { yearFrom: input.year_from }),
    ...(input.year_to !== undefined && { yearTo: input.year_to }),
    ...(input.birth_year_from !== undefined && { birthYearFrom: input.birth_year_from }),
    ...(input.birth_year_to !== undefined && { birthYearTo: input.birth_year_to }),
    storeKind: 'us_census_1940',
    ...(place !== undefined && { custom: place }),
  };
}

const naraMetadataSchema = z.object({
  name: z.string().min(1),
  abbreviation: z.string().optional(),
  county: z
    .array(
      z.object({
        name: z.string().min(1),
        'ed-summary': z
          .array(
            z.object({
              ed: z.string().min(1),
              description: z.string().nullable().optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
});

export interface ParsedNaraStateMetadata {
  districts: Map<string, { county: string; description: string }>;
  stateName: string;
}

/** Parse one NARA S3 state metadata JSON into a compact ED lookup map. */
export function parseNaraMetadataJson(rawText: string, fileName: string): ParsedNaraStateMetadata {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new SourceIdentityError(`Invalid NARA 1940 census metadata JSON in ${fileName}.`);
  }
  const result = naraMetadataSchema.safeParse(parsed);
  if (!result.success) {
    throw new SourceIdentityError(`Unexpected NARA 1940 census metadata schema in ${fileName}.`);
  }
  const districts = new Map<string, { county: string; description: string }>();
  for (const county of result.data.county ?? []) {
    for (const summary of county['ed-summary'] ?? []) {
      districts.set(summary.ed, {
        county: county.name,
        description: (summary.description ?? '').trim(),
      });
    }
  }
  return { stateName: result.data.name, districts };
}

async function openAsyncFileBuffer(
  filePath: string,
): Promise<{ buffer: AsyncBuffer; close: () => Promise<void> }> {
  const fh = await open(filePath, 'r');
  try {
    const st = await fh.stat();
    const buffer: AsyncBuffer = {
      byteLength: st.size,
      async slice(start: number, end?: number): Promise<ArrayBuffer> {
        const len = (end ?? st.size) - start;
        const ab = new ArrayBuffer(len);
        const buf = Buffer.from(ab);
        let off = 0;
        while (off < len) {
          const { bytesRead } = await fh.read(buf, off, len - off, start + off);
          if (bytesRead === 0) break;
          off += bytesRead;
        }
        return off === len ? ab : ab.slice(0, off);
      },
    };
    return { buffer, close: () => fh.close() };
  } catch (err) {
    await fh.close().catch(() => {});
    throw err;
  }
}

async function downloadVerifiedToFile(
  file: MirrorFile,
  destinationPath: string,
  signal: AbortSignal,
  attempt: number,
): Promise<void> {
  const chunks = await openSourceFile(file, signal, attempt);
  const fh = await open(destinationPath, 'w', 0o600);
  try {
    for await (const chunk of checkedBytes(file, chunks)) {
      signal.throwIfAborted();
      let written = 0;
      while (written < chunk.byteLength) {
        const res = await fh.write(chunk, written, chunk.byteLength - written);
        written += res.bytesWritten;
      }
    }
  } catch (err) {
    await fh.close().catch(() => {});
    await unlink(destinationPath).catch(() => {});
    throw err;
  }
  await fh.close();
}

async function downloadVerifiedText(
  file: MirrorFile,
  signal: AbortSignal,
  attempt: number,
): Promise<string> {
  const chunks = await openSourceFile(file, signal, attempt);
  const buffer = await bufferCheckedFile(file, chunks);
  signal.throwIfAborted();
  return buffer.toString('utf8');
}

const asStringOrNull = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

const asNumberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

function toRawCensusRow(tuple: readonly unknown[]): RawCensusRow {
  return {
    page: typeof tuple[0] === 'string' ? tuple[0] : '',
    state: typeof tuple[1] === 'string' ? tuple[1] : '',
    county: typeof tuple[2] === 'string' ? tuple[2] : '',
    district: typeof tuple[3] === 'string' ? tuple[3] : '',
    line: typeof tuple[4] === 'number' ? tuple[4] : Number(tuple[4] ?? 0),
    household: asStringOrNull(tuple[5]),
    name: asStringOrNull(tuple[6]),
    nameConf: asNumberOrNull(tuple[7]),
    relation: asStringOrNull(tuple[8]),
    sex: asStringOrNull(tuple[9]),
    raceRepaired: asStringOrNull(tuple[10]),
    age: asStringOrNull(tuple[11]),
    ageConf: asNumberOrNull(tuple[12]),
    marital: asStringOrNull(tuple[13]),
    school: asStringOrNull(tuple[14]),
    grade: asStringOrNull(tuple[15]),
    birthplace: asStringOrNull(tuple[16]),
    city1935: asStringOrNull(tuple[17]),
    county1935: asStringOrNull(tuple[18]),
    state1935: asStringOrNull(tuple[19]),
    atwork: asStringOrNull(tuple[20]),
    emergency: asStringOrNull(tuple[21]),
    seeking: asStringOrNull(tuple[22]),
    hasjob: asStringOrNull(tuple[23]),
    other: asStringOrNull(tuple[24]),
    occupation: asStringOrNull(tuple[25]),
    industry: asStringOrNull(tuple[26]),
  };
}

interface PendingAuxWrites {
  dicts: Array<{ id: number; val: string }>;
  districts: Array<{ county: string; description: string; ed: string; id: number; state: string }>;
  households: Array<{ firstRowId: number; id: number; lastRowId: number; withheldCount: number }>;
  pages: Array<{ districtId: number; id: number; path: string }>;
}

function stateStem(fileName: string): string {
  return fileName.replace(/\.(?:parquet|json)$/iu, '').toLowerCase();
}

async function flushAuxWrites(store: MirrorStore, aux: PendingAuxWrites): Promise<void> {
  if (
    aux.dicts.length === 0 &&
    aux.districts.length === 0 &&
    aux.pages.length === 0 &&
    aux.households.length === 0
  ) {
    return;
  }
  const db = await store.raw();
  db.transaction(() => {
    if (aux.dicts.length > 0) {
      const stmt = db.prepare('INSERT OR IGNORE INTO dict(id, val) VALUES (?, ?)');
      for (const entry of aux.dicts) stmt.run(entry.id, entry.val);
    }
    if (aux.districts.length > 0) {
      const stmt = db.prepare(
        `INSERT INTO districts(id, state, county, ed, description) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           state = excluded.state,
           county = excluded.county,
           ed = excluded.ed,
           description = excluded.description`,
      );
      for (const entry of aux.districts) {
        stmt.run(entry.id, entry.state, entry.county, entry.ed, entry.description);
      }
    }
    if (aux.pages.length > 0) {
      const stmt = db.prepare(
        `INSERT INTO pages(id, district_id, path) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET district_id = excluded.district_id, path = excluded.path`,
      );
      for (const entry of aux.pages) stmt.run(entry.id, entry.districtId, entry.path);
    }
    if (aux.households.length > 0) {
      const stmt = db.prepare(
        `INSERT INTO households(id, first_rowid, last_rowid, withheld_count) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           first_rowid = excluded.first_rowid,
           last_rowid = excluded.last_rowid,
           withheld_count = excluded.withheld_count`,
      );
      for (const entry of aux.households) {
        stmt.run(entry.id, entry.firstRowId, entry.lastRowId, entry.withheldCount);
      }
    }
  }, 'immediate');
  aux.dicts.length = 0;
  aux.districts.length = 0;
  aux.pages.length = 0;
  aux.households.length = 0;
}

async function* ingestStagedParquet(params: {
  cutoff: number | undefined;
  dictMap: Map<string, number>;
  earlier: ReturnType<typeof verifiedFileStats>;
  fileIndex: number;
  fileName: string;
  metadata: ParsedNaraStateMetadata;
  nextDictId: { value: number };
  parquetPath: string;
  resume: SyncCursor;
  signal: AbortSignal;
  store: MirrorStore;
}): AsyncGenerator<SyncPage> {
  const {
    cutoff,
    dictMap,
    earlier,
    fileIndex,
    fileName,
    metadata,
    nextDictId,
    parquetPath,
    resume,
    signal,
    store,
  } = params;

  const opened = await openAsyncFileBuffer(parquetPath);
  try {
    const meta = await parquetMetadataAsync(opened.buffer);
    const schemaCols = new Set(meta.schema.map((el) => el.name));
    for (const required of CENSUS_PARQUET_COLUMNS) {
      if (!schemaCols.has(required)) {
        throw new SourceIdentityError(
          `Parquet column "${required}" missing in 1940 census file ${fileName}.`,
        );
      }
    }

    const totalRows = Number(meta.num_rows);
    if (!Number.isSafeInteger(totalRows) || totalRows < 0) {
      throw new SourceIdentityError(`Invalid row count in 1940 census file ${fileName}.`);
    }

    // Pass 1 (3 lightweight columns): find column-shifted pages and each district's final slice.
    const pageBadAge = new Map<string, number>();
    const lastSliceForDistrict = new Map<string, number>();
    let sliceIndex = 0;
    for (let start = 0; start < totalRows; start += PARQUET_SLICE_ROWS, sliceIndex++) {
      signal.throwIfAborted();
      const end = Math.min(start + PARQUET_SLICE_ROWS, totalRows);
      const currentSlice = sliceIndex;
      await parquetRead({
        file: opened.buffer,
        metadata: meta,
        compressors: zstdCompressors,
        columns: ['district', 'page', 'age'],
        rowStart: start,
        rowEnd: end,
        onComplete(rows) {
          for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            if (!row) continue;
            const ed = typeof row[0] === 'string' ? row[0] : '';
            const page = typeof row[1] === 'string' ? row[1] : '';
            const age = typeof row[2] === 'string' ? row[2] : null;
            lastSliceForDistrict.set(ed, currentSlice);
            if (isShiftedAgeMarker(age)) {
              pageBadAge.set(page, (pageBadAge.get(page) ?? 0) + 1);
            }
          }
        },
      });
    }
    const shiftedPages = new Set<string>();
    for (const [page, count] of pageBadAge) {
      if (count >= CENSUS_SHIFTED_PAGE_THRESHOLD) shiftedPages.add(page);
    }
    pageBadAge.clear();

    const aux: PendingAuxWrites = { dicts: [], districts: [], households: [], pages: [] };
    const intern = (raw: string | null | undefined): number => {
      const cleaned = cleanCell(raw);
      if (!cleaned) return 0;
      const existing = dictMap.get(cleaned);
      if (existing !== undefined) return existing;
      const id = nextDictId.value++;
      dictMap.set(cleaned, id);
      aux.dicts.push({ id, val: cleaned });
      return id;
    };

    const pendingByDistrict = new Map<string, RawCensusRow[]>();
    let distSeq = 0;
    let pageSeq = 0;
    let hhSeq = 0;
    let ordinal = 0;
    let batch: MirrorRow[] = [];

    // Pass 2: stream all 27 columns in slices; flush each district as soon as its last slice finishes.
    sliceIndex = 0;
    for (let start = 0; start < totalRows; start += PARQUET_SLICE_ROWS, sliceIndex++) {
      signal.throwIfAborted();
      const end = Math.min(start + PARQUET_SLICE_ROWS, totalRows);
      await parquetRead({
        file: opened.buffer,
        metadata: meta,
        compressors: zstdCompressors,
        columns: [...CENSUS_PARQUET_COLUMNS],
        rowStart: start,
        rowEnd: end,
        onComplete(rows) {
          for (let i = 0; i < rows.length; i++) {
            const tuple = rows[i];
            if (!tuple) continue;
            const raw = toRawCensusRow(tuple);
            let bucket = pendingByDistrict.get(raw.district);
            if (!bucket) {
              bucket = [];
              pendingByDistrict.set(raw.district, bucket);
            }
            bucket.push(raw);
          }
        },
      });

      const completedEds: string[] = [];
      for (const ed of pendingByDistrict.keys()) {
        if (lastSliceForDistrict.get(ed) === sliceIndex) completedEds.push(ed);
      }
      completedEds.sort();

      for (const ed of completedEds) {
        signal.throwIfAborted();
        const drows = pendingByDistrict.get(ed);
        if (!drows) continue;
        pendingByDistrict.delete(ed);
        drows.sort((a, b) => (a.page < b.page ? -1 : a.page > b.page ? 1 : a.line - b.line));

        distSeq++;
        const districtId = fileIndex * CENSUS_DISTRICT_STRIDE + distSeq;
        const naraEd = metadata.districts.get(ed);
        const firstRow = drows[0];
        const countyName = naraEd?.county ?? (firstRow ? formatCountySlug(firstRow.county) : '');
        const description = naraEd?.description ?? '';
        let districtQueued = false;
        const queueDistrict = () => {
          if (districtQueued) return;
          districtQueued = true;
          aux.districts.push({
            id: districtId,
            state: metadata.stateName,
            county: countyName,
            ed,
            description,
          });
        };

        const pageIdByPath = new Map<string, number>();
        const queuedPages = new Set<number>();
        const resolvePageId = (path: string): number => {
          let id = pageIdByPath.get(path);
          if (id === undefined) {
            pageSeq++;
            id = fileIndex * CENSUS_PAGE_STRIDE + pageSeq;
            pageIdByPath.set(path, id);
          }
          return id;
        };

        let currentSurname = '';
        let prevHhNum = '';
        let hhFirst = 0;
        let hhLast = 0;
        let hhWithheld = 0;
        let hhRows: Array<{ pageId: number; pagePath: string; row: MirrorRow }> = [];

        const flushHousehold = () => {
          if (hhFirst === 0) {
            hhWithheld = 0;
            hhRows = [];
            return;
          }
          hhSeq++;
          const hhId = fileIndex * CENSUS_HOUSEHOLD_STRIDE + hhSeq;
          const lastOrdinal = hhLast - fileIndex * CENSUS_FILE_ROW_STRIDE;
          if (lastOrdinal > resume.ordinal) {
            queueDistrict();
            for (const item of hhRows) {
              if (!queuedPages.has(item.pageId)) {
                queuedPages.add(item.pageId);
                aux.pages.push({ id: item.pageId, districtId, path: item.pagePath });
              }
              item.row.household_id = hhId;
              batch.push(item.row);
            }
            aux.households.push({
              id: hhId,
              firstRowId: hhFirst,
              lastRowId: hhLast,
              withheldCount: hhWithheld,
            });
          }
          hhFirst = 0;
          hhLast = 0;
          hhWithheld = 0;
          hhRows = [];
        };

        for (const row of drows) {
          const hhBoundary = startsNewHousehold(row.relation, row.household, prevHhNum);
          if (hhBoundary.isNew) {
            flushHousehold();
            if (batch.length >= BATCH_SIZE) {
              await flushAuxWrites(store, aux);
              yield {
                records: batch,
                cursor: JSON.stringify({ file: fileIndex, ordinal, accepted: ordinal }),
              };
              batch = [];
            }
          }
          prevHhNum = hhBoundary.nextHouseholdNum;

          const restored = restoreCensusName(row.name, row.relation, currentSurname);
          if (!restored) continue;
          currentSurname = restored.nextSurname;

          const pageShifted = shiftedPages.has(row.page);
          if (shouldWithholdCensusRow(row, pageShifted, cutoff)) {
            hhWithheld++;
            continue;
          }

          const pageId = resolvePageId(row.page);
          ordinal++;
          const rowId = encodeCensusRowId(fileIndex, ordinal);
          if (hhFirst === 0) hhFirst = rowId;
          hhLast = rowId;

          const parsedAge = parseCensusAge(row.age);
          const storedAge: number | string | null =
            parsedAge.kind === 'int'
              ? parsedAge.value
              : parsedAge.kind === 'fraction'
                ? parsedAge.raw
                : null;
          const flags = packCensusFlags(restored.inferred, row.sex, row.raceRepaired, row.marital);
          const relId = intern(row.relation);
          const bpId = intern(row.birthplace);

          hhRows.push({
            pageId,
            pagePath: row.page,
            row: {
              id: rowId,
              district_id: districtId,
              page_id: pageId,
              household_id: 0,
              line: row.line,
              last_name: restored.lastName,
              first_name: restored.firstName,
              name_as_read: restored.nameAsRead,
              flags,
              name_conf_x100: row.nameConf !== null ? Math.round(row.nameConf * 100) : null,
              age: storedAge,
              rel_id: relId,
              bp_id: bpId,
              res_1935: formatResidence1935(row.city1935, row.county1935, row.state1935),
              occupation: cleanCell(row.occupation),
              industry: cleanCell(row.industry),
            },
          });
        }
        flushHousehold();

        if (batch.length >= BATCH_SIZE) {
          await flushAuxWrites(store, aux);
          yield {
            records: batch,
            cursor: JSON.stringify({ file: fileIndex, ordinal, accepted: ordinal }),
          };
          batch = [];
        }
      }
    }

    if (ordinal < resume.ordinal) {
      throw new SourceIdentityError(
        `Download resume position exceeded kept row count for ${fileName}.`,
      );
    }
    await flushAuxWrites(store, aux);
    yield {
      records: batch,
      cursor: JSON.stringify({ file: fileIndex + 1, ordinal: 0, accepted: 0 }),
      checkpoint: formatFileCheckpoint([...earlier, { input: totalRows, accepted: ordinal }]),
    };
  } finally {
    await opened.close();
  }
}

/**
 * Create the streaming, bounded-memory `SyncGenerator` for `us_census_1940`.
 * Downloads one state's auxiliary JSON and ZSTD Parquet file at a time (unlinking the staged Parquet
 * file immediately after ingestion so peak temp disk stays <= 600 MB), enforces exact `bytes` and
 * `sha256`/`md5`, and resumes cleanly across state files and household-aligned checkpoints.
 */
export function createCensusSync(
  files: readonly MirrorFile[],
  auxiliaryFiles: readonly MirrorFile[],
  store: MirrorStore,
  cutoff: number | undefined,
): SyncGenerator {
  return async function* ({ cursor, checkpoint, signal }) {
    let { resume, earlier } = initSyncResume(cursor, checkpoint, files.length);

    const auxByStem = new Map<string, MirrorFile>();
    for (const aux of auxiliaryFiles) {
      auxByStem.set(stateStem(aux.name), aux);
    }

    // Reload any interned dictionary entries committed prior to resume.
    const db = await store.raw();
    const dictMap = new Map<string, number>();
    let maxDictId = 0;
    for (const row of db.prepare<{ id: number; val: string }>('SELECT id, val FROM dict').all()) {
      dictMap.set(row.val, row.id);
      if (row.id > maxDictId) maxDictId = row.id;
    }
    const nextDictId = { value: maxDictId + 1 };

    const dbPath = storePaths.get(store);
    const stageDir = dbPath
      ? join(dirname(dbPath), '.us_census_1940_stage')
      : join(tmpdir(), `us_census_1940_stage_${process.pid}`);
    await mkdir(stageDir, { recursive: true, mode: 0o700 });

    try {
      for (const [index, file] of files.entries()) {
        signal.throwIfAborted();
        if (index < resume.file) continue;
        const auxFile = auxByStem.get(stateStem(file.name));
        if (!auxFile) {
          throw new SourceIdentityError(
            `Missing NARA 1940 census metadata auxiliary file for ${file.name}.`,
          );
        }

        const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_800_000)]);
        const stagePath = join(stageDir, `${file.name}.part`);
        try {
          let metadata: ParsedNaraStateMetadata | undefined;
          for (let attempt = 0; ; attempt++) {
            try {
              const attemptSignal = AbortSignal.any([deadline, AbortSignal.timeout(1_800_000)]);
              const rawJson = await downloadVerifiedText(auxFile, attemptSignal, attempt);
              metadata = parseNaraMetadataJson(rawJson, auxFile.name);
              break;
            } catch (err) {
              await retryPause(err, attempt, deadline);
            }
          }

          for (let attempt = 0; ; attempt++) {
            try {
              const attemptSignal = AbortSignal.any([deadline, AbortSignal.timeout(3_600_000)]);
              await downloadVerifiedToFile(file, stagePath, attemptSignal, attempt);
              break;
            } catch (err) {
              await retryPause(err, attempt, deadline);
            }
          }

          for await (const page of ingestStagedParquet({
            cutoff,
            dictMap,
            earlier,
            fileIndex: index,
            fileName: file.name,
            metadata,
            nextDictId,
            parquetPath: stagePath,
            resume,
            signal: deadline,
            store,
          })) {
            yield page;
            if (page.cursor) resume = parseSyncCursor(page.cursor);
            if (page.checkpoint) earlier = verifiedFileStats(page.checkpoint);
          }
        } finally {
          await unlink(stagePath).catch(() => {});
        }
      }
    } finally {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    }
  };
}
