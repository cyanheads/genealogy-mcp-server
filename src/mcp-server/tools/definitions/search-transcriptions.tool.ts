/** @fileoverview Search Open Archives transcribed pages by phrase or wildcard and filter by archive or inventory span. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  formatData,
  limit,
  offset,
  optionalText,
  readOnly,
  year,
} from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';
import { archiveCodeRecovery } from '../../../services/open-archives/client.js';
import {
  searchTranscriptions,
  transcriptionArchiveRecovery,
} from '../../../services/open-archives/transcriptions.js';
export const searchTranscriptionsTool = tool('genealogy_search_transcriptions', {
  title: 'Search Open Archives Transcriptions',
  description:
    'Search the text of Open Archives pages by word, phrase, or wildcard. Returns per-scope facet counts to guide narrowing by archive, collection, or inventory, and lists every page of an inventory in page order with query="*". Pass an ID to genealogy_get_transcription for the full page. Continue with next_offset when present.',
  annotations: readOnly,
  errors: [
    {
      reason: 'archive_scope_required',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'archive_number is supplied without archive_code, or inventory_number without both.',
      recovery:
        'Supply archive_code before archive_number, and both archive_code and archive_number before inventory_number.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'reversed_years',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'year_from is later than year_to.',
      recovery: 'Set year_from to a year no later than year_to.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'unknown_reference_value',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The holding archive code is unlisted or could not be checked.',
      recovery: archiveCodeRecovery,
      thrownBy: 'service',
    },
    {
      reason: 'transcription_archive_unavailable',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'Transcription search rejects a listed archive code.',
      recovery: transcriptionArchiveRecovery,
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'page_out_of_range',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The requested offset exceeds the accessible transcription search window.',
      recovery: 'Narrow by archive, inventory, or years and restart at offset zero.',
      thrownBy: 'service',
    },
    {
      reason: 'retry_deadline_exceeded',
      code: JsonRpcErrorCode.Timeout,
      when: 'Open Archives did not answer within the upstream retry deadline.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Open Archives returned a transient server error or network failure.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Open Archives rate-limited the request.',
      recovery: rateLimitedHint,
      retryable: true,
      thrownBy: 'service',
    },
  ],
  input: z.object({
    query: z
      .string()
      .trim()
      .min(1)
      .describe(
        'Full-text query. Double quotes match a phrase, * or ? match wildcards, and hyphenated words are normalized to phrases. Use "*" with archive_code, archive_number, and inventory_number to browse an inventory in page order.',
      ),
    archive_code: optionalText.describe(
      'Case-insensitive holding archive code. Only some listed archives support transcription search.',
    ),
    archive_number: optionalText.describe('Archive collection number, requires archive_code.'),
    inventory_number: optionalText.describe('Inventory number, requires both archive fields.'),
    year_from: year.describe('Earliest year in the inventory span.'),
    year_to: year.describe('Latest year in the inventory span.'),
    limit,
    offset,
  }),
  output: z.object({
    source: z.string().describe('Transcription provider.'),
    total: z.number().int().describe('Reported number of matching pages.'),
    total_is_lower_bound: z.boolean().describe('True when the count reaches the upstream ceiling.'),
    offset: z.number().int().describe('Starting result position.'),
    limit: z.number().int().describe('Effective page size.'),
    has_more: z.boolean().describe('Another accessible page follows.'),
    next_offset: z.number().int().optional().describe('Offset for the next request.'),
    facets: z
      .object({
        level: z
          .enum(['archive', 'collection', 'inventory'])
          .describe('Scope level represented by each facet bucket.'),
        buckets: z
          .array(z.record(z.string(), z.unknown()))
          .describe('Matching scope counts ordered largest first.'),
      })
      .optional()
      .describe(
        'Per-scope match counts for narrowing, omitted when all three location filters are set.',
      ),
    pages: z
      .array(
        z
          .object({
            id: z.string().describe('ID for genealogy_get_transcription.'),
            archive: z.record(z.string(), z.unknown()).describe('Holding archive.'),
            archive_number: z.record(z.string(), z.unknown()).describe('Archival collection.'),
            inventory: z
              .record(z.string(), z.unknown())
              .optional()
              .describe('Inventory, when supplied.'),
            page: z.string().describe('Source page number.'),
            url: z.string().optional().describe('Public transcription page.'),
            snippets: z.array(z.string()).describe('Source snippets with emphasis markers.'),
          })
          .describe('One matching transcribed page.'),
      )
      .describe('Pages matching the query.'),
    notices: z
      .array(z.string())
      .describe('Pagination, query-normalization and empty-result guidance.'),
  }),
  handler: (input, ctx) => searchTranscriptions(input, ctx.signal),
  format: formatData,
});
