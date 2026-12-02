/** @fileoverview Read an Open Archives record by its ID or canonical URL. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import { readArchiveRecord } from '../../../services/open-archives/read-record.js';
export const getRecordTool = tool('genealogy_get_record', {
  description:
    'Read an Open Archives record by its ID or canonical URL. Returns its source citation, scan links, people, events and relationships. Obtain an ID with genealogy_search_records.',
  annotations: readOnly,
  input: z.object({
    record_id: z
      .string()
      .trim()
      .min(1)
      .describe('archive_code:identifier or canonical URL from genealogy_search_records.'),
  }),
  output: z.object({
    source: z.string().describe('Record provider.'),
    record_id: z.string().describe('Archive and record identifier.'),
    found: z.boolean().describe('Whether the record exists.'),
    citation: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'Holding institution, archival reference, scan links and original source metadata.',
      ),
    event: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('First event and original attributes, when the record has an event.'),
    additional_events: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe('Further events in source order.'),
    persons: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe('People with names, roles and source attributes.'),
    relations: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe('Original person-event and person-person relations.'),
    url: z.string().optional().describe('Public record URL.'),
    guidance: z.string().optional().describe('How to recover from a missing record.'),
  }),
  handler: (input, ctx) => readArchiveRecord(input.record_id, ctx.signal),
  format: formatData,
});
