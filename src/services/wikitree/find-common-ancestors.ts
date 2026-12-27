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
    lines_from_a: z
      .int()
      .min(2)
      .optional()
      .describe(
        'Distinct published descent lines from profile a within the generation limit, present only when greater than 1.',
      ),
    lines_from_b: z
      .int()
      .min(2)
      .optional()
      .describe(
        'Distinct published descent lines from profile b within the generation limit, present only when greater than 1.',
      ),
  })
  .describe('Shared ancestor with generation distance from both profiles.');

const relationshipKindSchema = z.enum(['direct_ancestor', 'sibling', 'avuncular', 'cousin']);
const relationshipSharingSchema = z.enum(['full', 'half', 'undetermined']);
const relationshipDirectionSchema = z.enum(['a_to_b', 'b_to_a']);
const linkQualificationSchema = z.enum(['non_biological', 'uncertain']);

const relationshipSchema = z
  .object({
    label: z
      .string()
      .describe('Gender-neutral kinship label derived from the nearest shared ancestor(s).'),
    kind: relationshipKindSchema.describe('Structural kinship category.'),
    generations_from_a: z
      .int()
      .nonnegative()
      .describe('Shortest published ancestor distance from profile a, or zero for a itself.'),
    generations_from_b: z
      .int()
      .nonnegative()
      .describe('Shortest published ancestor distance from profile b, or zero for b itself.'),
    ancestor_ids: z
      .array(z.int().positive())
      .nonempty()
      .describe('Sorted numeric WikiTree IDs of the nearest shared ancestor(s) in this grouping.'),
    direction: relationshipDirectionSchema
      .optional()
      .describe(
        'Present when generation distances differ: a_to_b when a is closer to the ancestor, b_to_a when b is.',
      ),
    degree: z
      .int()
      .positive()
      .optional()
      .describe('Cousin degree (1 for first cousins, 2 for second, etc.), present for cousins.'),
    removed: z
      .int()
      .nonnegative()
      .optional()
      .describe(
        'Generations removed between cousins (0 for same generation), present for cousins.',
      ),
    sharing: relationshipSharingSchema
      .optional()
      .describe(
        'Parent sharing for collateral ties: full (both parents shared), half (one shared, other slots known and distinct), or undetermined (an open end). Omitted for direct_ancestor.',
      ),
    link_qualifications: z
      .array(linkQualificationSchema)
      .nonempty()
      .optional()
      .describe('Distinct non_biological or uncertain parent-link statuses on connecting lines.'),
  })
  .describe('Kinship relationship derived from a nearest shared ancestor or couple.');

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
  relationships: z
    .array(relationshipSchema)
    .nonempty()
    .optional()
    .describe(
      'Gender-neutral kinship relationships derived from nearest shared ancestors, complete on every page and omitted when empty, same_profile, or not found.',
    ),
  pedigree_collapse: z
    .literal(true)
    .optional()
    .describe(
      'True when any shared visible ancestor across all pages has more than one published descent line from profile a or profile b.',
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
type LinkQualification = z.infer<typeof linkQualificationSchema>;
type NearestAncestor = z.infer<typeof nearestAncestor>;
type Relationship = z.infer<typeof relationshipSchema>;
type RelationshipKind = z.infer<typeof relationshipKindSchema>;
type RelationshipSharing = z.infer<typeof relationshipSharingSchema>;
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
    const parentIds =
      node.father_id !== undefined && node.father_id === node.mother_id
        ? [node.father_id]
        : [node.father_id, node.mother_id];
    for (const parentId of parentIds) {
      if (parentId === undefined || !nodes.has(parentId)) continue;
      const list = childrenOf.get(parentId);
      if (list) list.push(node.id);
      else childrenOf.set(parentId, [node.id]);
    }
  }
  return { rootId: walk.root.id, nodes, childrenOf };
}

