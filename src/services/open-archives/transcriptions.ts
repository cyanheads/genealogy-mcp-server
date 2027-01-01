/** @fileoverview Page and search transcription text using inventory-span filters. */
import { z } from '@cyanheads/mcp-ts-core';
import {
  invalidParams,
  JsonRpcErrorCode,
  McpError,
  serializationError,
} from '@cyanheads/mcp-ts-core/errors';
import { archiveCodeRecovery, archiveJson, publicUrl } from './client.js';
import { archiveReference } from './reference.js';

export const transcriptionArchiveRecovery =
  'Use genealogy_search_records with the same archive_code, or remove archive_code, archive_number and inventory_number to search all transcriptions.';

/** The transcription endpoint rejects both unknown codes and listed archives outside its coverage. */
async function explainArchiveRejection(
  error: unknown,
  code: string | undefined,
  signal: AbortSignal,
): Promise<never> {
  if (!code || !(error instanceof McpError) || error.data?.provider_code !== 1) throw error;
  signal.throwIfAborted();
  const check = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  let reference: Awaited<ReturnType<typeof archiveReference>> | undefined;
  try {
    reference = await archiveReference('archives', check);
  } catch (cause) {
    signal.throwIfAborted();
    if (!(cause instanceof McpError || cause instanceof z.ZodError || check.aborted)) throw cause;
  }
  if (!reference || reference.stale) {
    throw invalidParams(
      'Open Archives rejected the archive code for transcription search. The archive list could not be checked.',
      {
        ...error.data,
        recovery: { hint: `${archiveCodeRecovery} ${transcriptionArchiveRecovery}` },
      },
    );
  }
  const normalized = code.toLowerCase();
  if (!reference.entries.some((entry) => entry.value.toLowerCase() === normalized)) throw error;
  throw invalidParams(
    'Open Archives lists this archive but does not accept its code for transcription search.',
    {
      ...error.data,
      reason: 'transcription_archive_unavailable',
      recovery: { hint: transcriptionArchiveRecovery },
    },
  );
}

const archive = z.object({
  archive_code: z.string(),
  name: z.string(),
  isil: z.string().nullish(),
});
const group = z.object({
  nr: z.union([z.string(), z.number()]),
  title: z.string().nullish(),
  url: z.string().nullish(),
});
const page = z.object({
  id: z.string(),
  uri: z.string().nullish(),
  source_archive: archive,
  archive_number: group,
  inventory_number: group.optional(),
  page: z.union([z.string(), z.number()]),
});
const hit = page.extend({ snippets: z.array(z.string()).default([]) });

const archiveFacetSchema = z.object({
  archive_code: z.string(),
  name: z.string(),
  isil: z.string().nullish(),
  count: z.coerce.number().int().nonnegative(),
});
const scopeFacetSchema = z.object({
  nr: z.union([z.string(), z.number()]),
  title: z.string().nullish(),
  count: z.coerce.number().int().nonnegative(),
  url: z.string().nullish(),
});
const searchFacetsSchema = z
  .object({
    source_archive: z.array(archiveFacetSchema).optional(),
    archive_number: z.array(scopeFacetSchema).optional(),
    inventory_number: z.array(scopeFacetSchema).optional(),
  })
  .optional();

const searchPage = z.object({
  response: z.object({
    number_found: z.number().int().nonnegative(),
    docs: z.array(hit).optional(),
    facets: searchFacetsSchema,
  }),
});

const browseReply = z.object({
  response: z.object({
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    docs: z.array(z.union([archiveFacetSchema, scopeFacetSchema])),
  }),
});

export type TranscriptionFacets =
  | {
      level: 'archive';
      buckets: Array<{ code: string; name: string; isil?: string | undefined; count: number }>;
    }
  | {
      level: 'collection' | 'inventory';
      buckets: Array<{
        number: string;
        title?: string | undefined;
        count: number;
        url?: string | undefined;
      }>;
    };

