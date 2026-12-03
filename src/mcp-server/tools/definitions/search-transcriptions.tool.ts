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
import { archiveCodeRecovery } from '../../../services/open-archives/client.js';
import { searchTranscriptions } from '../../../services/open-archives/transcriptions.js';
export const searchTranscriptionsTool = tool('genealogy_search_transcriptions', {
  title: 'Search Open Archives Transcriptions',
  description:
    'Search the text of Open Archives pages by word, phrase, or wildcard. Filter by holding archive or inventory years and pass an ID to genealogy_get_transcription for the full page. Continue with next_offset when present.',
  annotations: readOnly,
  errors: [
    {
      reason: 'unknown_reference_value',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The holding archive code is unknown.',
      recovery: archiveCodeRecovery,
      thrownBy: 'service',
    },
    {
      reason: 'page_out_of_range',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The requested offset exceeds the accessible transcription search window.',
      recovery: 'Narrow by archive, inventory, or years and restart at offset zero.',
      thrownBy: 'service',
    },
  ],
  input: z.object({
    query: z
      .string()
      .trim()
      .min(1)
      .describe('Full-text query. Double quotes match a phrase, * or ? match wildcards.'),
    archive_code: optionalText.describe('Case-insensitive holding archive code.'),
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
    notices: z.array(z.string()).describe('Pagination and empty result guidance.'),
  }),
  handler: (input, ctx) => searchTranscriptions(input, ctx.signal),
  format: formatData,
});
