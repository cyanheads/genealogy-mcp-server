/**
 * @fileoverview Match the people named in an archival record to WikiTree profiles.
 * @module mcp-server/tools/definitions/match-profiles
 */
import { tool } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  matchProfiles,
  matchProfilesInput,
  matchProfilesOutput,
} from '../../../services/genealogy/match-profiles.js';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';
import { archiveCodeRecovery } from '../../../services/open-archives/client.js';

/** Match Record People to WikiTree Profiles. */
export const matchProfilesTool = tool('genealogy_match_profiles', {
  title: 'Match Record People to WikiTree Profiles',
  description:
    'Read an archival record from Open Archives or the Swedish birth and marriage registers (same IDs and URLs as genealogy_get_record) and search WikiTree for the people named in it. Skips witness and official-only roles by default unless include_witnesses is true (reporting them in skipped_persons, with Swedish witnessOfBaptism prose always skipped), searches up to 12 people by role priority under a shared 45-second WikiTree deadline, compares fields and chronology, and corroborates parent-child links (from returned Father/Mother IDs) and spousal links (via one batched getRelatives call) under active privacy rules. Orders candidates deterministically by fewest conflicts, family-link corroboration, most agrees, and numeric WikiTree ID without scores or percentages.',
  annotations: readOnly,
  errors: [
    {
      reason: 'invalid_identifier',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'record_id is not a valid Open Archives or Riksarkivet identifier or URL.',
      recovery:
        'Copy record_id or the canonical URL from a genealogy_search_records result on openarchieven, se_births, or se_marriages.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'unknown_reference_value',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The archive code in record_id is unknown to Open Archives.',
      recovery: archiveCodeRecovery,
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'WikiTree searches did not complete within the shared 45-second deadline.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'retry_deadline_exceeded',
      code: JsonRpcErrorCode.Timeout,
      when: 'The archive or WikiTree did not answer within the upstream retry deadline.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The archive or WikiTree returned a transient server error or network failure.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'The archive or WikiTree throttled or exhausted the request quota.',
      recovery: rateLimitedHint,
      retryable: true,
      thrownBy: 'service',
    },
  ],
  input: matchProfilesInput,
  output: matchProfilesOutput,
  handler: (input, ctx) => matchProfiles(input, ctx.signal),
  format: formatData,
});
