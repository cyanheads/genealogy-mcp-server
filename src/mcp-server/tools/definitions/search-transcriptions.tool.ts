/** @fileoverview Search Open Archives transcribed pages by phrase or wildcard and filter by archive or inventory span. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import {
  formatData,
  limit,
  offset,
  optionalText,
  readOnly,
  year,
} from '../../../services/genealogy/tool-fields.js';
import { searchTranscriptions } from '../../../services/open-archives/transcriptions.js';
export const searchTranscriptionsTool = tool('genealogy_search_transcriptions', {
  description:
    'Search Open Archives transcribed pages by phrase or wildcard and filter by archive or inventory span. Pass a result ID to genealogy_get_transcription for full text.',
  annotations: readOnly,
  input: z.object({
    query: z
      .string()
      .trim()
      .min(1)
      .describe('Full-text query. Double quotes match a phrase, * or ? match wildcards.'),
    archive_code: optionalText.describe('Holding archive code.'),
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
            inventory: z.record(z.string(), z.unknown()).describe('Inventory.'),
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
