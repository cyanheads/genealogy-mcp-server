/** @fileoverview Read one full archival record by its ID or canonical URL. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { historicalYearTo } from '../../../services/genealogy/search-records.js';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';
import { getMirrorRecord, parseMirrorRecordId } from '../../../services/mirror/mirror-service.js';
import { archiveCodeRecovery } from '../../../services/open-archives/client.js';
import { readArchiveRecord } from '../../../services/open-archives/read-record.js';
import {
  readRegisterRecord,
  registerId,
} from '../../../services/riksarkivet/read-register-entry.js';
import { seBirths, seMarriages } from '../../../services/riksarkivet/registers.js';

export const getRecordTool = tool('genealogy_get_record', {
  title: 'Read Archival Record',
  description:
    'Read a full record from Open Archives, the Swedish birth and marriage registers, or mirrored Swedish court books (se_medelstad_court, se_vastra_harad_court) by its ID or canonical URL. Returns its source citation, scan links, people, events and relationships. Obtain an ID with genealogy_search_records.',
  annotations: readOnly,
  errors: [
    {
      reason: 'invalid_identifier',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'record_id is not a valid Open Archives, Riksarkivet, or mirrored Swedish court identifier or record URL.',
      recovery:
        'Copy record_id or the canonical record URL from a genealogy_search_records result on openarchieven, se_births, se_marriages, se_medelstad_court or se_vastra_harad_court.',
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
      reason: 'mirror_disabled',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The selected source requires the disabled local mirror.',
      recovery: 'Select an available live source from genealogy_list_reference.',
      thrownBy: 'service',
    },
    {
      reason: 'mirror_not_ready',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'A complete compatible snapshot is unavailable.',
      recovery:
        'Initialize a compatible mirror or check genealogy_list_reference with topic=sources and filter set to the source ID.',
      thrownBy: 'service',
    },
    {
      reason: 'retry_deadline_exceeded',
      code: JsonRpcErrorCode.Timeout,
      when: 'The archive did not answer within the upstream retry deadline.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The archive returned a transient server error or network failure.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'The archive rate-limited the request.',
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
        'archive_code:identifier or an Open Archives HTTPS record URL, including a language suffix (/nl, /en, /de, or /fr), with a case-insensitive archive code. For the Swedish registers, riksarkivet:ID or a https://data.riksarkivet.se/register/ URL, with a case-sensitive ID. For mirrored Swedish court books, se_medelstad_court:<Loepnr> or se_vastra_harad_court:<Paragraf.Id>.',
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
  handler: ({ record_id }, ctx) => {
    const mirrored = parseMirrorRecordId(record_id);
    if (mirrored !== undefined) {
      return getMirrorRecord(mirrored.sourceId, mirrored.recordId, ctx.signal);
    }
    const register = registerId(record_id);
    return register === undefined
      ? readArchiveRecord(record_id, ctx.signal)
      : readRegisterRecord(
          register,
          {
            default: historicalYearTo(seBirths.descriptor),
            marriage: historicalYearTo(seMarriages.descriptor),
          },
          ctx.signal,
        );
  },
  format: formatData,
});
