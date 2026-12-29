/** @fileoverview Read one full archival record by its ID or canonical URL. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { historicalYearTo } from '../../../services/genealogy/search-records.js';
import {
  formatData,
  offset,
  pageLimit,
  readOnly,
} from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';
import { getMirrorRecord, parseMirrorRecordId } from '../../../services/mirror/mirror-service.js';
import { archiveRecordPage } from '../../../services/open-archives/archive-record-page.js';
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
    'Read an Open Archives record, Swedish birth or marriage entry, or mirrored Swedish court case (se_medelstad_court, se_vastra_harad_court) by ID or URL from genealogy_search_records. Returns its source citation, scan links, people, events and relationships. Continue with next_offset until both people and links are exhausted.',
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
    offset,
    limit: pageLimit(100).describe(
      'Maximum people and maximum citation links per page, 100 each by default.',
    ),
    record_id: z
      .string()
      .trim()
      .min(1)
      .describe(
        'archive_code:identifier or an Open Archives HTTP(S) record URL including older openarch.nl links and language suffixes (/nl, /en, /de, or /fr), with a case-insensitive archive code. For the Swedish registers, riksarkivet:ID or a https://data.riksarkivet.se/register/ URL, with a case-sensitive ID. For mirrored Swedish court books, se_medelstad_court:<Loepnr> or se_vastra_harad_court:<Paragraf.Id>.',
      ),
  }),
  output: z.object({
    source: z.string().describe('Record provider.'),
    record_id: z.string().describe('Archive and record identifier.'),
    found: z.boolean().describe('Whether the record exists.'),
    persons_total: z.int().nonnegative().optional().describe('Total people in the visible record.'),
    links_total: z
      .int()
      .nonnegative()
      .optional()
      .describe('Total distinct citation links in the visible record.'),
    next_offset: z
      .int()
      .positive()
      .optional()
      .describe('Continue at this offset when either people or links remain.'),
    citation: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'Holding institution, archival reference, links and remaining source_metadata. Open Archives scans carry a zero-based position in the original scan list and optional attributes. original_index, scans[].uri_index and scans[].viewer_index are zero-based positions in the complete links list across pages.',
      ),
    event: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('First event and source attributes not already represented by named fields.'),
    additional_events: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe('Further events in source order.'),
    persons: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe('People on this page with names, roles and remaining source attributes.'),
    relations: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe(
        'Relations involving people on this page, plus unresolved relations on the first page.',
      ),
    url: z.string().optional().describe('Public record URL.'),
    guidance: z.string().optional().describe('How to recover from a missing record.'),
  }),
  handler: async ({ record_id, offset, limit }, ctx) => {
    const end = offset + limit;
    const swedish = parseMirrorRecordId(record_id) ?? registerId(record_id);
    if (swedish === undefined) {
      const record = await readArchiveRecord(record_id, ctx.signal);
      if (!record.found) return record;
      return {
        ...archiveRecordPage(record, offset, end),
        persons_total: record.persons.length,
        links_total: record.citation.links.length,
        ...(end < Math.max(record.persons.length, record.citation.links.length) && {
          next_offset: end,
        }),
      };
    }
    const record =
      typeof swedish !== 'string'
        ? await getMirrorRecord(swedish.sourceId, swedish.recordId, ctx.signal)
        : await readRegisterRecord(
            swedish,
            {
              default: historicalYearTo(seBirths.descriptor),
              marriage: historicalYearTo(seMarriages.descriptor),
            },
            ctx.signal,
          );
    if (!record.found) return record;
    const persons = record.persons;
    return {
      ...record,
      persons: persons?.slice(offset, end),
      persons_total: persons?.length,
      links_total: 0,
      ...(persons && end < persons.length && { next_offset: end }),
    };
  },
  format: formatData,
});
