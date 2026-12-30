/** @fileoverview Search visible WikiTree profiles by name with optional filters. */

import { tool } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';
import {
  birthDateRestricted,
  searchProfiles,
  searchProfilesInput,
  searchProfilesOutput,
} from '../../../services/wikitree/search-profiles.js';
import { withWikiTreeDeadline } from '../../../services/wikitree/wiki-request.js';

/** Search WikiTree Profiles. */
export const searchProfilesTool = tool('genealogy_search_profiles', {
  title: 'Search WikiTree Profiles',
  description:
    'Find visible WikiTree profiles by first_name or last_name. Supply both last_name and last_name_current to match birth and current surnames respectively by default. Dates, places, gender, preferred name and parent names narrow the search. Use returned IDs with genealogy_get_profiles for biographies and citations, or genealogy_get_relatives for family links. Continue with next_offset when present.',
  annotations: readOnly,
  errors: [
    {
      reason: 'empty_term',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A supplied name or place contains no letter or digit.',
      recovery: 'Include at least one letter or digit in each name or place, or omit the field.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'search_name_required',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'WikiTree reports that the search has no usable name.',
      recovery: 'Provide first_name or last_name as a nonblank name.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: birthDateRestricted,
      code: JsonRpcErrorCode.InvalidParams,
      when: 'WikiTree refuses an anonymous search by a birth date from 1940 on.',
      recovery:
        'Remove birth_date or use a date before 1940. death_date and the other filters still narrow the search.',
      retryable: false,
      thrownBy: 'service',
    },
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
  input: searchProfilesInput,
  output: searchProfilesOutput,
  handler: (input, ctx) =>
    withWikiTreeDeadline(ctx.signal, (deadline) => searchProfiles(input, deadline)),
  format: formatData,
});
