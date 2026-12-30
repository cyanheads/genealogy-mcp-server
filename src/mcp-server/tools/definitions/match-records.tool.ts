/**
 * @fileoverview Match documentary records against a WikiTree profile or structured person.
 * @module mcp-server/tools/definitions/match-records
 */
import { tool } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  hasPersonInput,
  matchRecords,
  matchRecordsInput,
  matchRecordsOutput,
} from '../../../services/genealogy/match-records.js';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';

/** Match Documentary Records for a Person. */
export const matchRecordsTool = tool('genealogy_match_records', {
  title: 'Match Documentary Records for a Person',
  description:
    'Find records for a WikiTree id or a structured person, never both. Search up to three surnames (birth indexes use the birth surname only). Narrow with country, kinds or sources. On Open Archives, kinds selects events within the collection. Results include field comparisons (agrees, conflicts, not_recorded), new facts (adds), cross-archive copies, source counts and biography citation status in id mode. Matches sort by fewest conflicts, most agreements, exact birth or death date agreement, earliest event date, source and ID. No scores.',
  annotations: readOnly,
  errors: [
    {
      reason: 'empty_term',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A person first_name, last_name or birth_surname contains no letter or digit.',
      recovery: 'Include at least one letter or digit in each search name, or omit the field.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'subject_required',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'Neither id nor a populated person object was supplied.',
      recovery:
        'Provide either a WikiTree id or a structured person object with at least a name, then retry.',
      retryable: false,
    },
    {
      reason: 'conflicting_subject',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'Both id and a populated person object were supplied together.',
      recovery: 'Provide either id to read from WikiTree or person for manual matching, not both.',
      retryable: false,
    },
    {
      reason: 'name_required',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The person object supplied neither a given name nor a surname.',
      recovery: 'Provide at least first_name, last_name, or birth_surname in person and retry.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'reversed_years',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'person.birth_date is later than person.death_date.',
      recovery: 'Set birth_date to a year no later than death_date and retry.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'conflicting_filters',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'sources names a record source excluded by country or kinds.',
      recovery:
        'Remove conflicting sources, kinds, or country filters, or check genealogy_list_reference with topic=sources.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'WikiTree or the overall record matching request reached its call deadline.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'retry_deadline_exceeded',
      code: JsonRpcErrorCode.Timeout,
      when: 'WikiTree did not answer within the upstream retry deadline.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'WikiTree returned a transient server error or network failure while loading id.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'WikiTree throttled or exhausted the anonymous request quota while loading id.',
      recovery: rateLimitedHint,
      retryable: true,
      thrownBy: 'service',
    },
  ],
  input: matchRecordsInput,
  output: matchRecordsOutput,
  handler: (input, ctx) => {
    const hasId = input.id !== undefined;
    const hasPerson = hasPersonInput(input.person);
    if (hasId && hasPerson) {
      throw ctx.fail('conflicting_subject', 'Provide either id or person, not both.');
    }
    if (!hasId && !hasPerson) {
      throw ctx.fail(
        'subject_required',
        'Provide either a WikiTree id or a structured person object.',
      );
    }
    return matchRecords(input, ctx.signal);
  },
  format: formatData,
});
