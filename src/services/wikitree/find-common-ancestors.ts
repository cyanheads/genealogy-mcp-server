/** src/services/wikitree/find-common-ancestors.ts — Intersect two complete ancestor walks and page the result. */

import { z } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '../../config/server-config.js';
import { blankAsUnset, offset, pageLimit } from '../genealogy/tool-fields.js';
import {
  type ParentStatus,
  parentStatusSchema,
  profileKeySchema,
  profileSummarySchema,
  source,
} from './profile.js';
import { requireProfileKey } from './read-people.js';
import { missingRootGuidance, openEndSchema, walkPedigree } from './walk-pedigree.js';
import { withWalkDeadline } from './wiki-request.js';

/** Shared ancestors per page when the caller sets no limit. */
export const commonPageDefault = 25;
/** Most shared ancestors one page returns; a larger limit is clamped with a notice. */
export const commonPageMaximum = 2_000;
const maximumLabel = commonPageMaximum.toLocaleString('en-US');
export const commonAncestorsDeadlineRecovery =
  'Retry with fewer generations, or read one branch with genealogy_get_relatives.';

/** Starting profiles, maximum ancestor depth for both walks, and the page of shared ancestors. */
export const findCommonAncestorsInput = z.object({
  a: profileKeySchema.describe(
    'First WikiTree numeric ID, page name, or profile link from genealogy_search_profiles.',
  ),
  b: profileKeySchema.describe(
    'Second WikiTree numeric ID, page name, or profile link from genealogy_search_profiles.',
  ),
  generations: blankAsUnset(z.int().min(1).max(25).default(10)).describe(
    'Maximum generations of ancestors per profile.',
  ),
  offset: offset.describe(
    'Position in the ordered shared ancestors, default 0. Pass next_offset from the previous page.',
  ),
  limit: pageLimit(commonPageDefault).describe(
    `Shared ancestors per page, default ${commonPageDefault}, capped at ${maximumLabel}. Every page repeats both walks, so page a deep comparison with a larger limit.`,
  ),
  include_open_ends: blankAsUnset(z.boolean().default(false)).describe(
    'Also list each unavailable parent slot, not only the counts. Default false.',
  ),
});

const descentStep = z
  .object({
    id: z.int().positive().describe('Stable numeric WikiTree person ID.'),
    wikitree_id: z.string().optional().describe('WikiTree page name, when shared.'),
    name: z.string().optional().describe('Display name assembled from shared name fields.'),
    link: z
      .enum(['father', 'mother'])
      .describe('Which parent of the previous person in the line this person is.'),
    link_status: parentStatusSchema
      .optional()
      .describe('WikiTree certainty status of this parent link, when supplied.'),
  })
  .describe('One parent step from the starting profile down to a nearest shared ancestor.');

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

