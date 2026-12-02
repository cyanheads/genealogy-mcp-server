/** src/mcp-server/tools/definitions/genealogy_find_common_ancestors.tool.ts — Find Common WikiTree Ancestors. */

import { tool } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  findCommonAncestors,
  findCommonAncestorsInput,
  findCommonAncestorsOutput,
} from '../../../services/wikitree/find-common-ancestors.js';
import { formatWikiTree, wikiTreeDeadline } from '../../../services/wikitree/tool-output.js';

/** Find Common WikiTree Ancestors. */
export const findCommonAncestorsTool = tool('genealogy_find_common_ancestors', {
  title: 'Find Common WikiTree Ancestors',
  description:
    'Compare complete visible WikiTree ancestor walks to find shared ancestors and the nearest ties by combined generation distance. Use genealogy_get_relatives to inspect gaps or narrow a walk that exceeds the deadline.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  errors: [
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
  format: (result) => formatWikiTree(result),
});
