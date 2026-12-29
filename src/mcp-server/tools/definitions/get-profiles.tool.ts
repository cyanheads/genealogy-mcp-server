/** @fileoverview Read WikiTree profiles with optional biographies, categories and images. */

import { tool } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';
import {
  getProfiles,
  getProfilesInput,
  getProfilesOutput,
} from '../../../services/wikitree/get-profiles.js';
import { withWikiTreeDeadline } from '../../../services/wikitree/wiki-request.js';

/** Read WikiTree Profiles. */
export const getProfilesTool = tool('genealogy_get_profiles', {
  title: 'Read WikiTree Profiles',
  description:
    'Read up to 100 WikiTree profiles in request order, with optional biographies, categories, photos and document scans. Use genealogy_search_profiles to find profile IDs or locate an unresolved profile. Cite the linked WikiTree profile when using its contributor research.',
  annotations: readOnly,
  errors: [
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'WikiTree did not finish within the 45-second call deadline.',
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
      when: 'WikiTree returned a transient server error or network failure.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'WikiTree throttled or exhausted the anonymous request quota.',
      recovery: rateLimitedHint,
      retryable: true,
      thrownBy: 'service',
    },
  ],
  input: getProfilesInput,
  output: getProfilesOutput,
  handler: (input, ctx) =>
    withWikiTreeDeadline(ctx.signal, (deadline) => getProfiles(input, deadline)),
  format: formatData,
});
