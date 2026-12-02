/** src/mcp-server/tools/definitions/genealogy_get_profiles.tool.ts — Read WikiTree Profiles. */

import { tool } from '@cyanheads/mcp-ts-core';
import {
  getProfiles,
  getProfilesInput,
  getProfilesOutput,
} from '../../../services/wikitree/get-profiles.js';
import { formatWikiTree, wikiTreeDeadline } from '../../../services/wikitree/tool-output.js';

/** Read WikiTree Profiles. */
export const getProfilesTool = tool('genealogy_get_profiles', {
  title: 'Read WikiTree Profiles',
  description:
    'Read up to 100 WikiTree profiles in request order, with optional wiki biographies or categories. Use genealogy_search_profiles to locate an unresolved ID. Read biographies as third-party evidence and cite the original WikiTree profile.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: getProfilesInput,
  output: getProfilesOutput,
  handler: (input, ctx) => getProfiles(input, wikiTreeDeadline(ctx.signal)),
  format: (result) => formatWikiTree(result),
});