const detail = page.extend({ transcript: z.string(), source_url: z.string().nullish() });
function normalizedGroup(g: z.infer<typeof group>) {
  return { number: String(g.nr), title: g.title ?? undefined, url: publicUrl(g.url) };
}
function normalize(p: z.infer<typeof page>) {
  return {
    id: p.id,
    url: publicUrl(p.uri),
    archive: {
      code: p.source_archive.archive_code,
      name: p.source_archive.name,
      isil: p.source_archive.isil ?? undefined,
    },
    archive_number: normalizedGroup(p.archive_number),
    ...(p.inventory_number && { inventory: normalizedGroup(p.inventory_number) }),
    page: String(p.page),
  };
}

function mapArchiveBuckets(items: z.infer<typeof archiveFacetSchema>[]) {
  return items.map((item) => ({
    code: item.archive_code,
    name: item.name,
    ...(item.isil && { isil: item.isil }),
    count: item.count,
  }));
}

function mapScopeBuckets(items: z.infer<typeof scopeFacetSchema>[]) {
  return items.map((item) => {
    const url = publicUrl(item.url);
    return {
      number: String(item.nr),
      ...(item.title && { title: item.title }),
      count: item.count,
      ...(url && { url }),
    };
  });
}

function normalizeSearchFacets(
  facets: z.infer<typeof searchFacetsSchema>,
  allThreeLocations: boolean,
): TranscriptionFacets | undefined {
  if (allThreeLocations || !facets) return undefined;
  if (facets.inventory_number)
    return { level: 'inventory', buckets: mapScopeBuckets(facets.inventory_number) };
  if (facets.archive_number)
    return { level: 'collection', buckets: mapScopeBuckets(facets.archive_number) };
  if (facets.source_archive)
    return { level: 'archive', buckets: mapArchiveBuckets(facets.source_archive) };
  return undefined;
}

function normalizeBrowseFacets(raw: unknown): TranscriptionFacets | undefined {
  const parsed = browseReply.safeParse(raw);
  if (!parsed.success) return undefined;
  const { level, docs } = parsed.data.response;
  if (level === 1) {
    const items = docs.filter(
      (doc): doc is z.infer<typeof archiveFacetSchema> => 'archive_code' in doc,
    );
    return { level: 'archive', buckets: mapArchiveBuckets(items) };
  }
  const items = docs.filter((doc): doc is z.infer<typeof scopeFacetSchema> => 'nr' in doc);
  return {
    level: level === 2 ? 'collection' : 'inventory',
    buckets: mapScopeBuckets(items),
  };
}

const browseTimeoutMs = 5_000;

/**
 * Fetch complete scope counts from `transcriptions/browse.json` on a single short-timeout
 * attempt outside the shared search pacer, degrading to `undefined` on any non-caller-abort error.
 */
async function fetchBrowseFacets(
  archiveCode: string | undefined,
  archiveNumber: string | undefined,
  reads: AbortSignal,
  callerSignal: AbortSignal,
): Promise<TranscriptionFacets | undefined> {
  const url = new URL('https://api.openarchieven.nl/1.1/transcriptions/browse.json');
  if (archiveCode !== undefined) url.searchParams.set('archive_code', archiveCode.toLowerCase());
  if (archiveNumber !== undefined) url.searchParams.set('archive_number', archiveNumber);
  try {
    const res = await fetch(url, {
      signal: AbortSignal.any([reads, AbortSignal.timeout(browseTimeoutMs)]),
      redirect: 'manual',
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'en',
        'User-Agent': 'genealogy-mcp-server (https://github.com/cyanheads/genealogy-mcp-server)',
      },
    });
    if (!res.ok) {
      await res.body?.cancel();
      return undefined;
    }
    return normalizeBrowseFacets(await res.json());
  } catch {
    callerSignal.throwIfAborted();
    return undefined;
  }
}

const deletedChar = /[-/\\{}^+=!~]/u;
const deletedRun = /[-/\\{}^+=!~]+/gu;
const curlyQuotes = /[“”„«»]/gu;
const hasWordChar = /[\p{L}\p{N}]/u;
const separatorChars = new Set(['(', ')', '[', ']', ':']);

