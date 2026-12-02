/** src/services/wikitree/find-common-ancestors.ts — Intersect two complete ancestor walks. */

import { z } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '../../config/server-config.js';
import { profileKeySchema, profileSummarySchema, source } from './profile.js';
import { requireProfileKey } from './read-people.js';
import { missingRootGuidance, openEndSchema, walkPedigree } from './walk-pedigree.js';

/** Starting profiles and maximum ancestor depth for both walks. */
export const findCommonAncestorsInput = z.object({
  a: profileKeySchema.describe(
    'First WikiTree numeric ID, page name, or profile link from genealogy_search_profiles.',
  ),
  b: profileKeySchema.describe(
    'Second WikiTree numeric ID, page name, or profile link from genealogy_search_profiles.',
  ),
  generations: z
    .int()
    .min(1)
    .max(25)
    .default(10)
    .describe('Maximum generations of ancestors per profile.'),
});

const ancestor = profileSummarySchema
  .extend({
    generations_from_a: z
      .int()
      .nonnegative()
      .describe('Shortest published ancestor distance from profile a, or zero for a itself.'),
    generations_from_b: z
      .int()
      .nonnegative()
      .describe('Shortest published ancestor distance from profile b, or zero for b itself.'),
  })
  .describe('Shared ancestor with generation distance from both profiles.');

/** Shared ancestors, distances, and the scope of the two walks. */
export const findCommonAncestorsOutput = z.object({
  source: z.literal(source).describe('The WikiTree shared tree.'),
  found: z.literal(false).optional().describe('False when a starting profile cannot be shown.'),
  guidance: z
    .string()
    .optional()
    .describe('How to find a visible starting profile or inspect gaps.'),
  a: profileSummarySchema.optional().describe('First starting profile.'),
  b: profileSummarySchema.optional().describe('Second starting profile.'),
  same_profile: z
    .literal(true)
    .optional()
    .describe('True when both keys resolve to the same visible profile.'),
  generations: z
    .int()
    .positive()
    .optional()
    .describe('Maximum generations searched for each profile.'),
  common: z
    .array(ancestor)
    .optional()
    .describe('Shared visible ancestors, ordered by combined generation distance.'),
  nearest: z
    .array(ancestor)
    .optional()
    .describe('All ancestors tied for the shortest combined generation distance.'),
  searched_a: z.int().nonnegative().optional().describe('Visible ancestors searched from a.'),
  searched_b: z.int().nonnegative().optional().describe('Visible ancestors searched from b.'),
  open_ends_a: z
    .array(openEndSchema)
    .optional()
    .describe('Unavailable parent slots encountered from a.'),
  open_ends_b: z
    .array(openEndSchema)
    .optional()
    .describe('Unavailable parent slots encountered from b.'),
});

const distance = (row: z.infer<typeof ancestor>) => row.generations_from_a + row.generations_from_b;

/** Complete both walks with a common cancellation boundary before reporting shared ancestors. */
export async function findCommonAncestors(
  input: z.infer<typeof findCommonAncestorsInput>,
  signal: AbortSignal,
): Promise<z.infer<typeof findCommonAncestorsOutput>> {
  const aKey = requireProfileKey(input.a);
  const bKey = requireProfileKey(input.b);
  const withholdLiving = getServerConfig().withholdLiving;
  const abort = new AbortController();
  const walkSignal = AbortSignal.any([signal, abort.signal]);
  const run = async (key: string) => {
    try {
      return await walkPedigree(key, 'ancestors', input.generations, withholdLiving, walkSignal);
    } catch (error) {
      abort.abort(error);
      throw error;
    }
  };
  const aWalk = run(aKey);
  const [resultA, resultB] = await Promise.allSettled([aWalk, aKey === bKey ? aWalk : run(bKey)]);
  if (resultA.status === 'rejected') throw resultA.reason;
  if (resultB.status === 'rejected') throw resultB.reason;
  const a = resultA.value;
  const b = resultB.value;
  if (!a || !b) return { source, found: false, guidance: missingRootGuidance };

  const scope = {
    source,
    a: a.root,
    b: b.root,
    generations: input.generations,
    searched_a: a.people.length,
    searched_b: b.people.length,
    open_ends_a: a.openEnds,
    open_ends_b: b.openEnds,
  };
  if (a.root.id === b.root.id) return { ...scope, same_profile: true, common: [], nearest: [] };

  const right = new Map(b.people.map((row) => [row.id, row.degrees]));
  right.set(b.root.id, 0);
  const common: z.infer<typeof ancestor>[] = [];
  const rootDistance = right.get(a.root.id);
  if (rootDistance !== undefined)
    common.push({ ...a.root, generations_from_a: 0, generations_from_b: rootDistance });
  for (const { degrees, father_id: _father, mother_id: _mother, ...summary } of a.people) {
    const distanceB = right.get(summary.id);
    if (distanceB !== undefined)
      common.push({ ...summary, generations_from_a: degrees, generations_from_b: distanceB });
  }
  common.sort((left, right) => distance(left) - distance(right) || left.id - right.id);
  const minimum = common[0];
  return {
    ...scope,
    common,
    nearest: minimum ? common.filter((row) => distance(row) === distance(minimum)) : [],
    guidance: common.length
      ? undefined
      : 'No shared visible ancestors at the requested depth. Use genealogy_get_relatives to inspect open branches.',
  };
}
