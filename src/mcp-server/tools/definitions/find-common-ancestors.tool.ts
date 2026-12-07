/** @fileoverview Compare two WikiTree pedigrees for shared ancestors and the nearest ties. */

import { tool } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import {
  findCommonAncestors,
  findCommonAncestorsInput,
  findCommonAncestorsOutput,
} from '../../../services/wikitree/find-common-ancestors.js';
import { wikiTreeDeadline } from '../../../services/wikitree/wiki-request.js';

/** Find Common WikiTree Ancestors. */
export const findCommonAncestorsTool = tool('genealogy_find_common_ancestors', {
  title: 'Find Common WikiTree Ancestors',
  description:
    'Compare the visible ancestors of two WikiTree profiles within a generation limit. Returns shared ancestors ordered by combined distance, a page at a time with common_total and next_offset, and on every page all ties for the shortest combined distance, including a starting profile when it is an ancestor of the other. Reports same_profile when both keys resolve to one profile. Counts unavailable parent slots on each side; set include_open_ends to list them, or use genealogy_get_relatives to inspect either profile’s pedigree and gaps.',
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
  ],
  input: findCommonAncestorsInput,
  output: findCommonAncestorsOutput,
  handler: (input, ctx) => findCommonAncestors(input, wikiTreeDeadline(ctx.signal)),
  format: formatData,
});
