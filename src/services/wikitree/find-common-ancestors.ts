/** src/services/wikitree/find-common-ancestors.ts — Intersect two complete ancestor walks and page the result. */

import { z } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '../../config/server-config.js';
import { limit, offset } from '../genealogy/tool-fields.js';
import { profileKeySchema, profileSummarySchema, source } from './profile.js';
import { requireProfileKey } from './read-people.js';
import { missingRootGuidance, openEndSchema, walkPedigree } from './walk-pedigree.js';

/** Shared ancestors per page when the caller sets no limit. */
export const commonPageDefault = 25;
/** Most shared ancestors one page returns; a larger limit is clamped with a notice. */
export const commonPageMaximum = 2_000;
const maximumLabel = commonPageMaximum.toLocaleString('en-US');

/** Starting profiles, maximum ancestor depth for both walks, and the page of shared ancestors. */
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
  offset: offset.describe(
    'Position in the ordered shared ancestors, default 0. Pass next_offset from the previous page.',
  ),
  limit: limit
    .unwrap()
    .default(commonPageDefault)
    .describe(
      `Shared ancestors per page, default ${commonPageDefault}, capped at ${maximumLabel}. Every page repeats both walks, so page a deep comparison with a larger limit.`,
    ),
  include_open_ends: z
    .boolean()
    .default(false)
    .describe('Also list each unavailable parent slot, not only the counts. Default false.'),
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

/** A page of shared ancestors, the complete nearest ties, and the scope of the two walks. */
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
  offset: z.int().nonnegative().optional().describe('Position of the first row on this page.'),
  limit: z.int().positive().optional().describe('Maximum shared ancestors on this page.'),
  notices: z.array(z.string()).optional().describe('Page size and offset adjustments.'),
  common_total: z
    .int()
    .nonnegative()
    .optional()
    .describe('Shared visible ancestors at the requested depth across all pages.'),
  has_more: z.boolean().optional().describe('Whether shared ancestors follow this page.'),
  next_offset: z
    .int()
    .nonnegative()
    .optional()
    .describe('Offset of the next page, absent on the last page.'),
  common: z
    .array(ancestor)
    .optional()
    .describe(
      'Shared visible ancestors on this page, ordered by combined generation distance, then numeric ID.',
    ),
  nearest: z
    .array(ancestor)
    .optional()
    .describe(
      'All ancestors tied for the shortest combined generation distance, complete on every page.',
    ),
  searched_a: z.int().nonnegative().optional().describe('Visible ancestors searched from a.'),
  searched_b: z.int().nonnegative().optional().describe('Visible ancestors searched from b.'),
  open_end_count_a: z
    .int()
    .nonnegative()
    .optional()
    .describe('Unavailable parent slots encountered from a.'),
  open_end_count_b: z
    .int()
    .nonnegative()
    .optional()
    .describe('Unavailable parent slots encountered from b.'),
  open_ends_a: z
    .array(openEndSchema)
    .optional()
    .describe('Unavailable parent slots encountered from a, listed with include_open_ends.'),
  open_ends_b: z
    .array(openEndSchema)
    .optional()
    .describe('Unavailable parent slots encountered from b, listed with include_open_ends.'),
});

type Ancestor = z.infer<typeof ancestor>;
type Walk = NonNullable<Awaited<ReturnType<typeof walkPedigree>>>;

const distance = (row: Ancestor) => row.generations_from_a + row.generations_from_b;

/** Every ancestor visible from both roots, in one total order: combined distance, then unique ID. */
function intersect(a: Walk, b: Walk) {
  const right = new Map(b.people.map((row) => [row.id, row.degrees]));
  right.set(b.root.id, 0);
  const common: Ancestor[] = [];
  const rootDistance = right.get(a.root.id);
  if (rootDistance !== undefined)
    common.push({ ...a.root, generations_from_a: 0, generations_from_b: rootDistance });
  for (const { degrees, father_id: _father, mother_id: _mother, ...summary } of a.people) {
    const distanceB = right.get(summary.id);
    if (distanceB !== undefined)
      common.push({ ...summary, generations_from_a: degrees, generations_from_b: distanceB });
  }
  return common.sort((left, right) => distance(left) - distance(right) || left.id - right.id);
}

/**
 * Complete both walks with a common cancellation boundary before reporting shared ancestors. Every page
 * repeats both walks, since the order and nearest ties need the whole intersection.
 */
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

  const sameProfile = a.root.id === b.root.id;
  const common = sameProfile ? [] : intersect(a, b);
  const minimum = common[0];
  const pageLimit = Math.min(input.limit, commonPageMaximum);
  const page = common.slice(input.offset, input.offset + pageLimit);
  const next = input.offset + page.length;
  const hasMore = next < common.length;
  const notices: string[] = [];
  if (input.limit > commonPageMaximum)
    notices.push(`The requested page size was capped at ${maximumLabel} shared ancestors.`);
  if (!sameProfile && input.offset > 0 && input.offset >= common.length)
    notices.push(
      `No shared ancestors at offset ${input.offset}; common_total is ${common.length}.`,
    );
  return {
    source,
    a: a.root,
    b: b.root,
    same_profile: sameProfile || undefined,
    generations: input.generations,
    offset: input.offset,
    limit: pageLimit,
    notices: notices.length ? notices : undefined,
    common_total: common.length,
    has_more: hasMore,
    next_offset: hasMore ? next : undefined,
    common: page,
    nearest: minimum ? common.filter((row) => distance(row) === distance(minimum)) : [],
    searched_a: a.people.length,
    searched_b: b.people.length,
    open_end_count_a: a.openEnds.length,
    open_end_count_b: b.openEnds.length,
    open_ends_a: input.include_open_ends ? a.openEnds : undefined,
    open_ends_b: input.include_open_ends ? b.openEnds : undefined,
    guidance:
      sameProfile || common.length
        ? undefined
        : 'No shared visible ancestors at the requested depth. Use genealogy_get_relatives to inspect open branches.',
  };
}