const nearestAncestor = ancestor
  .extend({
    line_from_a: z
      .array(descentStep)
      .optional()
      .describe(
        'Shortest published parent line from profile a down to this ancestor, empty when the ancestor is a itself.',
      ),
    line_from_b: z
      .array(descentStep)
      .optional()
      .describe(
        'Shortest published parent line from profile b down to this ancestor, empty when the ancestor is b itself.',
      ),
  })
  .describe('Nearest shared ancestor with generation distances and lines of descent.');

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
  notices: z.array(z.string()).optional().describe('Page size, descent-line and offset notices.'),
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
    .array(nearestAncestor)
    .optional()
    .describe(
      'All ancestors tied for the shortest combined generation distance, complete on every page, with lines of descent when publishable.',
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
type DescentStep = z.infer<typeof descentStep>;
type NearestAncestor = z.infer<typeof nearestAncestor>;
type Walk = NonNullable<Awaited<ReturnType<typeof walkPedigree>>>;

interface WalkNode {
  father_id?: number | undefined;
  father_status?: ParentStatus | undefined;
  id: number;
  mother_id?: number | undefined;
  mother_status?: ParentStatus | undefined;
  name?: string | undefined;
  wikitree_id?: string | undefined;
}

interface WalkGraph {
  childrenOf: Map<number, number[]>;
  nodes: Map<number, WalkNode>;
  rootId: number;
}

const distance = (row: Ancestor) => row.generations_from_a + row.generations_from_b;

function buildWalkGraph(walk: Walk): WalkGraph {
  const nodes = new Map<number, WalkNode>([
    [
      walk.root.id,
      {
        id: walk.root.id,
        wikitree_id: walk.root.wikitree_id,
        name: walk.root.name,
        ...walk.rootLinks,
      },
    ],
  ]);
  for (const row of walk.people) {
    nodes.set(row.id, {
      id: row.id,
      wikitree_id: row.wikitree_id,
      name: row.name,
      father_id: row.father_id,
      father_status: row.father_status,
      mother_id: row.mother_id,
      mother_status: row.mother_status,
    });
  }
  const childrenOf = new Map<number, number[]>();
  for (const node of nodes.values()) {
    for (const parentId of [node.father_id, node.mother_id]) {
      if (parentId === undefined || !nodes.has(parentId)) continue;
      const list = childrenOf.get(parentId);
      if (list) list.push(node.id);
      else childrenOf.set(parentId, [node.id]);
    }
  }
  return { rootId: walk.root.id, nodes, childrenOf };
}

/**
 * Reconstruct the shortest published parent line of exact length `depth` from `graph.rootId` to
 * `targetId`, choosing father before mother at each step for deterministic tie-breaking.
 */
function lineOfDescent(
  graph: WalkGraph,
  targetId: number,
  depth: number,
): DescentStep[] | undefined {
  if (depth === 0) return targetId === graph.rootId ? [] : undefined;
  const { rootId, nodes, childrenOf } = graph;
  if (!nodes.has(targetId)) return undefined;
  const distToTarget = new Map<number, number>([[targetId, 0]]);
  const queue = [targetId];
  for (const id of queue) {
    const d = distToTarget.get(id);
    if (d === undefined || d >= depth) continue;
    for (const childId of childrenOf.get(id) ?? []) {
      if (distToTarget.has(childId)) continue;
      distToTarget.set(childId, d + 1);
      queue.push(childId);
    }
  }
  if (distToTarget.get(rootId) !== depth) return undefined;
  const steps: DescentStep[] = [];
  let currentId = rootId;
  for (let remaining = depth; remaining > 0; remaining--) {
    const current = nodes.get(currentId);
    if (!current) return undefined;
    const next =
      current.father_id !== undefined && distToTarget.get(current.father_id) === remaining - 1
        ? { id: current.father_id, link: 'father' as const, status: current.father_status }
        : current.mother_id !== undefined && distToTarget.get(current.mother_id) === remaining - 1
          ? { id: current.mother_id, link: 'mother' as const, status: current.mother_status }
          : undefined;
    const nextNode = next ? nodes.get(next.id) : undefined;
    if (!next || !nextNode) return undefined;
    steps.push({
      id: nextNode.id,
      ...(nextNode.wikitree_id !== undefined && { wikitree_id: nextNode.wikitree_id }),
      ...(nextNode.name !== undefined && { name: nextNode.name }),
      link: next.link,
      ...(next.status !== undefined && { link_status: next.status }),
    });
    currentId = next.id;
  }
  return steps;
}

/** Every ancestor visible from both roots, in one total order: combined distance, then unique ID. */
function intersect(a: Walk, b: Walk) {
  const right = new Map(b.people.map((row) => [row.id, row.degrees]));
  right.set(b.root.id, 0);
  const common: Ancestor[] = [];
  const rootDistance = right.get(a.root.id);
  if (rootDistance !== undefined)
    common.push({ ...a.root, generations_from_a: 0, generations_from_b: rootDistance });
  for (const {
    degrees,
    father_id: _father,
    father_status: _fatherStatus,
    mother_id: _mother,
    mother_status: _motherStatus,
    ...summary
  } of a.people) {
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
  const [a, b] = await withWalkDeadline(
    signal,
    commonAncestorsDeadlineRecovery,
    async (deadline) => {
      const abort = new AbortController();
      const walkSignal = AbortSignal.any([deadline, abort.signal]);
      const run = async (key: string) => {
        try {
          return await walkPedigree(
            key,
            'ancestors',
            input.generations,
            withholdLiving,
            walkSignal,
          );
        } catch (error) {
          abort.abort(error);
          throw error;
        }
      };
      const aWalk = run(aKey);
      const [resultA, resultB] = await Promise.allSettled([
        aWalk,
        aKey === bKey ? aWalk : run(bKey),
      ]);
      if (resultA.status === 'rejected') throw resultA.reason;
      if (resultB.status === 'rejected') throw resultB.reason;
      return [resultA.value, resultB.value] as const;
    },
  );
  if (!a || !b) return { source, found: false, guidance: missingRootGuidance };

  const sameProfile = a.root.id === b.root.id;
  const common = sameProfile ? [] : intersect(a, b);
  const minimum = common[0];
  const pageLimitValue = Math.min(input.limit, commonPageMaximum);
  const page = common.slice(input.offset, input.offset + pageLimitValue);
  const next = input.offset + page.length;
  const hasMore = next < common.length;
  const notices: string[] = [];
  if (input.limit > commonPageMaximum)
    notices.push(`The requested page size was capped at ${maximumLabel} shared ancestors.`);
  if (!sameProfile && input.offset > 0 && input.offset >= common.length)
    notices.push(
      `No shared ancestors at offset ${input.offset}; common_total is ${common.length}.`,
    );
  let missingLine = false;
  const nearestTies = minimum ? common.filter((row) => distance(row) === distance(minimum)) : [];
  const graphA = nearestTies.length ? buildWalkGraph(a) : undefined;
  const graphB = nearestTies.length ? buildWalkGraph(b) : undefined;
  const nearest: NearestAncestor[] =
    graphA && graphB
      ? nearestTies.map((row) => {
          const lineA = lineOfDescent(graphA, row.id, row.generations_from_a);
          const lineB = lineOfDescent(graphB, row.id, row.generations_from_b);
          if (lineA === undefined || lineB === undefined) missingLine = true;
          return {
            ...row,
            ...(lineA !== undefined && { line_from_a: lineA }),
            ...(lineB !== undefined && { line_from_b: lineB }),
          };
        })
      : [];
  if (missingLine)
    notices.push(
      'One or more lines of descent could not be shown because the connecting parent links are not publishable at that distance.',
    );
  return {
    source,
    a: a.root,
    b: b.root,
    same_profile: sameProfile || undefined,
    generations: input.generations,
    offset: input.offset,
    limit: pageLimitValue,
    notices: notices.length ? notices : undefined,
    common_total: common.length,
    has_more: hasMore,
    next_offset: hasMore ? next : undefined,
    common: page,
    nearest,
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
