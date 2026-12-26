/** @fileoverview Read an Open Archives record by its ID or canonical URL. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';
import { archiveCodeRecovery } from '../../../services/open-archives/client.js';
import { readArchiveRecord } from '../../../services/open-archives/read-record.js';
export const getRecordTool = tool('genealogy_get_record', {
  title: 'Read Open Archives Record',
  description:
    'Read an Open Archives record by its ID or canonical URL. Returns its source citation, scan links, people, events and relationships. Obtain an ID with genealogy_search_records.',
  annotations: readOnly,
  errors: [
    {
      reason: 'invalid_identifier',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'record_id is not a valid archive_code:identifier key or Open Archives record URL.',
      recovery:
        'Copy record_id or the canonical record URL from a genealogy_search_records openarchieven result.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'unknown_reference_value',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The archive code in the record ID or URL is unknown.',
      recovery: archiveCodeRecovery,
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
    record_id: z
      .string()
      .trim()
      .min(1)
      .describe(
        'archive_code:identifier or an Open Archives HTTPS record URL, including a language suffix (/nl, /en, /de, or /fr). The archive code is case-insensitive.',
      ),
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
