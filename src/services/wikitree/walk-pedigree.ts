/** src/services/wikitree/walk-pedigree.ts — Complete, privacy-aware WikiTree pedigree walks. */

import { z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { ParentStatus, RawProfile } from './profile.js';
import {
  isVisible,
  parentStatus,
  parentStatusSchema,
  profileSummarySchema,
  publicTreePrivacy,
  summarize,
} from './profile.js';
import { readPeople, resolveVisibleLinks, visiblePeople } from './read-people.js';

const pageSize = 1_000;
const parentSlots = [
  ['father', 'Father'],
  ['mother', 'Mother'],
] as const;

export const personWithLinksSchema = profileSummarySchema.extend({
  father_id: z
    .int()
    .positive()
    .optional()
    .describe('Numeric ID when the father link can be shown.'),
  father_status: parentStatusSchema
    .optional()
    .describe('WikiTree certainty status of the father link, when supplied.'),
  mother_id: z
    .int()
    .positive()
    .optional()
    .describe('Numeric ID when the mother link can be shown.'),
  mother_status: parentStatusSchema
    .optional()
    .describe('WikiTree certainty status of the mother link, when supplied.'),
});

export interface ParentLinks {
  father_id?: number | undefined;
  father_status?: ParentStatus | undefined;
  mother_id?: number | undefined;
  mother_status?: ParentStatus | undefined;
}

export const openEndSchema = z
  .object({
    child_id: z.int().positive().describe('Numeric ID of the visible child.'),
    parent: z.enum(['father', 'mother']).describe('Parent slot with no shown link.'),
    reason: z
      .enum(['parent_omitted', 'parent_unavailable'])
      .describe('Parent field omitted by WikiTree, or supplied without a publishable parent link.'),
  })
  .describe('An unavailable parent slot.');

export const missingRootGuidance =
  'Use genealogy_search_profiles to find a visible profile and its current WikiTree ID.';

type VisibleProfile = RawProfile & { Id: number };
type ParentLink = (id: number) => number | undefined;

/** Distinguish omitted fields from populated fields without a publishable link. */
export function describeParents(person: VisibleProfile, parentLink: ParentLink) {
  const openEnds: z.infer<typeof openEndSchema>[] = [];
  for (const [parent, field] of parentSlots) {
    const id = person[field];
    if (!id || !parentLink(id)) {
      const reason = id === undefined ? 'parent_omitted' : 'parent_unavailable';
      openEnds.push({ child_id: person.Id, parent, reason });
    }
  }
  const fatherId = person.Father ? parentLink(person.Father) : undefined;
  const motherId = person.Mother ? parentLink(person.Mother) : undefined;
  return {
    person: {
      ...summarize(person),
      father_id: fatherId,
      father_status: fatherId ? parentStatus(person.DataStatus?.Father) : undefined,
      mother_id: motherId,
      mother_status: motherId ? parentStatus(person.DataStatus?.Mother) : undefined,
    },
    openEnds,
  };
}

function incompleteWalk() {
  return serviceUnavailable('WikiTree did not complete the pedigree walk.', {
    reason: 'walk_incomplete',
    retryable: true,
  });
}

function visibleDistances(
  rootId: number,
  people: Map<number, VisibleProfile>,
  direction: 'ancestors' | 'descendants',
  generations: number,
) {
  const root = people.get(rootId);
  if (!root || (root.Privacy ?? 0) < publicTreePrivacy) {
    return new Map([[rootId, 0]]);
  }
  const edges = new Map<number, number[]>();
  for (const row of people.values()) {
    if ((row.Privacy ?? 0) < publicTreePrivacy) continue;
    for (const parentId of [row.Father, row.Mother]) {
      const parent = parentId ? people.get(parentId) : undefined;
      if (!parent || (parent.Privacy ?? 0) < publicTreePrivacy) continue;
      const [from, to] = direction === 'ancestors' ? [row.Id, parent.Id] : [parent.Id, row.Id];
      const adjacent = edges.get(from);
      if (adjacent) adjacent.push(to);
      else edges.set(from, [to]);
    }
  }
  const distances = new Map([[rootId, 0]]);
  const queue = [rootId];
  for (const id of queue) {
    const distance = distances.get(id);
    if (distance === undefined || distance >= generations) continue;
    for (const neighbor of edges.get(id) ?? []) {
      if (distances.has(neighbor)) continue;
      distances.set(neighbor, distance + 1);
      queue.push(neighbor);
    }
  }
  return distances;
}

type VisiblePage = { offset: number; limit: number };

/** Read enough verified relatives for a page, or exhaust the walk when no page is given. */
export async function walkPedigree(
  key: string,
  direction: 'ancestors' | 'descendants',
  generations: number,
  withholdLiving: boolean,
  signal: AbortSignal,
  pageRequest?: VisiblePage,
) {
  // Keep the upstream stride independent of the requested output size so offsets share one ordering.
  const stride = pageRequest ? 100 : pageSize;
  const raw: RawProfile[] = [];
  const published = new Map<number, { row: VisibleProfile; degrees: number }>();
  let root: VisibleProfile | undefined;
  let resolvedId: number | undefined;
  let redirect: string | undefined;
  let start = 0;
  let more: boolean;
  const seen = new Map<number, RawProfile>();
  do {
    const page = await readPeople(
      [key],
      {
        [direction]: String(generations),
        fields:
          'Id,Name,Privacy,IsLiving,FirstName,RealName,MiddleName,LastNameAtBirth,LastNameCurrent,Prefix,Suffix,BirthDate,DeathDate,BirthDateDecade,DeathDateDecade,BirthLocation,DeathLocation,DataStatus,Father,Mother,Meta',
        limit: String(stride),
        start: String(start),
      },
      signal,
    );
    if (start === 0) {
      resolvedId = page.resolutions.get(key);
      redirect = page.redirects.get(key);
      if (!resolvedId) return;
    } else if (page.resolutions.get(key) !== resolvedId || page.redirects.get(key) !== redirect) {
      throw incompleteWalk();
    }
    let newIds = 0;
    for (const row of page.people) {
      if (!root && row.Id === resolvedId) {
        if (!isVisible(row, withholdLiving)) return;
        root = row;
      }
      const prior = row.Id ? seen.get(row.Id) : undefined;
      if (row.Id && !prior) {
        newIds++;
        seen.set(row.Id, row);
      } else if (withholdLiving && prior) {
        const visible = isVisible(row, true);
        if (
          visible !== isVisible(prior, true) ||
          (visible &&
            ((row.Privacy ?? 0) >= publicTreePrivacy !==
              (prior.Privacy ?? 0) >= publicTreePrivacy ||
              row.Father !== prior.Father ||
              row.Mother !== prior.Mother))
        ) {
          throw incompleteWalk();
        }
      }
      raw.push(row);
    }
    more = page.hasMore;
    if (more && !newIds) throw incompleteWalk();
    start += stride;
    // WikiTree orders pages independently of distance. No path is public until the root is verified.
    if (!root) continue;
    if (pageRequest || !more) {
      signal.throwIfAborted();
      const visible = visiblePeople(raw, withholdLiving);
      const distance = withholdLiving
        ? visibleDistances(root.Id, visible, direction, generations)
        : undefined;
      for (const row of raw) {
        if (!isVisible(row, withholdLiving) || row.Id === root.Id) continue;
        const upstreamDepth = row.Meta?.Degrees;
        if (upstreamDepth === undefined || upstreamDepth < 1 || upstreamDepth > generations) {
          throw incompleteWalk();
        }
        const degrees = distance ? distance.get(row.Id) : upstreamDepth;
        if (degrees === undefined) continue;
        const previous = published.get(row.Id);
        // Updating a known row preserves its position when later input proves another path.
        if (!previous || degrees < previous.degrees) published.set(row.Id, { row, degrees });
      }
      if (pageRequest && published.size > pageRequest.offset + pageRequest.limit) break;
    }
  } while (more);
  if (!root) throw incompleteWalk();

  const ordered = [...published.values()];
  const selected = pageRequest
    ? ordered.slice(pageRequest.offset, pageRequest.offset + pageRequest.limit)
    : ordered;
  const hasMore = pageRequest ? pageRequest.offset + selected.length < ordered.length : false;

  const rootHasPublicTree = !withholdLiving || (root.Privacy ?? 0) >= publicTreePrivacy;
  const offWalkParentIds = new Set<number>();
  if (withholdLiving && direction === 'descendants') {
    for (const row of [...(rootHasPublicTree ? [root] : []), ...selected.map(({ row }) => row)]) {
      for (const parent of [row.Father, row.Mother]) {
        if (parent && parent > 0 && !seen.has(parent)) offWalkParentIds.add(parent);
      }
    }
  }
  const offWalkParents = await resolveVisibleLinks(offWalkParentIds, signal);
  const parentLink: ParentLink = (id) => {
    if (id <= 0) return;
    if (!withholdLiving) return id;
    const row = id === root?.Id ? root : published.get(id)?.row;
    return row && (row.Privacy ?? 0) >= publicTreePrivacy ? row.Id : offWalkParents.get(id);
  };
  const rootDetails = describeParents(root, rootHasPublicTree ? parentLink : () => undefined);
  const openEnds = rootDetails.openEnds;
  const people = selected.map(({ row, degrees }) => {
    const details = describeParents(row, parentLink);
    if (direction === 'descendants' || degrees < generations) openEnds.push(...details.openEnds);
    return { ...details.person, degrees };
  });
  signal.throwIfAborted();
  return {
    root: summarize(root),
    rootLinks: {
      father_id: rootDetails.person.father_id,
      father_status: rootDetails.person.father_status,
      mother_id: rootDetails.person.mother_id,
      mother_status: rootDetails.person.mother_status,
    } satisfies ParentLinks,
    people,
    openEnds,
    hasMore,
  };
}
