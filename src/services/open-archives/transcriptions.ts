/** @fileoverview Page and search transcription text using inventory-span filters. */
import { z } from '@cyanheads/mcp-ts-core';
import {
  invalidParams,
  JsonRpcErrorCode,
  McpError,
  serializationError,
} from '@cyanheads/mcp-ts-core/errors';
import { archiveJson, publicUrl } from './client.js';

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
  inventory_number: group,
  page: z.union([z.string(), z.number()]),
});
const hit = page.extend({ snippets: z.array(z.string()).default([]) });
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
    inventory: normalizedGroup(p.inventory_number),
    page: String(p.page),
  };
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
    );
  if (q.year_from !== undefined && q.year_to !== undefined && q.year_from > q.year_to)
    throw invalidParams('year_from must be no later than year_to.');
  if (q.offset >= 10000)
    throw invalidParams('Narrow the archive or inventory and start below offset 10000.', {
      reason: 'page_out_of_range',
    });
  const limit = Math.min(q.limit, 100, 10000 - q.offset);
  const { response: r } = z
    .object({
      response: z.object({
        number_found: z.number().int().nonnegative(),
        docs: z.array(hit).optional(),
      }),
    })
    .parse(
      await archiveJson(
        'transcriptions/search',
        {
          q: q.query,
          archive_code: q.archive_code,
          archive_number: q.archive_number,
          inventory_number: q.inventory_number,
          year_start: q.year_from,
          year_end: q.year_to,
          number_show: limit,
          start: q.offset,
        },
        signal,
      ),
    );
  if (!r.docs && q.offset < r.number_found)
    throw serializationError('Open Archives omitted a populated transcription page.');
  const pages = (r.docs ?? []).map((h) => ({ ...normalize(h), snippets: h.snippets }));
  const next = q.offset + pages.length,
    has_more = pages.length > 0 && next < Math.min(r.number_found, 10000);
  const notices: string[] = [];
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
    pages,
    notices,
  };
}
export async function readTranscription(raw: string, signal: AbortSignal) {
  let id = raw.trim();
  if (URL.canParse(id)) {
    const u = new URL(id);
    if (
      u.protocol === 'https:' &&
      u.hostname === 'www.openarchieven.nl' &&
      !u.username &&
      !u.password &&
      u.pathname.startsWith('/transcripties/toon/')
    )
      id = u.pathname.slice('/transcripties/toon/'.length);
  }
  if (!/^[A-Za-z0-9._~-]+$/u.test(id))
    throw invalidParams(
      'Use a transcription ID or canonical page URL from genealogy_search_transcriptions.',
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
