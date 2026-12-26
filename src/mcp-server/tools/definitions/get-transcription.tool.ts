/** @fileoverview Read a transcribed Open Archives page in full, with the holding archive, inventory reference and scan link. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';
import { readTranscription } from '../../../services/open-archives/transcriptions.js';
export const getTranscriptionTool = tool('genealogy_get_transcription', {
  title: 'Read Open Archives Transcription',
  description:
    'Read a transcribed Open Archives page in full, with the holding archive, inventory reference and scan link. Supply an ID from genealogy_search_transcriptions.',
  annotations: readOnly,
  errors: [
    {
      reason: 'invalid_identifier',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'id is not a valid transcription ID or Open Archives transcription URL.',
      recovery: 'Copy id or the canonical page URL from a genealogy_search_transcriptions result.',
      retryable: false,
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
    id: z
      .string()
      .trim()
      .min(1)
      .describe('Page ID or canonical URL from genealogy_search_transcriptions.'),
  }),
  output: z.object({
    source: z.string().describe('Transcription provider.'),
    id: z.string().describe('Opaque page identifier.'),
    found: z.boolean().describe('Whether the page exists.'),
    guidance: z.string().optional().describe('Next action for an unknown identifier.'),
    text: z.string().optional().describe('Complete source transcription.'),
    page: z.string().optional().describe('Page number as recorded.'),
    archive: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Holding archive name, code and ISIL.'),
    archive_number: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Archive collection number, title and URL.'),
    inventory: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Inventory number, title and URL, when supplied.'),
    url: z.string().optional().describe('Public page URL.'),
    scan_url: z.string().optional().describe('Source scan viewer URL, when supplied.'),
  }),
  handler: (input, ctx) => readTranscription(input.id, ctx.signal),
  format: formatData,
});
