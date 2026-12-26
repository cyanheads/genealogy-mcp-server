/**
 * @fileoverview Search one compatible, published mirror snapshot per request.
 * @module services/mirror/mirror-service
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { invalidParams, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../config/server-config.js';
import { type RecordPage, type RecordQuery, recordSchema } from '../genealogy/records.js';
import { readMirrorRows, reserveMirrorReader } from './mirror-reader.js';
import { mirrorRoot, readSnapshot } from './mirror-snapshot.js';
import { mirrorSources } from './mirror-sources.js';
import { nameTokens } from './project-row.js';
import { lockSnapshot } from './snapshot-lock.js';

/** Readiness and publication metadata for the active, policy-compatible generation. */
export function mirrorStatus(source: string): { total: number; as_of: string } | undefined {
  const config = getServerConfig();
  if (!config.mirrorEnabled) return undefined;
  const data = readSnapshot(mirrorRoot(), config.withholdLiving)?.manifest.sources;
  const entry = data && Object.hasOwn(data, source) ? data[source] : undefined;
  return entry && { total: entry.total, as_of: entry.asOf };
}

function matchExpression(input: RecordQuery): string {
  const terms: string[] = [];
  for (const field of ['first_name', 'last_name', 'place'] as const) {
    const value = input[field];
    if (value === undefined) continue;
    if (field === 'place' && input.source === 'mn_deaths') {
      const parts = value
        .split(',')
        .map((part) => nameTokens(part))
        .filter((tokens) => tokens.length > 0);
      if (parts.length === 0)
        throw invalidParams('Mirror search terms must contain a letter or number.', {
          reason: 'empty_term',
          field,
        });
      for (const tokens of parts) terms.push(`place : "${tokens.join(' ')}"`);
      continue;
    }
    const tokens = nameTokens(value);
    if (tokens.length === 0)
      throw invalidParams('Mirror search terms must contain a letter or number.', {
        reason: 'empty_term',
        field,
      });
    if (field === 'place') {
      terms.push(`place : "${tokens.join(' ')}"`);
    } else if (field === 'last_name' && tokens.length > 1) {
      const splitClause = tokens.map((token) => `last_name : "${token}"`).join(' AND ');
      terms.push(`((${splitClause}) OR last_name : "${tokens.join('')}")`);
    } else {
      terms.push(...tokens.map((token) => `${field} : "${token}"`));
    }
  }
  return terms.join(' AND ');
}

/**
 * Search published evidence with exact totals and stable archive-file order. Names, place and
 * page size arrive validated against the source descriptor by the shared record search.
 */
export async function searchMirror(input: RecordQuery, signal: AbortSignal): Promise<RecordPage> {
  signal.throwIfAborted();
  const descriptor = mirrorSources.find(({ id }) => id === input.source);
  if (!descriptor)
    throw invalidParams('Unknown mirror record source.', { field: 'source', source: input.source });
  const config = getServerConfig();
  if (!config.mirrorEnabled)
    throw serviceUnavailable('The local record mirror is disabled.', {
      reason: 'mirror_disabled',
      source: descriptor.id,
    });
  using _reader = await reserveMirrorReader(signal);
  signal.throwIfAborted();
  const root = mirrorRoot();
  using pin = existsSync(root) ? await lockSnapshot(root, 'read', signal) : undefined;
  const entry = pin && readSnapshot(root, config.withholdLiving)?.manifest.sources[descriptor.id];
  if (!entry) {
    throw serviceUnavailable(
      'The record mirror is unavailable for the current privacy policy. Initialize or refresh the mirror outside the server.',
      { reason: 'mirror_not_ready', source: descriptor.id },
    );
  }
  const { total, rows } = await readMirrorRows(
    {
      path: join(root, entry.storage, `${descriptor.id}.sqlite`),
      match: matchExpression(input),
      limit: input.limit,
      offset: input.offset,
      yearFrom: input.year_from,
      yearTo: input.year_to,
      birthYearFrom: input.birth_year_from,
      birthYearTo: input.birth_year_to,
    },
    signal,
  );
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
  if (input.birth_year_from !== undefined || input.birth_year_to !== undefined)
    notices.push('Birth-year filtering excludes index rows without a recorded birth year.');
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
}
