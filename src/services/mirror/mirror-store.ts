/**
 * @fileoverview Staging store schema, integrity checks and conservative BIRLS overlap handling.
 * @module services/mirror/mirror-store
 */
import { internalError } from '@cyanheads/mcp-ts-core/errors';
import { type MirrorStore, sqliteMirrorStore } from '@cyanheads/mcp-ts-core/mirror';

/** Optional schema capabilities enabled per source store. */
export interface SourceStoreOptions {
  /** Create a `case_records` table for full-record reads via `genealogy_get_record`. */
  caseRecords?: boolean | undefined;
  /** Create `record_parties` + `record_parties_fts` for same-party multi-party FTS matching. */
  multiParty?: boolean | undefined;
}

/** Source-local search and evidence schema. FTS terms are pretokenized at both edges. */
export function sourceStore(path: string, options?: SourceStoreOptions): MirrorStore {
  const multiParty = options?.multiParty ?? false;
  const caseRecords = options?.caseRecords ?? false;
  return sqliteMirrorStore({
    path,
    table: 'records',
    primaryKey: 'id',
    columns: {
      id: 'TEXT',
      file_index: 'INTEGER',
      ordinal: 'INTEGER',
      first_name: 'TEXT',
      last_name: 'TEXT',
      place: 'TEXT',
      year: 'INTEGER',
      body: 'TEXT',
      candidate: 'TEXT',
      duplicate_file_index: 'INTEGER',
      ...(multiParty ? { parties: 'TEXT' } : {}),
    },
    fts: ['first_name', 'last_name', 'place'],
    indexes: [{ columns: ['year'] }],
    version: 1,
    migrations: [
      {
        version: 1,
        up(handle) {
          handle.exec(`
            CREATE INDEX IF NOT EXISTS records_candidate ON records(candidate) WHERE candidate IS NOT NULL;
            CREATE TABLE IF NOT EXISTS birls_overlap (stats TEXT NOT NULL);
          `);
          if (multiParty) {
            handle.exec(`
              CREATE TABLE IF NOT EXISTS record_parties (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                record_rowid INTEGER NOT NULL,
                first_name TEXT NOT NULL,
                last_name TEXT NOT NULL
              );
              CREATE INDEX IF NOT EXISTS record_parties_record_rowid ON record_parties(record_rowid);
              CREATE VIRTUAL TABLE IF NOT EXISTS record_parties_fts USING fts5(
                first_name,
                last_name,
                content='record_parties',
                content_rowid='id',
                tokenize='unicode61'
              );
              CREATE TRIGGER IF NOT EXISTS record_parties_fts_ai AFTER INSERT ON record_parties BEGIN
                INSERT INTO record_parties_fts(rowid, first_name, last_name)
                VALUES (NEW.id, NEW.first_name, NEW.last_name);
              END;
              CREATE TRIGGER IF NOT EXISTS record_parties_fts_ad AFTER DELETE ON record_parties BEGIN
                INSERT INTO record_parties_fts(record_parties_fts, rowid, first_name, last_name)
                VALUES ('delete', OLD.id, OLD.first_name, OLD.last_name);
              END;
              CREATE TRIGGER IF NOT EXISTS record_parties_fts_au AFTER UPDATE ON record_parties BEGIN
                INSERT INTO record_parties_fts(record_parties_fts, rowid, first_name, last_name)
                VALUES ('delete', OLD.id, OLD.first_name, OLD.last_name);
                INSERT INTO record_parties_fts(rowid, first_name, last_name)
                VALUES (NEW.id, NEW.first_name, NEW.last_name);
              END;
              CREATE TRIGGER IF NOT EXISTS records_parties_ai AFTER INSERT ON records WHEN NEW.parties IS NOT NULL BEGIN
                INSERT INTO record_parties(record_rowid, first_name, last_name)
                SELECT NEW.rowid, json_extract(value, '$[0]'), json_extract(value, '$[1]')
                FROM json_each(NEW.parties);
              END;
              CREATE TRIGGER IF NOT EXISTS records_parties_ad AFTER DELETE ON records BEGIN
                DELETE FROM record_parties WHERE record_rowid = OLD.rowid;
              END;
              CREATE TRIGGER IF NOT EXISTS records_parties_au AFTER UPDATE OF parties ON records BEGIN
                DELETE FROM record_parties WHERE record_rowid = OLD.rowid;
                INSERT INTO record_parties(record_rowid, first_name, last_name)
                SELECT NEW.rowid, json_extract(value, '$[0]'), json_extract(value, '$[1]')
                FROM json_each(COALESCE(NEW.parties, '[]'));
              END;
            `);
          }
          if (caseRecords) {
            handle.exec(`
              CREATE TABLE IF NOT EXISTS case_records (
                record_id TEXT PRIMARY KEY,
                body TEXT NOT NULL
              );
            `);
          }
        },
      },
    ],
  });
}

