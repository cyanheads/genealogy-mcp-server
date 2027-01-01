/** src/services/wikitree/get-relatives.ts — Page family or pedigree results by visible row. */

import { z } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '../../config/server-config.js';
import { blankAsUnset } from '../genealogy/tool-fields.js';
import { profileKeySchema, profileSummarySchema, source } from './profile.js';
import { marriageSchema, readFamily } from './read-family.js';
import { requireProfileKey } from './read-people.js';
import {
  missingRootGuidance,
  openEndSchema,
  personWithLinksSchema,
  walkPedigree,
} from './walk-pedigree.js';
import { withWalkDeadline, withWikiTreeDeadline } from './wiki-request.js';

const direction = z.enum(['ancestors', 'descendants', 'family']);
const pageCap = 1_000;
export const relativesDeadlineRecovery =
  'Retry with fewer generations to finish within the deadline.';

/** The family direction accepts only one generation and needs no generation input. */
export const getRelativesInput = z
  .object({
    id: profileKeySchema.describe(
      'WikiTree numeric ID, page name, or profile link from genealogy_search_profiles.',
    ),
    direction: direction.describe('Follow parents, children, or immediate family roles.'),
    generations: blankAsUnset(z.int().min(1).max(25).optional()).describe(
      'Pedigree depth, default 3 and maximum 25 for ancestors or 10 for descendants. For family, omit generations or pass 1.',
    ),
    offset: blankAsUnset(z.int().nonnegative().default(0)).describe(
      'Visible row offset. Use next_offset from the previous result.',
    ),
    limit: blankAsUnset(z.int().min(1).default(25)).describe(
      'Maximum visible relatives per page, capped at 1,000.',
    ),
  })
  .superRefine((input, ctx) => {
    if (input.generations === undefined) return;
    if (input.direction === 'family' && input.generations !== 1)
      ctx.addIssue({
        code: 'custom',
        path: ['generations'],
        message:
          'Family covers one generation. Omit generations or pass 1. Use ancestors or descendants to go further.',
      });
    if (input.direction === 'descendants' && input.generations > 10)
      ctx.addIssue({
        code: 'custom',
        path: ['generations'],
        message: 'Request up to 10 generations of descendants.',
      });
  });

const relative = personWithLinksSchema
  .extend({
    degrees: z
      .int()
      .positive()
      .optional()
      .describe('Generations from the root in the selected walk direction.'),
    roles: z
      .array(z.enum(['parent', 'child', 'sibling', 'spouse']))
      .optional()
      .describe('Immediate family roles relative to the root.'),
  })
  .describe('WikiTree relative with generation distance or family roles.');

/** Relative rows and open ends, or generic recovery when a root cannot be shown. */
export const getRelativesOutput = z.object({
  source: z.literal(source).describe('The WikiTree shared tree.'),
  found: z.literal(false).optional().describe('False when the starting profile cannot be shown.'),
  guidance: z.string().optional().describe('How to find a visible starting profile.'),
  notices: z.array(z.string()).optional().describe('Privacy and pagination guidance.'),
  root: profileSummarySchema.optional().describe('Visible profile that anchors the walk.'),
  direction: direction.optional().describe('Direction traversed.'),
  generations: z.int().positive().optional().describe('Depth requested for the pedigree walk.'),
  offset: z.int().nonnegative().optional().describe('Visible row offset on this page.'),
  limit: z.int().positive().optional().describe('Maximum visible relatives requested.'),
  total_returned: z
    .int()
    .nonnegative()
    .optional()
    .describe('Number of visible relatives on this page.'),
  has_more: z.boolean().optional().describe('Whether another visible page is available.'),
  next_offset: z.int().nonnegative().optional().describe('Offset for the next page.'),
  people: z
    .array(relative)
    .optional()
    .describe(
      'Visible relatives on this page. Pedigree rows are ordered by the upstream page where their visible path is first established.',
    ),
  marriages: z
    .array(marriageSchema)
    .optional()
    .describe('Marriage information for visible spouses on this page.'),
  open_ends: z
    .array(openEndSchema)
    .optional()
    .describe('Unavailable parent slots for the root and relevant people on this page.'),
});

/** Read immediate family or one page of a privacy-verified pedigree. */
export async function getRelatives(
  input: z.infer<typeof getRelativesInput>,
  signal: AbortSignal,
): Promise<z.infer<typeof getRelativesOutput>> {
  const key = requireProfileKey(input.id);
  const withholdLiving = getServerConfig().withholdLiving;
  const generations = input.generations ?? 3;
  const limit = Math.min(input.limit, pageCap);
  const family =
    input.direction === 'family'
      ? await withWikiTreeDeadline(signal, (deadline) => readFamily(key, withholdLiving, deadline))
      : undefined;
  const pedigree =
    input.direction === 'family'
      ? undefined
      : await withWalkDeadline(signal, relativesDeadlineRecovery, (deadline) =>
          walkPedigree(
            key,
            input.direction as 'ancestors' | 'descendants',
            generations,
            withholdLiving,
            deadline,
            {
              offset: input.offset,
              limit,
            },
          ),
        );
  const walk = family ?? pedigree;
  if (!walk) return { source, found: false, guidance: missingRootGuidance };

  const people = pedigree?.people ?? walk.people.slice(input.offset, input.offset + limit);
  const visibleIds = new Set(people.map((row) => row.id));
  const next = input.offset + people.length;
  const hasMore = pedigree?.hasMore ?? next < walk.people.length;
  const notices: string[] = [];
  if (input.limit > pageCap) notices.push('The requested page size was capped at 1,000 relatives.');
  if (withholdLiving && input.direction !== 'ancestors')
    notices.push('Relatives who may be living are excluded.');
  if (!people.length && input.offset > 0)
    notices.push('This page is past the last visible relative. Start again at offset 0.');
  return {
    source,
    root: walk.root,
    direction: input.direction,
    generations: family ? undefined : generations,
    offset: input.offset,
    limit,
    notices: notices.length ? notices : undefined,
    total_returned: people.length,
    has_more: hasMore,
    next_offset: hasMore ? next : undefined,
    people,
    marriages: family?.marriages.filter((marriage) => visibleIds.has(marriage.spouse_id)),
    open_ends: walk.openEnds.filter(
      (end) => end.child_id === walk.root.id || visibleIds.has(end.child_id),
    ),
  };
}