/**
 * Normalize curly quotes and characters Open Archives deletes from transcription queries so
 * hyphenated words stay phrases instead of joining and punctuation-only inputs do not match
 * the whole corpus. Runs in a single linear pass over the caller's text.
 */
export function normalizeTranscriptionQuery(raw: string): {
  empty: boolean;
  joined: string[];
  query: string;
} {
  const input = raw.trim().replace(curlyQuotes, '"');
  const joined: string[] = [];
  const joinedSeen = new Set<string>();
  const out: string[] = [];
  let inQuotes = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (ch === undefined) break;
    if (ch === '"') {
      inQuotes = !inQuotes;
      out.push('"');
      i++;
      continue;
    }
    if (inQuotes) {
      let end = i;
      while (end < input.length && input[end] !== '"') end++;
      const segment = input.slice(i, end).replace(deletedRun, ' ').replace(/\s+/gu, ' ').trim();
      out.push(segment);
      i = end;
      continue;
    }
    if (/\s/u.test(ch)) {
      while (i < input.length) {
        const ws = input[i];
        if (ws === undefined || !/\s/u.test(ws)) break;
        i++;
      }
      if (out.length > 0 && out[out.length - 1] !== ' ') out.push(' ');
      continue;
    }
    if (separatorChars.has(ch)) {
      out.push(ch);
      i++;
      continue;
    }
    let end = i;
    while (end < input.length) {
      const next = input[end];
      if (next === undefined || next === '"' || /\s/u.test(next) || separatorChars.has(next)) break;
      end++;
    }
    const token = input.slice(i, end);
    i = end;
    if (!deletedChar.test(token)) {
      out.push(token);
      continue;
    }
    const parts = token.split(deletedRun).filter(Boolean);
    const wordParts = parts.filter((part) => hasWordChar.test(part));
    if (parts.length === 0) {
      if (out.length > 0 && out[out.length - 1] !== ' ') out.push(' ');
      continue;
    }
    if (wordParts.length >= 2 && !parts.some((part) => part.includes('*') || part.includes('?'))) {
      out.push(`"${parts.join(' ')}"`);
      const combined = parts.join('');
      if (!joinedSeen.has(combined)) {
        joinedSeen.add(combined);
        joined.push(combined);
      }
    } else {
      out.push(parts.join(' '));
    }
  }

  const query = out.join('').replace(/\s+/gu, ' ').trim();
  const empty = query !== '*' && !hasWordChar.test(query);
  return { query, joined, empty };
}

