/**
 * @fileoverview Search and read records from one compatible, published mirror snapshot per request.
 * @module services/mirror/mirror-service
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { internalError, invalidParams, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../config/server-config.js';
import { foldLatin } from '../genealogy/name-folding.js';
import { undatedNotice } from '../genealogy/record-page.js';
import { type RecordPage, type RecordQuery, recordSchema } from '../genealogy/records.js';
import type { MirrorQuery } from './mirror-query-worker.js';
import { readMirrorCaseRecord, readMirrorRows, reserveMirrorReader } from './mirror-reader.js';
import {
  builtSourceYearTo,
  getSourceHook,
  hasSeveralPlaces,
  mirrorRoot,
  readSnapshot,
  registerSeveralPlaces,
} from './mirror-snapshot.js';
import { filePage, mirrorSources } from './mirror-sources.js';
import {
  consonantTokens,
  manifestTokens,
  nameTokens,
  shipTokens,
  soundTokens,
  voyageTokens,
} from './name-tokens.js';
import { ensureMirrorSourcesRegistered } from './register-sources.js';
import { lockSnapshot } from './snapshot-lock.js';
import { runTogether } from './sound-key.js';
import { courtRecordSources } from './sweden/medelstad.js';

ensureMirrorSourcesRegistered();

export { registerSeveralPlaces };

/** Readiness, publication date, and inclusive built privacy cutoff for the active generation. */
export function mirrorStatus(
  source: string,
): { as_of: string; cutoff?: number | undefined; total: number } | undefined {
  const config = getServerConfig();
  if (!config.mirrorEnabled) return undefined;
  const manifest = readSnapshot(mirrorRoot(), config.withholdLiving)?.manifest;
  const entry =
    manifest && Object.hasOwn(manifest.sources, source) ? manifest.sources[source] : undefined;
  if (!manifest || !entry) return undefined;
  const cutoff = builtSourceYearTo(manifest, source);
  return { total: entry.total, as_of: entry.asOf, ...(cutoff !== undefined && { cutoff }) };
}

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

const foldSharpS = (value: string) => value.replace(/[ßẞ]/gu, 'ss');

const phrase = (tokens: string[]) => `place : "${tokens.join(' ')}"`;

function phraseWithSharpS(
  raw: string,
  tokenize: (value: string) => string[],
  field: string,
): string {
  const tokens = requiredTokens(tokenize(raw), field);
  if (!/[ßẞ]/u.test(raw)) return phrase(tokens);
  const folded = tokenize(foldSharpS(raw));
  return folded.join(' ') === tokens.join(' ')
    ? phrase(tokens)
    : `(${phrase(tokens)} OR ${phrase(folded)})`;
}

type NameField = 'first_name' | 'last_name';

/** A name as spelled (with German `ß`/`ẞ` matching both `ß` and `ss`). A surname also matches its words joined, as `O'North` and `ONorth`. */
function spelledName(field: NameField, name: string): string {
  const tokens = requiredTokens(nameTokens(name), field);
  const foldedTokens = /[ßẞ]/u.test(name) ? nameTokens(foldSharpS(name)) : tokens;
  const words = tokens
    .map((token, index) => {
      const folded = foldedTokens[index];
      return folded !== undefined && folded !== token
        ? `(${field} : "${token}" OR ${field} : "${folded}")`
        : `${field} : "${token}"`;
    })
    .join(' AND ');
  if (field !== 'last_name' || tokens.length <= 1) return words;
  const joined = tokens.join('');
  const foldedJoined = foldedTokens.join('');
  const joinedClause =
    foldedJoined !== joined
      ? `(last_name : "${joined}" OR last_name : "${foldedJoined}")`
      : `last_name : "${joined}"`;
  return `((${words}) OR ${joinedClause})`;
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
  match?: string | undefined;
  /** Same-party FTS expression evaluated against `record_parties_fts` on multi-party sources. */
  partyMatch?: string | undefined;
  /** A wider search for when `match` finds nothing. */
  wider?: string | undefined;
}

