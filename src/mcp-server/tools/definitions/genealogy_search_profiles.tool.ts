/** src/mcp-server/tools/definitions/genealogy_search_profiles.tool.ts — Search WikiTree Profiles. */

import { tool } from '@cyanheads/mcp-ts-core';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import {
  searchProfiles,
  searchProfilesInput,
  searchProfilesOutput,
} from '../../../services/wikitree/search-profiles.js';
import { wikiTreeDeadline } from '../../../services/wikitree/tool-output.js';

/** Search WikiTree Profiles. */
export const searchProfilesTool = tool('genealogy_search_profiles', {
  title: 'Search WikiTree Profiles',
  description:
    'Find visible WikiTree profiles by name, dates, places, gender, or parent names. Use returned IDs with genealogy_get_profiles for biographies and citations, or genealogy_get_relatives for family links. Continue with next_offset when present.',
  annotations: readOnly,
  input: searchProfilesInput,
  output: searchProfilesOutput,
  handler: (input, ctx) => searchProfiles(input, wikiTreeDeadline(ctx.signal)),
  format: formatData,
});
