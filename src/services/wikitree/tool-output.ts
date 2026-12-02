/** @fileoverview Shared WikiTree call deadline and pedigree failure contract. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

/** Bound the full WikiTree operation, including quota waits and all continuation pages. */
export function wikiTreeDeadline(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
}

/** Failures shared by individual pedigree pages and common-ancestor comparisons. */
export const pedigreeErrors = [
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
] as const;
