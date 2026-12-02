/** src/mcp-server/tools/definitions/genealogy_find_common_ancestors.tool.ts — Find Common WikiTree Ancestors. */

import { tool } from '@cyanheads/mcp-ts-core';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import {
  findCommonAncestors,
  findCommonAncestorsInput,
  findCommonAncestorsOutput,
} from '../../../services/wikitree/find-common-ancestors.js';
import { pedigreeErrors, wikiTreeDeadline } from '../../../services/wikitree/tool-output.js';

/** Find Common WikiTree Ancestors. */
export const findCommonAncestorsTool = tool('genealogy_find_common_ancestors', {
  title: 'Find Common WikiTree Ancestors',
  description:
    'Compare the visible ancestors of two WikiTree profiles within a generation limit. Returns all shared ancestors and all ties for the shortest combined distance. Use genealogy_get_relatives to inspect either profile’s pedigree and gaps.',
  annotations: readOnly,
  errors: pedigreeErrors,
  input: findCommonAncestorsInput,
  output: findCommonAncestorsOutput,
  handler: (input, ctx) => findCommonAncestors(input, wikiTreeDeadline(ctx.signal)),
  format: formatData,
});
