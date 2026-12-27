/**
 * @fileoverview Search one compatible, published mirror snapshot per request.
 * @module services/mirror/mirror-service
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { invalidParams, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../config/server-config.js';
import { foldLatin } from '../genealogy/name-folding.js';
import { type RecordPage, type RecordQuery, recordSchema } from '../genealogy/records.js';
import { readMirrorRows, reserveMirrorReader } from './mirror-reader.js';
import { mirrorRoot, readSnapshot } from './mirror-snapshot.js';
import { filePage, mirrorSources } from './mirror-sources.js';
import {
  consonantTokens,
  nameTokens,
  shipTokens,
  soundTokens,
  voyageTokens,
} from './name-tokens.js';
import { lockSnapshot } from './snapshot-lock.js';
import { runTogether } from './sound-key.js';

/** Readiness and publication metadata for the active, policy-compatible generation. */
export function mirrorStatus(source: string): { total: number; as_of: string } | undefined {
  const config = getServerConfig();
  if (!config.mirrorEnabled) return undefined;
  const data = readSnapshot(mirrorRoot(), config.withholdLiving)?.manifest.sources;
  const entry = data && Object.hasOwn(data, source) ? data[source] : undefined;
  return entry && { total: entry.total, as_of: entry.asOf };
}

/** Sources that index several places for one entry, so each part of `Parish, County` matches on its own. */
const severalPlaces = new Set([
  'african_names',
  'mn_deaths',
  'nsw_convicts',
  'nsw_estates',
  'se_deaths',
  'se_seafarers',
  'se_soldiers',
]);

/** Why a source can lack an entry the search would lead a reader to expect. */
function knownGap({ source, last_name, year_to }: RecordQuery): string | undefined {
  if (
    source === 'nsw_estates' &&
    /^[^A-Z]*[N-Z]/u.test(foldLatin(last_name ?? '')) &&
    (year_to ?? 9999) > 1923
  )
    return 'Deaths after 1923 are indexed almost only for surnames A to M, so a later estate under this surname is probably missing here.';
  return;
}

/** Sources whose names were spelled by ear, so a name also matches spellings that sound like it. */
const spelledByEar = new Set(['african_names']);

function requiredTokens(tokens: string[], field: string): string[] {
  if (tokens.length === 0)
    throw invalidParams('Mirror search terms must contain a letter or number.', {
      reason: 'empty_term',
      field,
    });
  return tokens;
}

const phrase = (tokens: string[]) => `place : "${tokens.join(' ')}"`;

type NameField = 'first_name' | 'last_name';

/** A name as spelled. A surname also matches its words joined, as `O'North` and `ONorth`. */
function spelledName(field: NameField, name: string): string {
  const tokens = requiredTokens(nameTokens(name), field);
  const words = tokens.map((token) => `${field} : "${token}"`).join(' AND ');
  return field === 'last_name' && tokens.length > 1
    ? `((${words}) OR last_name : "${tokens.join('')}")`
    : words;
}

/** A name by its sound, word by word or run together. Undefined for a name without Latin letters. */
function soundingName(field: NameField, name: string, tokens: (name: string) => string[]) {
  const words = tokens(name);
  if (!words.length) return;
  const [run] = tokens(runTogether(name));
  return `((${words.map((token) => `${field} : "${token}"`).join(' AND ')}) OR ${field} : "${run}")`;
}

interface Search {
  /** Rows that also match this come first. */
  leading?: string | undefined;
  match: string;
  /** A wider search for when `match` finds nothing. */
  wider?: string | undefined;
}

function buildSearch(input: RecordQuery): Search {
  const names = (['first_name', 'last_name'] as const).flatMap((field) => {
    const name = input[field];
    return name === undefined ? [] : [{ field, name, spelled: spelledName(field, name) }];
  });
  const { place, ship, voyage_id } = input;
  const filters: string[] = [];
  if (place !== undefined) {
    const parts = (severalPlaces.has(input.source) ? place.split(',') : [place])
      .map(nameTokens)
      .filter((tokens) => tokens.length > 0);
    requiredTokens(parts.flat(), 'place');
    filters.push(...parts.map(phrase));
  }
  if (ship !== undefined) filters.push(phrase(requiredTokens(shipTokens(ship), 'ship')));
  if (voyage_id !== undefined)
    filters.push(phrase(requiredTokens(voyageTokens(voyage_id), 'voyage_id')));
  const spelled = names.map((name) => name.spelled);
  const all = (terms: string[]) => [...terms, ...filters].join(' AND ');
  if (!spelledByEar.has(input.source) || !names.length) return { match: all(spelled) };
  const wider = names.map(({ field, name }) => soundingName(field, name, consonantTokens));
  return {
    match: all(
      names.map(({ field, name, spelled: exact }) => {
        const sounding = soundingName(field, name, soundTokens);
        return sounding ? `(${exact} OR ${sounding})` : exact;
      }),
    ),
    leading: spelled.join(' AND '),
    wider: wider.every((term) => term !== undefined) ? all(wider) : undefined,
  };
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
  const { match, leading, wider } = buildSearch(input);
  const query = {
    path: join(root, entry.storage, `${descriptor.id}.sqlite`),
    leading,
    limit: input.limit,
    offset: input.offset,
    yearFrom: input.year_from,
    yearTo: input.year_to,
    birthYearFrom: input.birth_year_from,
    birthYearTo: input.birth_year_to,
  };
  let { total, rows } = await readMirrorRows({ ...query, match }, signal);
  const widened = total === 0 && wider !== undefined;
  if (widened) ({ total, rows } = await readMirrorRows({ ...query, match: wider }, signal));
  let provisional = false;
  const records = rows.map((row) => {
    const record = recordSchema.parse(JSON.parse(row.body));
    const file = entry.files[row.file_index];
    if (!file) throw new Error('Mirror record refers to an unknown release.');
    const url = filePage(file);
    record.url ??= url;
    record.details.release = { date: file.date, file: file.name, url };
    if (row.duplicate_file_index !== null) {
      const duplicate = entry.files[row.duplicate_file_index];
      if (!duplicate) throw new Error('Mirror record refers to an unknown duplicate release.');
      record.details.also_in_release = {
        date: duplicate.date,
        file: duplicate.name,
        url: filePage(duplicate),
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
  const gap = knownGap(input);
  const notices = gap ? [gap] : [];
  if (input.birth_year_from !== undefined || input.birth_year_to !== undefined)
    notices.push('Birth-year filtering excludes index rows without a recorded birth year.');
  if (provisional)
    notices.push(
      `Missouri’s provisional 2022 ${descriptor.kind} index may contain errors or omissions.`,
    );
  if (total > 0 && widened)
    notices.push(
      'No entry sounds like this name, so these share its consonants. Read them as weak leads.',
    );
  else if (total > 0 && leading)
    notices.push(
      'Clerks wrote these names by ear. Any entries with this spelling come first, then spellings that sound like it.',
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