/** Assign each node its Tarjan strongly connected component ID (iterative, stack-safe). */
function computeSccs(adj: Map<number, number[]>): Map<number, number> {
  const index = new Map<number, number>();
  const lowlink = new Map<number, number>();
  const onStack = new Set<number>();
  const tarjanStack: number[] = [];
  const sccOf = new Map<number, number>();
  let nextIndex = 0;
  let nextScc = 0;

  for (const start of adj.keys()) {
    if (index.has(start)) continue;
    const frames: { node: number; neighbors: number[]; edgeIdx: number }[] = [
      { node: start, neighbors: adj.get(start) ?? [], edgeIdx: 0 },
    ];
    index.set(start, nextIndex);
    lowlink.set(start, nextIndex);
    nextIndex++;
    tarjanStack.push(start);
    onStack.add(start);

    while (frames.length > 0) {
      const frame = frames[frames.length - 1];
      if (!frame) break;
      const { node, neighbors } = frame;
      if (frame.edgeIdx < neighbors.length) {
        const next = neighbors[frame.edgeIdx++];
        if (next === undefined) continue;
        if (!index.has(next)) {
          index.set(next, nextIndex);
          lowlink.set(next, nextIndex);
          nextIndex++;
          tarjanStack.push(next);
          onStack.add(next);
          frames.push({ node: next, neighbors: adj.get(next) ?? [], edgeIdx: 0 });
        } else if (onStack.has(next)) {
          lowlink.set(node, Math.min(lowlink.get(node) ?? nextIndex, index.get(next) ?? nextIndex));
        }
      } else {
        frames.pop();
        const nodeLow = lowlink.get(node) ?? 0;
        const callerFrame = frames[frames.length - 1];
        if (callerFrame) {
          lowlink.set(
            callerFrame.node,
            Math.min(lowlink.get(callerFrame.node) ?? nodeLow, nodeLow),
          );
        }
        if (nodeLow === index.get(node)) {
          const sccId = nextScc++;
          while (true) {
            const member = tarjanStack.pop();
            if (member === undefined) break;
            onStack.delete(member);
            sccOf.set(member, sccId);
            if (member === node) break;
          }
        }
      }
    }
  }
  return sccOf;
}

/**
 * Count distinct published descent lines of length `0..generations` from `graph.rootId` to each
 * node via bounded-depth layered DP, dropping cycle-participating edges and duplicate parent slots.
 */
function countDescentLines(graph: WalkGraph, generations: number): Map<number, number> {
  const rawAdj = new Map<number, number[]>();
  for (const node of graph.nodes.values()) {
    const parents: number[] = [];
    if (
      node.father_id !== undefined &&
      node.father_id !== node.id &&
      graph.nodes.has(node.father_id)
    )
      parents.push(node.father_id);
    if (
      node.mother_id !== undefined &&
      node.mother_id !== node.id &&
      node.mother_id !== node.father_id &&
      graph.nodes.has(node.mother_id)
    )
      parents.push(node.mother_id);
    rawAdj.set(node.id, parents);
  }
  const sccOf = computeSccs(rawAdj);
  const dagAdj = new Map<number, number[]>();
  for (const [id, parents] of rawAdj) {
    const myScc = sccOf.get(id);
    const acyclic = parents.filter((parentId) => sccOf.get(parentId) !== myScc);
    if (acyclic.length) dagAdj.set(id, acyclic);
  }

  const total = new Map<number, number>([[graph.rootId, 1]]);
  let layer = new Map<number, number>([[graph.rootId, 1]]);
  for (let step = 0; step < generations && layer.size > 0; step++) {
    const nextLayer = new Map<number, number>();
    for (const [id, ways] of layer) {
      for (const parentId of dagAdj.get(id) ?? []) {
        nextLayer.set(
          parentId,
          Math.min(Number.MAX_SAFE_INTEGER, (nextLayer.get(parentId) ?? 0) + ways),
        );
      }
    }
    for (const [id, ways] of nextLayer) {
      total.set(id, Math.min(Number.MAX_SAFE_INTEGER, (total.get(id) ?? 0) + ways));
    }
    layer = nextLayer;
  }
  return total;
}

