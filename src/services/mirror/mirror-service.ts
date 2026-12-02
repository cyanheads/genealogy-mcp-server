/**
 * @fileoverview Search one compatible, published mirror snapshot per request.
 * @module services/mirror/mirror-service
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { invalidParams, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import { getServerConfig } from '../../config/server-config.js';
import { type RecordPage, type RecordQuery, recordSchema } from '../genealogy/records.js';
import { mirrorRoot, readSnapshot } from './mirror-snapshot.js';
import { mirrorSources } from './mirror-sources.js';
import { sourceStore } from './mirror-store.js';
import { nameTokens } from './project-row.js';
import { lockSnapshot } from './snapshot-lock.js';

export { mirrorSources } from './mirror-sources.js';

/** Readiness and publication metadata for the active, policy-compatible generation. */
export function mirrorStatus(source: string): { total: number; as_of: string } | undefined {
  const config = getServerConfig();
  if (!config.mirrorEnabled) return undefined;
  const data = readSnapshot(mirrorRoot(), config.withholdLiving)?.manifest.sources;
  const entry = data && Object.hasOwn(data, source) ? data[source] : undefined;
  return entry && { total: entry.total, as_of: entry.asOf };
}

/** Whether a complete mirror generation is available for the configured policy. */
export function mirrorReady(): boolean {
  const config = getServerConfig();
  return config.mirrorEnabled && readSnapshot(mirrorRoot(), config.withholdLiving) !== undefined;
}

interface StoredRow {
  body: string;
  duplicate_file_index: number | null;
  file_index: number;
}

function matchExpression(input: RecordQuery): string {
  const terms: string[] = [];
  for (const field of ['first_name', 'last_name', 'place'] as const) {
    const value = input[field];
    if (value === undefined) continue;
    const tokens = nameTokens(value);
    if (tokens.length === 0)
      throw invalidParams('Mirror search terms must contain a letter or number.', { field });
    if (field === 'place') terms.push(`place : "${tokens.join(' ')}"`);
    else terms.push(...tokens.map((token) => `${field} : "${token}"`));
  }
  return terms.join(' AND ');
}

/** Search published evidence with exact totals and stable archive-file order. */
export async function searchMirror(input: RecordQuery, signal: AbortSignal): Promise<RecordPage> {
  signal.throwIfAborted();
  const descriptor = mirrorSources.find(({ id }) => id === input.source);
  if (!descriptor)
    throw invalidParams('Unknown mirror record source.', { field: 'source', source: input.source });
  if (input.place !== undefined && !descriptor.filters.includes('place')) {
    throw invalidParams('This record source does not support place filtering.', {
      field: 'place',
      source: descriptor.id,
    });
  }
  if (!input.first_name && !input.last_name)
    throw invalidParams('Supply a first or last name to search this mirror.');
  const config = getServerConfig();
  if (!config.mirrorEnabled)
    throw serviceUnavailable('The local record mirror is disabled.', {
      reason: 'mirror_disabled',
      source: descriptor.id,
    });
  const root = mirrorRoot();
  using pin = existsSync(root) ? await lockSnapshot(root, 'read', signal) : undefined;
  const entry = pin && readSnapshot(root, config.withholdLiving)?.manifest.sources[descriptor.id];
  if (!entry) {
    throw serviceUnavailable(
      'The record mirror is unavailable for the current privacy policy. Initialize or refresh the mirror outside the server.',
      { reason: 'mirror_not_ready', source: descriptor.id },
    );
  }
  const conditions = ['rowid IN (SELECT rowid FROM records_fts WHERE records_fts MATCH ?)'];
  const args: SqlValue[] = [matchExpression(input)];
  if (input.year_from !== undefined) {
    conditions.push('year >= ?');
    args.push(input.year_from);
  }
  if (input.year_to !== undefined) {
    conditions.push('year <= ?');
    args.push(input.year_to);
  }
  const where = conditions.join(' AND ');
  const store = sourceStore(join(root, entry.storage, `${descriptor.id}.sqlite`));
  try {
    const db = await store.raw();
    signal.throwIfAborted();
    const { total, rows } = db.transaction(() => {
      const total = db
        .prepare<{ total: number }>(`SELECT COUNT(*) AS total FROM records WHERE ${where}`)
        .get(...args);
      if (!total) throw new Error('Mirror count query did not return a row.');
      const rows = db
        .prepare<StoredRow>(`
        SELECT body, file_index, duplicate_file_index FROM records WHERE ${where}
        ORDER BY rowid LIMIT ? OFFSET ?
      `)
        .all(...args, input.limit, input.offset);
      return { total: total.total, rows };
    });
    signal.throwIfAborted();
    let provisional = false;
    const records = rows.map((row) => {
      const record = recordSchema.parse(JSON.parse(row.body));
      const file = entry.files[row.file_index];
      if (!file) throw new Error('Mirror record refers to an unknown release.');
      const url = `https://archive.org/details/${encodeURIComponent(file.item)}`;
      record.url = url;
      record.details.release = { date: file.date, file: file.name, url };
      if (row.duplicate_file_index !== null) {
        const duplicate = entry.files[row.duplicate_file_index];
        if (!duplicate) throw new Error('Mirror record refers to an unknown duplicate release.');
        record.details.also_in_release = {
          date: duplicate.date,
          file: duplicate.name,
          url: `https://archive.org/details/${encodeURIComponent(duplicate.item)}`,
        };
      }
      if (file.name.includes('Provisional')) {
        provisional = true;
        record.details.provisional = true;
      }
      return record;
    });
    const next = input.offset + records.length;
    const has_more = next < total;
    const notices = [];
    if (provisional)
      notices.push(
        `Missouri’s provisional 2022 ${descriptor.kind} index may contain errors or omissions.`,
      );
    if (total === 0)
      notices.push(
        'Try widening the year range, removing a place filter, or searching with fewer name words.',
      );
    return {
      source: descriptor.id,
      total,
      limit: input.limit,
      offset: input.offset,
      as_of: entry.asOf,
      has_more,
      ...(has_more && { next_offset: next }),
      records,
      ...(notices.length && { notices }),
    };
  } finally {
    await store.close();
  }
}
