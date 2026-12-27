/** @fileoverview Compare two WikiTree pedigrees for shared ancestors and the nearest ties. */

import { tool } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';
import {
  commonAncestorsDeadlineRecovery,
  findCommonAncestors,
  findCommonAncestorsInput,
  findCommonAncestorsOutput,
} from '../../../services/wikitree/find-common-ancestors.js';

/** Find Common WikiTree Ancestors. */
export const findCommonAncestorsTool = tool('genealogy_find_common_ancestors', {
  title: 'Find Common WikiTree Ancestors',
  description:
    'Compare the visible ancestors of two WikiTree profiles within a generation limit. Returns shared ancestors ordered by combined distance, a page at a time with common_total and next_offset, and on every page all ties for the shortest combined distance with their lines of descent, gender-neutral kinship relationships (full, half, or undetermined), and pedigree_collapse flags when any shared ancestor is reached by multiple lines on either side, including a starting profile when it is an ancestor of the other. Reports same_profile when both keys resolve to one profile. Counts unavailable parent slots on each side; set include_open_ends to list them, or use genealogy_get_relatives to inspect either profile’s pedigree and gaps.',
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
      when: 'The pedigree comparison reached the shared 45-second call deadline.',
      retryable: true,
      thrownBy: 'service',
      recovery: commonAncestorsDeadlineRecovery,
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
  input: findCommonAncestorsInput,
  output: findCommonAncestorsOutput,
  handler: (input, ctx) => findCommonAncestors(input, ctx.signal),
  format: formatData,
});
