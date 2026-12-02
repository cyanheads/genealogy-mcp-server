/** src/mcp-server/tools/definitions/genealogy_get_relatives.tool.ts — Read WikiTree Relatives. */

import { tool } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  getRelatives,
  getRelativesInput,
  getRelativesOutput,
} from '../../../services/wikitree/get-relatives.js';
import { formatWikiTree, wikiTreeDeadline } from '../../../services/wikitree/tool-output.js';

/** Read WikiTree Relatives. */
export const getRelativesTool = tool('genealogy_get_relatives', {
  title: 'Read WikiTree Relatives',
  description:
    'Trace parents or children by generation, or read immediate parents, siblings, spouses, and children with recorded marriages. Continue with next_offset when present. Use genealogy_find_common_ancestors to compare two pedigrees.',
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
  input: getRelativesInput,
  output: getRelativesOutput,
  handler: (input, ctx) => getRelatives(input, wikiTreeDeadline(ctx.signal)),
  format: (result) => formatWikiTree(result),
});