function shortestDistancesFromRoot(graph: WalkGraph, generations: number): Map<number, number> {
  const dist = new Map<number, number>([[graph.rootId, 0]]);
  const queue = [graph.rootId];
  for (const id of queue) {
    const d = dist.get(id);
    if (d === undefined || d >= generations) continue;
    const node = graph.nodes.get(id);
    if (!node) continue;
    for (const parentId of [node.father_id, node.mother_id]) {
      if (parentId === undefined || !graph.nodes.has(parentId) || dist.has(parentId)) continue;
      dist.set(parentId, d + 1);
      queue.push(parentId);
    }
  }
  return dist;
}

function addQualification(target: Set<LinkQualification>, status: ParentStatus | undefined): void {
  if (status === 'non_biological' || status === 'uncertain') target.add(status);
}

/** Collect `non_biological` / `uncertain` statuses along every shortest path from root to target. */
function shortestPathQualifications(
  graph: WalkGraph,
  distFromRoot: Map<number, number>,
  targetId: number,
  depth: number,
): Set<LinkQualification> {
  const quals = new Set<LinkQualification>();
  if (depth === 0 || distFromRoot.get(targetId) !== depth) return quals;
  const visited = new Set<number>([targetId]);
  const queue = [targetId];
  for (const nodeId of queue) {
    const d = distFromRoot.get(nodeId);
    if (d === undefined || d === 0) continue;
    for (const childId of graph.childrenOf.get(nodeId) ?? []) {
      if (distFromRoot.get(childId) !== d - 1) continue;
      const child = graph.nodes.get(childId);
      if (!child) continue;
      if (child.father_id === nodeId) addQualification(quals, child.father_status);
      if (child.mother_id === nodeId) addQualification(quals, child.mother_status);
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return quals;
}

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

const cousinDegrees = [
  '',
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
] as const;

function relationshipLabel(
  kind: RelationshipKind,
  m: number,
  n: number,
  sharing: RelationshipSharing | undefined,
): string {
  if (kind === 'direct_ancestor') {
    const dist = Math.max(m, n);
    if (dist === 1) return 'parent';
    if (dist === 2) return 'grandparent';
    if (dist === 3) return 'great-grandparent';
    return `${ordinal(dist - 2)} great-grandparent`;
  }
  if (kind === 'sibling') {
    if (sharing === 'full') return 'full siblings';
    if (sharing === 'half') return 'half siblings';
    return 'siblings';
  }
  if (kind === 'avuncular') {
    const dist = Math.max(m, n);
    const base =
      dist === 2
        ? 'aunt or uncle'
        : dist === 3
          ? 'great-aunt or great-uncle'
          : `${ordinal(dist - 2)} great-aunt or great-uncle`;
    return sharing === 'half' ? `half ${base}` : base;
  }
  const degree = Math.min(m, n) - 1;
  const removed = Math.abs(m - n);
  const degreeText = cousinDegrees[degree] || ordinal(degree);
  const removedText =
    removed === 0
      ? ''
      : removed === 1
        ? ' once removed'
        : removed === 2
          ? ' twice removed'
          : ` ${removed} times removed`;
  const base = `${degreeText} cousins${removedText}`;
  return sharing === 'half' ? `half ${base}` : base;
}

function collateralKind(m: number, n: number): Exclude<RelationshipKind, 'direct_ancestor'> {
  if (m === 1 && n === 1) return 'sibling';
  if (m === 1 || n === 1) return 'avuncular';
  return 'cousin';
}

function otherParentSlot(child: WalkNode, sharedId: number): number | undefined {
  if (child.father_id === sharedId && child.mother_id === sharedId) return undefined;
  return child.father_id === sharedId ? child.mother_id : child.father_id;
}

function orderedQualifications(
  quals: Set<LinkQualification>,
): [LinkQualification, ...LinkQualification[]] | undefined {
  const ordered: LinkQualification[] = [];
  if (quals.has('non_biological')) ordered.push('non_biological');
  if (quals.has('uncertain')) ordered.push('uncertain');
  const first = ordered[0];
  return first !== undefined ? [first, ...ordered.slice(1)] : undefined;
}

/**
 * Derive gender-neutral kinship relationships from `nearest` by grouping shared parents per tied
 * child pair `(childA, childB)` at `(m - 1, n - 1)`.
 */
function deriveRelationships(
  nearest: NearestAncestor[],
  graphA: WalkGraph,
  graphB: WalkGraph,
  generations: number,
): [Relationship, ...Relationship[]] | undefined {
  if (!nearest.length) return undefined;
  const distA = shortestDistancesFromRoot(graphA, generations);
  const distB = shortestDistancesFromRoot(graphB, generations);

  interface DraftRelationship {
    ancestorIds: [number, ...number[]];
    kind: RelationshipKind;
    m: number;
    n: number;
    quals: Set<LinkQualification>;
    sharing?: RelationshipSharing | undefined;
  }

  const drafts = new Map<string, DraftRelationship>();
  const recordDraft = (draft: DraftRelationship) => {
    const key = `${draft.kind}:${draft.m}:${draft.n}:${draft.sharing ?? ''}:${draft.ancestorIds.join(',')}`;
    const existing = drafts.get(key);
    if (existing) {
      for (const q of draft.quals) existing.quals.add(q);
    } else {
      drafts.set(key, draft);
    }
  };

  interface ChildPairBucket {
    ancestorIds: Set<number>;
    cA: WalkNode;
    cB: WalkNode;
    m: number;
    n: number;
  }
  const childPairBuckets = new Map<string, ChildPairBucket>();

  for (const row of nearest) {
    const m = row.generations_from_a;
    const n = row.generations_from_b;
    if (m === 0 || n === 0) {
      const quals = new Set<LinkQualification>();
      if (m > 0) {
        if (distA.get(row.id) === m) {
          for (const q of shortestPathQualifications(graphA, distA, row.id, m)) quals.add(q);
        } else {
          for (const step of row.line_from_a ?? []) addQualification(quals, step.link_status);
        }
      }
      if (n > 0) {
        if (distB.get(row.id) === n) {
          for (const q of shortestPathQualifications(graphB, distB, row.id, n)) quals.add(q);
        } else {
          for (const step of row.line_from_b ?? []) addQualification(quals, step.link_status);
        }
      }
      recordDraft({ kind: 'direct_ancestor', m, n, ancestorIds: [row.id], quals });
      continue;
    }

    const childrenA =
      distA.get(row.id) === m
        ? (graphA.childrenOf.get(row.id) ?? []).filter((id) => distA.get(id) === m - 1)
        : [];
    const childrenB =
      distB.get(row.id) === n
        ? (graphB.childrenOf.get(row.id) ?? []).filter((id) => distB.get(id) === n - 1)
        : [];
    if (!childrenA.length || !childrenB.length) {
      const quals = new Set<LinkQualification>();
      for (const step of row.line_from_a ?? []) addQualification(quals, step.link_status);
      for (const step of row.line_from_b ?? []) addQualification(quals, step.link_status);
      recordDraft({
        kind: collateralKind(m, n),
        m,
        n,
        ancestorIds: [row.id],
        sharing: 'undetermined',
        quals,
      });
      continue;
    }

    for (const cAId of childrenA) {
      const cA = graphA.nodes.get(cAId);
      if (!cA) continue;
      for (const cBId of childrenB) {
        const cB = graphB.nodes.get(cBId);
        if (!cB) continue;
        const pairKey = `${m}:${n}:${cAId}:${cBId}`;
        const existing = childPairBuckets.get(pairKey);
        if (existing) existing.ancestorIds.add(row.id);
        else
          childPairBuckets.set(pairKey, {
            m,
            n,
            cA,
            cB,
            ancestorIds: new Set([row.id]),
          });
      }
    }
  }

  for (const { m, n, cA, cB, ancestorIds } of childPairBuckets.values()) {
    const sorted = [...ancestorIds].sort((left, right) => left - right);
    const firstId = sorted[0];
    if (firstId === undefined) continue;
    const ids: [number, ...number[]] = [firstId, ...sorted.slice(1)];
    let sharing: RelationshipSharing;
    if (ids.length >= 2) {
      sharing = 'full';
    } else {
      const otherA = otherParentSlot(cA, firstId);
      const otherB = otherParentSlot(cB, firstId);
      sharing =
        otherA !== undefined && otherB !== undefined && otherA !== otherB ? 'half' : 'undetermined';
    }
    const quals = new Set<LinkQualification>();
    for (const q of shortestPathQualifications(graphA, distA, cA.id, m - 1)) quals.add(q);
    for (const q of shortestPathQualifications(graphB, distB, cB.id, n - 1)) quals.add(q);
    for (const ancId of ids) {
      if (cA.father_id === ancId) addQualification(quals, cA.father_status);
      if (cA.mother_id === ancId) addQualification(quals, cA.mother_status);
      if (cB.father_id === ancId) addQualification(quals, cB.father_status);
      if (cB.mother_id === ancId) addQualification(quals, cB.mother_status);
    }
    recordDraft({
      kind: collateralKind(m, n),
      m,
      n,
      ancestorIds: ids,
      sharing,
      quals,
    });
  }

  const relationships = [...drafts.values()]
    .map((draft): Relationship => {
      const linkQualifications = orderedQualifications(draft.quals);
      const direction =
        draft.m < draft.n
          ? ('a_to_b' as const)
          : draft.n < draft.m
            ? ('b_to_a' as const)
            : undefined;
      return {
        label: relationshipLabel(draft.kind, draft.m, draft.n, draft.sharing),
        kind: draft.kind,
        generations_from_a: draft.m,
        generations_from_b: draft.n,
        ancestor_ids: draft.ancestorIds,
        ...(direction !== undefined && { direction }),
        ...(draft.kind === 'cousin' && {
          degree: Math.min(draft.m, draft.n) - 1,
          removed: Math.abs(draft.m - draft.n),
        }),
        ...(draft.sharing !== undefined && { sharing: draft.sharing }),
        ...(linkQualifications !== undefined && { link_qualifications: linkQualifications }),
      };
    })
    .sort(
      (left, right) =>
        (left.ancestor_ids[0] ?? 0) - (right.ancestor_ids[0] ?? 0) ||
        left.generations_from_a - right.generations_from_a ||
        left.generations_from_b - right.generations_from_b ||
        left.ancestor_ids.length - right.ancestor_ids.length,
    );

  const first = relationships[0];
  return first !== undefined ? [first, ...relationships.slice(1)] : undefined;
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
  const rawCommon = sameProfile ? [] : intersect(a, b);
  const graphA = rawCommon.length ? buildWalkGraph(a) : undefined;
  const graphB = rawCommon.length ? buildWalkGraph(b) : undefined;
  const linesA = graphA ? countDescentLines(graphA, input.generations) : undefined;
  const linesB = graphB ? countDescentLines(graphB, input.generations) : undefined;
  let pedigreeCollapse = false;
  const common: Ancestor[] = rawCommon.map((row) => {
    const countA = linesA?.get(row.id) ?? 0;
    const countB = linesB?.get(row.id) ?? 0;
    if (countA > 1 || countB > 1) pedigreeCollapse = true;
    return {
      ...row,
      ...(countA > 1 && { lines_from_a: countA }),
      ...(countB > 1 && { lines_from_b: countB }),
    };
  });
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
  const relationships =
    graphA && graphB ? deriveRelationships(nearest, graphA, graphB, input.generations) : undefined;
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
    relationships,
    pedigree_collapse: pedigreeCollapse || undefined,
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