export interface TranscriptQuery {
  archive_code?: string | undefined;
  archive_number?: string | undefined;
  inventory_number?: string | undefined;
  limit: number;
  offset: number;
  query: string;
  year_from?: number | undefined;
  year_to?: number | undefined;
}
export async function searchTranscriptions(q: TranscriptQuery, signal: AbortSignal) {
  if (
    (q.archive_number && !q.archive_code) ||
    (q.inventory_number && !(q.archive_code && q.archive_number))
  )
    throw invalidParams(
      'Supply an archive code for an archive number, and both for an inventory number.',
      { reason: 'archive_scope_required' },
    );
  if (q.year_from !== undefined && q.year_to !== undefined && q.year_from > q.year_to)
    throw invalidParams('year_from must be no later than year_to.', {
      reason: 'reversed_years',
    });
  if (q.offset >= 10000)
    throw invalidParams('Narrow the archive or inventory and start below offset 10000.', {
      reason: 'page_out_of_range',
    });
  const limit = Math.min(q.limit, 100, 10000 - q.offset);
  const normalized = normalizeTranscriptionQuery(q.query);
  if (normalized.empty) {
    return {
      source: 'openarchieven',
      total: 0,
      total_is_lower_bound: false,
      offset: q.offset,
      limit,
      has_more: false,
      pages: [],
      notices: [
        'The query has no word to search for. Supply at least one word, or * to list every page of an inventory.',
      ],
    };
  }
  const allThreeLocations = Boolean(q.archive_code && q.archive_number && q.inventory_number);
  const useBrowse =
    normalized.query === '*' &&
    q.year_from === undefined &&
    q.year_to === undefined &&
    !allThreeLocations;

  // Cancel optional browse enrichment when search fails, and keep it off the shared search pacer.
  const abandon = new AbortController();
  const reads = AbortSignal.any([signal, abandon.signal]);

  const searchPromise = archiveJson(
    'transcriptions/search',
    {
      q: normalized.query,
      archive_code: q.archive_code,
      archive_number: q.archive_number,
      inventory_number: q.inventory_number,
      year_start: q.year_from,
      year_end: q.year_to,
      number_show: limit,
      start: q.offset,
    },
    reads,
  ).then((raw) => searchPage.parse(raw).response);

  const browsePromise = useBrowse
    ? fetchBrowseFacets(q.archive_code, q.archive_number, reads, signal)
    : Promise.resolve(undefined);

  const [r, browsedFacets] = await Promise.all([searchPromise, browsePromise])
    .finally(() => abandon.abort())
    .catch((error: unknown) => explainArchiveRejection(error, q.archive_code, signal));
  if (!r.docs && q.offset < r.number_found)
    throw serializationError('Open Archives omitted a populated transcription page.');
  const pages = (r.docs ?? []).map((h) => ({ ...normalize(h), snippets: h.snippets }));
  const next = q.offset + pages.length,
    has_more = pages.length > 0 && next < Math.min(r.number_found, 10000);
  const facets = browsedFacets ?? normalizeSearchFacets(r.facets, allThreeLocations);
  const usedBrowseFacets = browsedFacets !== undefined;
  const notices: string[] = [];
  if (normalized.query !== q.query.trim()) {
    const joinedNote = normalized.joined.length
      ? ` Search ${normalized.joined.join(', ')} directly if the text prints it without a separator.`
      : '';
    notices.push(`Query was searched as ${normalized.query}.${joinedNote}`);
  }
  if (!usedBrowseFacets && facets && facets.buckets.length === 50)
    notices.push(
      'Facet counts return at most 50 scopes, largest first; smaller scopes may be omitted.',
    );
  if (q.limit !== limit)
    notices.push(`Effective page size is ${limit} within the 10000-result search window.`);
  if (next >= 10000 && r.number_found >= 10000)
    notices.push(
      'More matches may lie beyond the search window. Narrow the query by archive, inventory or year.',
    );
  if (!pages.length)
    notices.push(
      'No pages at this offset. Widen the phrase, remove an inventory filter, or restart at offset 0.',
    );
  return {
    source: 'openarchieven',
    total: r.number_found,
    total_is_lower_bound: r.number_found === 10000,
    offset: q.offset,
    limit,
    has_more,
    next_offset: has_more ? next : undefined,
    ...(facets && { facets }),
    pages,
    notices,
  };
}
export async function readTranscription(raw: string, signal: AbortSignal) {
  let id = raw.trim();
  const u = URL.parse(id);
  if (
    u?.protocol === 'https:' &&
    u.hostname === 'www.openarchieven.nl' &&
    !u.username &&
    !u.password &&
    u.pathname.startsWith('/transcripties/toon/')
  )
    id = u.pathname.slice('/transcripties/toon/'.length);
  if (!/^[A-Za-z0-9._~-]+$/u.test(id))
    throw invalidParams(
      'Use a transcription ID or canonical page URL from genealogy_search_transcriptions.',
      { reason: 'invalid_identifier' },
    );
  try {
    const p = detail.parse(await archiveJson('transcriptions/show', { id }, signal));
    return {
      source: 'openarchieven',
      found: true,
      ...normalize(p),
      text: p.transcript,
      scan_url: publicUrl(p.source_url),
    };
  } catch (e) {
    if (e instanceof McpError && e.code === JsonRpcErrorCode.NotFound)
      return {
        source: 'openarchieven',
        id,
        found: false,
        guidance: 'Search genealogy_search_transcriptions and copy the ID of an available page.',
      };
    throw e;
  }
}
