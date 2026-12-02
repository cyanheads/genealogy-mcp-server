/**
 * @fileoverview Shared SQLite locks pin snapshots across processes during reads and verification.
 * @module services/mirror/snapshot-lock
 */
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';

/**
 * Hold a rollback-journal SHARED or EXCLUSIVE lock until disposal. SQLite releases
 * both on process exit. A read accesses the schema to acquire the actual SHARED lock.
 */
export async function lockSnapshot(
  root: string,
  mode: 'read' | 'reclaim',
  signal: AbortSignal,
): Promise<Disposable> {
  signal.throwIfAborted();
  const db = new DatabaseSync(join(root, 'snapshot-lock.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 0');
    for (;;) {
      signal.throwIfAborted();
      try {
        if (mode === 'reclaim') {
          db.exec('BEGIN EXCLUSIVE');
        } else {
          db.exec('BEGIN');
          try {
            db.prepare('SELECT COUNT(*) FROM sqlite_schema').get();
          } catch (err) {
            db.exec('ROLLBACK');
            throw err;
          }
        }
        return { [Symbol.dispose]: () => db.close() };
      } catch (err) {
        if (
          !(
            err instanceof Error &&
            (('errcode' in err && err.errcode === 5) ||
              ('code' in err && err.code === 'SQLITE_BUSY'))
          )
        )
          throw err;
        await setTimeout(25, undefined, { signal });
      }
    }
  } catch (err) {
    db.close();
    signal.throwIfAborted();
    throw err;
  }
}
