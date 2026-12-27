/** @fileoverview Trace WikiTree parents or children by generation, or read immediate family. */

import { tool } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';
import {
  getRelatives,
  getRelativesInput,
  getRelativesOutput,
  relativesDeadlineRecovery,
} from '../../../services/wikitree/get-relatives.js';

/** Read WikiTree Relatives. */
export const getRelativesTool = tool('genealogy_get_relatives', {
  title: 'Read WikiTree Relatives',
  description:
    'Trace parents or children by generation, or read immediate parents, siblings, spouses, and children with recorded marriages. Continue with next_offset when present. Use genealogy_find_common_ancestors to compare two pedigrees.',
  annotations: readOnly,
  errors: [
    {
      reason: 'pedigree_permission_denied',
      code: JsonRpcErrorCode.Forbidden,
      when: 'WikiTree declines permission to traverse the starting profile.',
      retryable: false,
      thrownBy: 'service',
      recovery: 'Open the public WikiTree profile or choose a different starting profile.',
    },
    {
      reason: 'walk_incomplete',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'WikiTree returns an inconsistent or stalled pedigree walk.',
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Retry with fewer generations or use genealogy_get_profiles for the starting profiles.',
    },
    {
      reason: 'walk_deadline',
      code: JsonRpcErrorCode.Timeout,
      when: 'The pedigree walk reached the shared 45-second call deadline.',
      retryable: true,
      thrownBy: 'service',
      recovery: relativesDeadlineRecovery,
    },
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'An immediate-family lookup reached the shared 45-second call deadline.',
      retryable: true,
      thrownBy: 'service',
      recovery: unavailableHint,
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
  input: getRelativesInput,
  output: getRelativesOutput,
  handler: (input, ctx) => getRelatives(input, ctx.signal),
  format: formatData,
});