/** Upsert full archival case records for `genealogy_get_record` lookups inside one transaction. */
export async function writeCaseRecords(
  store: MirrorStore,
  records: Iterable<{ recordId: string; body: Record<string, unknown> | string }>,
): Promise<number> {
  const db = await store.raw();
  return db.transaction(() => {
    const upsert = db.prepare(
      'INSERT INTO case_records (record_id, body) VALUES (?, ?) ON CONFLICT(record_id) DO UPDATE SET body = excluded.body',
    );
    let written = 0;
    for (const { recordId, body } of records) {
      upsert.run(recordId, typeof body === 'string' ? body : JSON.stringify(body));
      written++;
    }
    return written;
  }, 'immediate');
}

/** Compare only projected public fields, collapsing exact unambiguous cross-file pairs. */
export async function collapseBirls(store: MirrorStore): Promise<Record<string, number>> {
  const db = await store.raw();
  return db.transaction(() => {
    const previous = db.prepare<{ stats: string }>('SELECT stats FROM birls_overlap').get();
    if (previous != null) return JSON.parse(previous.stats) as Record<string, number>;
    db.exec(`
      CREATE TEMP TABLE birls_pairs AS
      SELECT
        MIN(CASE WHEN file_index = 0 THEN rowid END) AS main_row,
        MIN(CASE WHEN file_index = 1 THEN rowid END) AS update_row,
        COUNT(*) FILTER (WHERE file_index = 0) AS main_count,
        COUNT(*) FILTER (WHERE file_index = 1) AS update_count
      FROM records
      WHERE candidate IS NOT NULL
      GROUP BY candidate
      HAVING COUNT(*) > 1
    `);
    const counts = db
      .prepare<{
        same_file_multiplicity: number;
        cross_file_candidates: number;
        unequal_public_rows: number;
        collapsed: number;
      }>(`
      SELECT
        COUNT(*) FILTER (WHERE main_count > 1 OR update_count > 1) AS same_file_multiplicity,
        COUNT(*) FILTER (WHERE main_count > 0 AND update_count > 0) AS cross_file_candidates,
        COUNT(*) FILTER (WHERE main_count = 1 AND update_count = 1 AND main.body <> updated.body) AS unequal_public_rows,
        COUNT(*) FILTER (WHERE main_count = 1 AND update_count = 1 AND main.body = updated.body) AS collapsed
      FROM birls_pairs
      LEFT JOIN records AS main ON main.rowid = main_row
      LEFT JOIN records AS updated ON updated.rowid = update_row
    `)
      .get();
    const totals = db
      .prepare<{ missing_keys: number; input_rows: number }>(`
      SELECT COUNT(*) FILTER (WHERE candidate IS NULL) AS missing_keys, COUNT(*) AS input_rows FROM records
    `)
      .get();
    if (counts == null || totals == null) throw new Error('Could not measure BIRLS overlap.');
    const stats = { ...counts, ...totals, retained: totals.input_rows - counts.collapsed };
    db.exec(`
      DELETE FROM birls_pairs
      WHERE main_count <> 1 OR update_count <> 1
         OR (SELECT body FROM records WHERE rowid = main_row) <> (SELECT body FROM records WHERE rowid = update_row);
      UPDATE records SET duplicate_file_index = 1 WHERE rowid IN (SELECT main_row FROM birls_pairs);
      DELETE FROM records WHERE rowid IN (SELECT update_row FROM birls_pairs);
      DROP TABLE birls_pairs;
    `);
    db.prepare('INSERT INTO birls_overlap VALUES (?)').run(JSON.stringify(stats));
    return stats;
  }, 'immediate');
}

/** Check the SQLite structures and FTS indexes against the authoritative record tables. */
export async function verifyStore(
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
    throw internalError(`Incomplete or invalid SQLite store for ${source}.`);
  }
  const db = await store.raw();
  const hasTable = (name: string) =>
    db
      .prepare<{ ok: number }>(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(name) != null;
  if (hasTable('records_fts')) {
    db.prepare('INSERT INTO records_fts(records_fts, rank) VALUES (?, ?)').run(
      'integrity-check',
      1,
    );
  }
  if (hasTable('record_parties_fts')) {
    db.prepare('INSERT INTO record_parties_fts(record_parties_fts, rank) VALUES (?, ?)').run(
      'integrity-check',
      1,
    );
  }
  if (checkpointWal) {
    const checkpoint = db.prepare<{ busy: number }>('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (checkpoint?.busy !== 0) throw new Error(`Could not checkpoint SQLite store for ${source}.`);
  }
}
