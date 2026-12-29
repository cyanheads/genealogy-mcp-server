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
    'Find WikiTree candidates for up to 12 people in an Open Archives record or Swedish birth or marriage entry. Compare names, dates and places, and check parent and spouse links. Witnesses and officials are skipped unless include_witnesses is true. Swedish baptism witness prose is always skipped. See skipped_persons, deferred_persons and unmatched for omissions. Candidates sort by fewest conflicts, corroborated family links, most agreements, then numeric WikiTree ID. No scores.',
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
      when: 'The archive read or WikiTree comparisons reached their deadline.',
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
