/**
 * @fileoverview Compact columnar SQLite store, streaming ZIP sync, verification, and query builder for US SSDI.
 * @module services/mirror/us-ssdi/ssdi-store
 */
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { internalError, invalidParams } from '@cyanheads/mcp-ts-core/errors';
import {
  type MirrorRow,
  type MirrorStore,
  type SyncGenerator,
  type SyncPage,
  sqliteMirrorStore,
} from '@cyanheads/mcp-ts-core/mirror';
import { z } from 'zod';
import { expandLatin } from '../../genealogy/name-folding.js';
import type { RecordQuery } from '../../genealogy/records.js';
import { retryPause, SourceIdentityError } from '../download.js';
import type { MirrorQuery } from '../mirror-query-worker.js';
import type { MirrorFile } from '../mirror-sources.js';
import { formatFileCheckpoint, openSourceFile, verifiedFileStats } from '../mirror-sync.js';
import { isPublisherItem } from '../publisher-files.js';
import { readFixedLines, streamSingleZipMember } from '../zip-member.js';
import { parseSsdiLine, SSDI_LINE_BYTES } from './parse-line.js';
import { resolveSsaStateCodes } from './ssa-areas.js';

const extension = extname(fileURLToPath(import.meta.url));
/** Trusted path to the custom US SSDI query worker script (resolves `.ts` in `src/` and `.js` in `dist/`). */
export const ssdiWorkerPath = fileURLToPath(new URL(`./ssdi-worker${extension}`, import.meta.url));

/** Reviewed uncompressed IEEE CRC-32 values for the three official May 2013 DMF ZIP members. */
export const usSsdiReviewedCrc32 = new Map<string, number>([
  ['Death Master File 31 May 2013 ssdm1.zip:b3eb4a1f67aef4134edab3be4f3cdc2b', 0xb241debf],
  ['Death Master File 31 May 2013 ssdm2.zip:ac1c3d04af2431266a7111de8bddd194', 0xcd7008c9],
  ['Death Master File 31 May 2013 ssdm3.zip:fe8115d3e946f5374d8d7a8d5089d24b', 0xb1bd0a56],
]);

/**
 * Compact columnar SQLite store for 87.7M US SSDI rows (~8–9.5 GB total vs ~37–45 GB JSON store).
 * - `id INTEGER PRIMARY KEY` is an alias for `rowid` encoding `(file_index, ordinal)` (0 extra PK index).
 * - Raw trimmed ASCII name columns with external-content FTS5 on `(first_name, last_name)` only.
 * - Packed 4-byte `YYYYMMDD` `death_date` and `birth_date` integers + 1-byte `state_code`/`proof_code`.
 * - Zero `body` JSON column; `ssdi-worker.ts` materializes `GenealogyRecord` JSON on read.
 */
export function createSsdiStore(path: string): MirrorStore {
  return sqliteMirrorStore({
    path,
    table: 'records',
    primaryKey: 'id',
    columns: {
      id: 'INTEGER',
      last_name: 'TEXT',
      first_name: 'TEXT',
      middle_name: 'TEXT',
      suffix: 'TEXT',
      death_date: 'INTEGER',
      birth_date: 'INTEGER',
      state_code: 'INTEGER',
      proof_code: 'INTEGER',
    },
    fts: ['first_name', 'last_name'],
    ftsTokenizer: 'unicode61 remove_diacritics 2',
    version: 1,
  });
}

