/** src/mcp-server/tools/definitions/genealogy_search_profiles.tool.ts — Search WikiTree Profiles. */

import { tool } from '@cyanheads/mcp-ts-core';
import {
  searchProfiles,
  searchProfilesInput,
  searchProfilesOutput,
} from '../../../services/wikitree/search-profiles.js';
import { formatWikiTree, wikiTreeDeadline } from '../../../services/wikitree/tool-output.js';

/** Search WikiTree Profiles. */
export const searchProfilesTool = tool('genealogy_search_profiles', {
  title: 'Search WikiTree Profiles',
  description:
    'Find public WikiTree profiles by name, dates, places, or parent names. Pass returned IDs to genealogy_get_profiles or genealogy_get_relatives. Continue with next_offset when present. Use genealogy_list_reference for profile identifiers and date guidance.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: searchProfilesInput,
  output: searchProfilesOutput,
  handler: (input, ctx) => searchProfiles(input, wikiTreeDeadline(ctx.signal)),
  format: (result) => formatWikiTree(result),
});