function buildSearch(input: RecordQuery, multiParty: boolean): Search {
  const names = (['first_name', 'last_name'] as const).flatMap((field) => {
    const name = input[field];
    return name === undefined ? [] : [{ field, name, spelled: spelledName(field, name) }];
  });
  const { place, ship, voyage_id, manifest_id } = input;
  const filters: string[] = [];
  if (place !== undefined) {
    const parts = (hasSeveralPlaces(input.source) ? place.split(',') : [place])
      .map((part) => ({ raw: part, tokens: nameTokens(part) }))
      .filter(({ tokens }) => tokens.length > 0);
    requiredTokens(
      parts.flatMap(({ tokens }) => tokens),
      'place',
    );
    filters.push(
      ...parts.map(({ raw, tokens }) => {
        if (!/[ßẞ]/u.test(raw)) return phrase(tokens);
        const folded = nameTokens(foldSharpS(raw));
        return folded.join(' ') === tokens.join(' ')
          ? phrase(tokens)
          : `(${phrase(tokens)} OR ${phrase(folded)})`;
      }),
    );
  }
  if (ship !== undefined) filters.push(phraseWithSharpS(ship, shipTokens, 'ship'));
  if (voyage_id !== undefined)
    filters.push(phrase(requiredTokens(voyageTokens(voyage_id), 'voyage_id')));
  if (manifest_id !== undefined)
    filters.push(phrase(requiredTokens(manifestTokens(manifest_id), 'manifest_id')));
  const spelled = names.map((name) => name.spelled);
  const all = (terms: string[]) => [...terms, ...filters].join(' AND ');
  if (multiParty && names.length === 2 && !spelledByEar.has(input.source)) {
    return {
      partyMatch: spelled.join(' AND '),
      ...(filters.length > 0 && { match: filters.join(' AND ') }),
    };
  }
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
  const hook = getSourceHook(descriptor.id);
  const dbPath = join(root, entry.storage, `${descriptor.id}.sqlite`);
  let page: Awaited<ReturnType<typeof readMirrorRows>>;
  let leading: string | undefined;
  let widened = false;

  if (hook?.buildQuery) {
    const customQuery: MirrorQuery = hook.buildQuery(input, dbPath);
    page = await readMirrorRows(customQuery, signal, hook.workerPath);
  } else {
    const search = buildSearch(input, hook?.multiParty ?? false);
    leading = search.leading;
    const baseQuery = {
      path: dbPath,
      leading: search.leading,
      limit: input.limit,
      offset: input.offset,
      yearFrom: input.year_from,
      yearTo: input.year_to,
      birthYearFrom: input.birth_year_from,
      birthYearTo: input.birth_year_to,
    };
    page = await readMirrorRows(
      { ...baseQuery, match: search.match, partyMatch: search.partyMatch },
      signal,
      hook?.workerPath,
    );
    widened = page.total === 0 && search.wider !== undefined;
    if (widened) {
      page = await readMirrorRows({ ...baseQuery, match: search.wider }, signal, hook?.workerPath);
    }
  }

  const { total, rows, undated } = page;
  let provisional = false;
  const records = rows.map((row) => {
    const record = recordSchema.parse(JSON.parse(row.body));
    const file = entry.files[row.file_index];
    if (!file) throw internalError('Mirror record refers to an unknown release.');
    const url = filePage(file);
    record.url ??= url;
    record.details = {
      publisher: descriptor.publisher,
      ...record.details,
      release: { date: file.date, file: file.name, url },
    };
    if (row.duplicate_file_index != null) {
      const duplicate = entry.files[row.duplicate_file_index];
      if (!duplicate) throw internalError('Mirror record refers to an unknown duplicate release.');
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
  if (undated) notices.push(undatedNotice(undated));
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
  if (hook?.extraNotices) notices.push(...hook.extraNotices(input, records));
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

const courtRecordSourceSet = new Set<string>(courtRecordSources);
const mirrorCourtPrefix = /^([a-z0-9_]+):(.*)$/iu;
const validMirrorLocalId = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

export interface MirrorCaseRecordResult {
  additional_events?: Record<string, unknown>[];
  citation?: Record<string, unknown>;
  event?: Record<string, unknown>;
  found: boolean;
  guidance?: string;
  persons?: Record<string, unknown>[];
  record_id: string;
  relations?: Record<string, unknown>[];
  source: string;
  url?: string;
}

/**
 * Parse a mirrored court case identifier (`se_medelstad_court:<Loepnr>` or
 * `se_vastra_harad_court:<Paragraf.Id>`). Returns `undefined` for non-mirror identifiers, and
 * throws `invalid_identifier` when a known court prefix has a blank or malformed local ID.
 */
export function parseMirrorRecordId(
  input: string,
): { recordId: string; sourceId: string } | undefined {
  const match = mirrorCourtPrefix.exec(input);
  if (!match?.[1]) return;
  const sourceId = match[1].toLowerCase();
  if (!courtRecordSourceSet.has(sourceId)) return;
  const localId = match[2] ?? '';
  if (!validMirrorLocalId.test(localId)) {
    throw invalidParams(
      `Use ${sourceId}:<id> copied from genealogy_search_records (source=${sourceId}).`,
      { reason: 'invalid_identifier', field: 'record_id' },
    );
  }
  return { sourceId, recordId: `${sourceId}:${localId}` };
}

/**
 * Read one full case record from a mirrored source's `case_records` table (e.g. Swedish court books).
 * Returns `{ source, record_id, found: false, guidance }` on miss and throws `mirror_disabled` or
 * `mirror_not_ready` when the mirror or store is unavailable.
 */
export async function getMirrorRecord(
  sourceId: string,
  recordId: string,
  signal: AbortSignal,
): Promise<MirrorCaseRecordResult> {
  signal.throwIfAborted();
  const descriptor = mirrorSources.find(({ id }) => id === sourceId);
  if (!descriptor)
    throw invalidParams('Unknown mirror record source.', { field: 'source', source: sourceId });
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
  const dbPath = join(root, entry.storage, `${descriptor.id}.sqlite`);
  const outcome = await readMirrorCaseRecord(dbPath, recordId, signal);
  if (!outcome.found) {
    return {
      source: descriptor.id,
      record_id: recordId,
      found: false,
      guidance: `No ${descriptor.id} record matched ${recordId}. Run genealogy_search_records with source=${descriptor.id} and copy record_id from a search result.`,
    };
  }
  const parsed = JSON.parse(outcome.body) as Omit<
    MirrorCaseRecordResult,
    'source' | 'record_id' | 'found'
  >;
  const citation =
    parsed.citation && typeof parsed.citation === 'object' && !Array.isArray(parsed.citation)
      ? { publisher: descriptor.publisher, ...parsed.citation }
      : undefined;
  return {
    ...parsed,
    source: descriptor.id,
    record_id: recordId,
    found: true,
    ...(citation && { citation }),
  };
}