/** Verify compact SSDI store completeness, SQLite integrity, FTS5 content consistency, and WAL checkpoint. */
export async function verifySsdiStore(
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
    throw internalError(`Incomplete or invalid compact SSDI SQLite store for ${source}.`);
  }
  const db = await store.raw();
  const hasFts =
    db
      .prepare<{ ok: number }>(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'records_fts'",
      )
      .get() != null;
  if (!hasFts) {
    throw new Error(`Missing records_fts table in compact SSDI SQLite store for ${source}.`);
  }
  db.prepare('INSERT INTO records_fts(records_fts, rank) VALUES (?, ?)').run('integrity-check', 1);
  if (checkpointWal) {
    const checkpoint = db.prepare<{ busy: number }>('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (checkpoint?.busy !== 0) {
      throw new Error(`Could not checkpoint compact SSDI SQLite store for ${source}.`);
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

function ssdiNameClause(field: 'first_name' | 'last_name', name: string): string {
  const tokens = requiredPlainTokens(name, field);
  const words = tokens.map((token) => `${field} : "${token}"`).join(' AND ');
  return field === 'last_name' && tokens.length > 1
    ? `((${words}) OR last_name : "${tokens.join('')}")`
    : words;
}

/** Translate a validated `RecordQuery` into a compact `us_ssdi` worker query. */
export function buildSsdiQuery(input: RecordQuery, dbPath: string): MirrorQuery {
  const clauses: string[] = [];
  if (input.first_name !== undefined) {
    clauses.push(ssdiNameClause('first_name', input.first_name));
  }
  if (input.last_name !== undefined) {
    clauses.push(ssdiNameClause('last_name', input.last_name));
  }
  if (clauses.length === 0) {
    throw invalidParams('Supply a first_name or last_name for us_ssdi.', {
      reason: 'name_required',
    });
  }
  let stateCodes: number[] | undefined;
  if (input.place !== undefined) {
    requiredPlainTokens(input.place, 'place');
    stateCodes = resolveSsaStateCodes(expandLatin(input.place));
  }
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
    storeKind: 'us_ssdi',
    ...(stateCodes !== undefined && { custom: { stateCodes } }),
  };
}

const cursorSchema = z.object({
  file: z.number().int().min(0),
  ordinal: z.number().int().min(0),
  accepted: z.number().int().min(0),
});

const batchSize = 5_000;

async function* streamSsdiFilePages(
  file: MirrorFile,
  fileIndex: number,
  resume: z.infer<typeof cursorSchema>,
  earlier: ReturnType<typeof verifiedFileStats>,
  signal: AbortSignal,
  attempt: number,
): AsyncGenerator<SyncPage> {
  const memberName = file.members?.[0];
  if (!memberName || file.members?.length !== 1) {
    throw new SourceIdentityError(`US SSDI archive ${file.name} must declare exactly one member.`);
  }
  const chunks = await openSourceFile(file, signal, attempt);
  const expectedCrc32 = usSsdiReviewedCrc32.get(`${file.name}:${file.md5.toLowerCase()}`);
  const inflated = streamSingleZipMember(chunks, {
    archiveName: file.name,
    name: memberName,
    bytes: file.bytes,
    md5: file.md5,
    ...(expectedCrc32 !== undefined && { crc32: expectedCrc32 }),
    signal,
  });

  let ordinal = 0;
  let accepted = resume.accepted;
  let batch: MirrorRow[] = [];

  for await (const line of readFixedLines(inflated, SSDI_LINE_BYTES, {
    name: memberName,
    signal,
  })) {
    ordinal++;
    if (ordinal <= resume.ordinal) continue;
    const row = parseSsdiLine(line, fileIndex, ordinal);
    if (row) {
      accepted++;
      batch.push(row as unknown as MirrorRow);
    }
    if (batch.length >= batchSize || ordinal % 25_000 === 0) {
      yield {
        records: batch,
        cursor: JSON.stringify({ file: fileIndex, ordinal, accepted }),
      };
      batch = [];
    }
  }

  if (ordinal < resume.ordinal) {
    throw new SourceIdentityError(`Download resume position exceeded row count for ${file.name}.`);
  }
  yield {
    records: batch,
    cursor: JSON.stringify({ file: fileIndex + 1, ordinal: 0, accepted: 0 }),
    checkpoint: formatFileCheckpoint([...earlier, { input: ordinal, accepted }]),
  };
}

/**
 * Create the streaming O(1)-memory `SyncGenerator` for `us_ssdi`.
 * Streams each single-member ZIP directly through raw deflate and 100-byte fixed-width framing,
 * discarding SSN bytes `[1..10)` in memory before any row object enters a batch or SQLite.
 */
export function createSsdiSync(files: readonly MirrorFile[]): SyncGenerator {
  return async function* ({ cursor, checkpoint, signal }) {
    let resume =
      cursor === undefined
        ? { file: 0, ordinal: 0, accepted: 0 }
        : cursorSchema.parse(JSON.parse(cursor));
    let earlier = verifiedFileStats(checkpoint);
    if (
      resume.file !== earlier.length ||
      resume.file > files.length ||
      resume.accepted > resume.ordinal ||
      (resume.file === files.length && resume.ordinal !== 0)
    ) {
      throw new SourceIdentityError('Mirror resume position exceeds the reviewed source files.');
    }
    for (const [index, file] of files.entries()) {
      signal.throwIfAborted();
      if (index < resume.file) continue;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_800_000)]);
      const publisher = isPublisherItem(file.item);
      for (let attempt = 0; ; attempt++) {
        try {
          const attemptSignal = publisher
            ? AbortSignal.any([deadline, AbortSignal.timeout(3_600_000)])
            : deadline;
          for await (const page of streamSsdiFilePages(
            file,
            index,
            resume,
            earlier,
            attemptSignal,
            attempt,
          )) {
            yield page;
            if (page.cursor) resume = cursorSchema.parse(JSON.parse(page.cursor));
            if (page.checkpoint) earlier = verifiedFileStats(page.checkpoint);
          }
          break;
        } catch (err) {
          // Internet Archive files handle segment retries and Range resume inside openArchiveFile.
          if (!publisher) throw err;
          await retryPause(err, attempt, deadline);
        }
      }
    }
  };
}
