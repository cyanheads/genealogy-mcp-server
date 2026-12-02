/** @fileoverview Read WikiTree profiles in request order, with optional biographies or categories. */

import { tool } from '@cyanheads/mcp-ts-core';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import {
  getProfiles,
  getProfilesInput,
  getProfilesOutput,
} from '../../../services/wikitree/get-profiles.js';
import { wikiTreeDeadline } from '../../../services/wikitree/wiki-request.js';

/** Read WikiTree Profiles. */
export const getProfilesTool = tool('genealogy_get_profiles', {
  title: 'Read WikiTree Profiles',
  description:
    'Read up to 100 WikiTree profiles in request order, with optional biographies or categories. Use genealogy_search_profiles to find profile IDs or locate an unresolved profile. Cite the linked WikiTree profile when using its contributor research.',
  annotations: readOnly,
  input: getProfilesInput,
  output: getProfilesOutput,
  handler: (input, ctx) => getProfiles(input, wikiTreeDeadline(ctx.signal)),
  format: formatData,
});
