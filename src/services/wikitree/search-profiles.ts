/** src/services/wikitree/search-profiles.ts — Paged, privacy-filtered WikiTree search. */

import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../config/server-config.js';
import {
  isVisible,
  parseWikiTree,
  profileFields,
  profileSummarySchema,
  rawProfileSchema,
  source,
  summarize,
  wikiTreeFailure,
} from './profile.js';
import { wikiRequest } from './wiki-request.js';

const parameters = {
  first_name: 'FirstName',
  last_name: 'LastName',
  real_name: 'RealName',
  last_name_current: 'LastNameCurrent',
  birth_date: 'BirthDate',
  death_date: 'DeathDate',
  birth_location: 'BirthLocation',
  death_location: 'DeathLocation',
  gender: 'Gender',
  father_first_name: 'fatherFirstName',
  father_last_name: 'fatherLastName',
  mother_first_name: 'motherFirstName',
  mother_last_name: 'motherLastName',
  date_spread_years: 'dateSpread',
  date_include: 'dateInclude',
  century_typo: 'centuryTypo',
  skip_variants: 'skipVariants',
  last_name_match: 'lastNameMatch',
  sort: 'sort',
  secondary_sort: 'secondarySort',
} as const;

const blankAsUnset = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    schema.optional(),
  );
const text = blankAsUnset(z.string().trim().min(1));
const date = blankAsUnset(
  z
    .string()
    .trim()
    .regex(/^[1-9]\d{3}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/),
);
const sort = z.enum(['first', 'last', 'birth', 'death', 'manager']);
const pageCap = 100;
const nameRequirement = 'Provide first_name or last_name. Other filters narrow a name search.';

/** Validated search predicates and upstream page position. */
export const searchProfilesInput = z
  .object({
    first_name: text.optional().describe('Given name to match. Required when last_name is absent.'),
    last_name: text.optional().describe('Surname to match. Required when first_name is absent.'),
    real_name: text.optional().describe('Preferred given name to match.'),
    last_name_current: text.optional().describe('Current surname to match.'),
    birth_date: date
      .optional()
      .describe(
        'Birth year or date to match. WikiTree compares years, so a year-month searches its year.',
      ),
    death_date: date
      .optional()
      .describe(
        'Death year or date to match. WikiTree compares years, so a year-month searches its year.',
      ),
    birth_location: text.optional().describe('Birthplace to match.'),
    death_location: text.optional().describe('Place of death to match.'),
    gender: z.enum(['Male', 'Female']).optional().describe('WikiTree gender filter.'),
    father_first_name: text.optional().describe('Given name of the father.'),
    father_last_name: text.optional().describe('Surname of the father.'),
    mother_first_name: text.optional().describe('Given name of the mother.'),
    mother_last_name: text.optional().describe('Surname of the mother.'),
    date_spread_years: z
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe('Year tolerance for birth or death matches.'),
    date_include: z
      .enum(['both', 'neither'])
      .optional()
      .describe('Require dates with both or include profiles with missing dates with neither.'),
    century_typo: z
      .boolean()
      .optional()
      .describe('Include possible century errors in date matches.'),
    skip_variants: z
      .boolean()
      .optional()
      .describe('Require an exact surname instead of matching surname variants.'),
    last_name_match: z
      .enum(['all', 'current', 'birth', 'strict'])
      .optional()
      .describe('Which WikiTree surname fields to match. Defaults to all.'),
    sort: sort.optional().describe('Primary ordering of matched profiles.'),
    secondary_sort: sort.optional().describe('Secondary ordering of matched profiles.'),
    offset: z
      .int()
      .nonnegative()
      .default(0)
      .describe('Start at zero or use next_offset from the previous page.'),
    limit: z
      .int()
      .min(1)
      .default(10)
      .describe('Maximum visible profiles on this page, capped at 100.'),
  })
  .strict()
  .refine(
    (input) => input.first_name !== undefined || input.last_name !== undefined,
    nameRequirement,
  )
  .describe(nameRequirement);

/** A profile page with an upstream continuation and visible-only totals. */
export const searchProfilesOutput = z.object({
  source: z.literal(source).describe('The WikiTree shared tree.'),
  total: z
    .int()
    .nonnegative()
    .optional()
    .describe('Total matches when WikiTree counts can be published under the active policy.'),
  offset: z.int().nonnegative().describe('Upstream offset requested for this page.'),
  limit: z.int().positive().describe('Maximum visible profiles requested.'),
  has_more: z.boolean().describe('Whether the upstream search can be continued.'),
  next_offset: z.int().nonnegative().optional().describe('Offset to send to continue this search.'),
  profiles: z.array(profileSummarySchema).describe('Visible matching profiles.'),
  notices: z.array(z.string()).optional().describe('Privacy and search refinement guidance.'),
});

const searchPage = z.tuple([
  z.object({
    status: z.literal(0),
    matches: z.array(rawProfileSchema),
    total: z.int().nonnegative(),
    start: z.int().nonnegative(),
    limit: z.int().positive(),
  }),
]);
const missingSearchTerms = z.tuple([
  z.object({ status: z.literal('You must provide something to search with.') }),
]);
/** Reason for WikiTree's refusal of an anonymous search by a birth date from 1940 on. */
export const birthDateRestricted = 'birth_date_restricted';
// Sent for any BirthDate from 1940-01-01 on, with or without dateSpread; DeathDate is unrestricted.
const restrictedBirthDate = z.tuple([
  z.object({
    status: z.literal(
      'Birth dates after 1940 can only be searched within the Watchlists of logged-in members.',
    ),
  }),
]);

/** Search WikiTree, preserving page positions and giving advice for the calling surface. */
export async function searchProfiles(
  query: z.infer<typeof searchProfilesInput>,
  signal: AbortSignal,
  caller: 'search' | 'discovery' = 'search',
): Promise<z.infer<typeof searchProfilesOutput>> {
  const withholdLiving = getServerConfig().withholdLiving;
  const params: Record<string, string> = { fields: profileFields };
  for (const [key, parameter] of Object.entries(parameters)) {
    const value = query[key as keyof typeof parameters];
    if (value !== undefined)
      params[parameter] = typeof value === 'boolean' ? String(Number(value)) : String(value);
  }
  const notices: string[] = [];
  // WikiTree matches dates by year and ignores a year-month outright, returning every name match.
  for (const key of ['birth_date', 'death_date'] as const) {
    const year = query[key]?.match(/^(\d{4})-\d{2}$/)?.[1];
    if (!year) continue;
    params[parameters[key]] = year;
    notices.push(
      `WikiTree compares dates by year, so ${key} ${query[key]} was searched as ${year}.`,
    );
  }

  const profiles: z.infer<typeof profileSummarySchema>[] = [];
  const effectiveLimit = Math.min(query.limit, pageCap);
  let start = query.offset;
  let total = 0;
  let hasMore = false;
  let omitted = false;
  do {
    const limit = effectiveLimit - profiles.length;
    const reply = await wikiRequest(
      'searchPerson',
      { ...params, start: String(start), limit: String(limit) },
      signal,
    );
    if (missingSearchTerms.safeParse(reply).success)
      throw invalidParams(nameRequirement, { reason: 'search_name_required' });
    if (restrictedBirthDate.safeParse(reply).success)
      throw invalidParams(
        'WikiTree searches birth dates from 1940 on only for logged-in members.',
        { reason: birthDateRestricted },
      );
    const [page] = parseWikiTree(searchPage, reply);
    if (
      page.start !== start ||
      page.matches.length > limit ||
      (page.matches.length === 0 && start < page.total) ||
      (page.matches.length > 0 && start + page.matches.length > page.total)
    )
      throw wikiTreeFailure();
    for (const profile of page.matches) {
      if (isVisible(profile, withholdLiving)) profiles.push(summarize(profile));
      else omitted = true;
    }
    total = page.total;
    // WikiTree can omit profiles inside a search window; their positions still count toward start.
    if (page.matches.length < Math.min(limit, Math.max(0, total - start))) omitted = true;
    start += limit;
    hasMore = page.matches.length > 0 && start < total;
  } while (hasMore && profiles.length < effectiveLimit);

  if (query.limit > pageCap) notices.push('The requested page size was capped at 100 profiles.');
  if (withholdLiving || omitted)
    notices.push(
      'WikiTree counts cannot be used as visible totals because some profiles may be withheld.',
    );
  if (!profiles.length && query.offset > 0) {
    notices.push('No visible profiles at this offset. Start a broader search at offset 0.');
  } else if (!profiles.length) {
    notices.push('No visible profiles matched. Try another spelling or fewer search predicates.');
    if ((query.birth_date || query.death_date) && (query.date_spread_years ?? 0) < 20)
      notices.push(
        caller === 'discovery'
          ? 'Use genealogy_search_profiles with a larger date_spread_years to widen date matching.'
          : 'Increase date_spread_years to widen date matching.',
      );
    if (query.birth_location || query.death_location)
      notices.push('Remove a location filter to include alternate place names.');
    if (query.last_name && query.last_name_match && query.last_name_match !== 'all')
      notices.push('Set last_name_match to all to search all surname fields.');
  }
  return {
    source,
    offset: query.offset,
    limit: effectiveLimit,
    total: withholdLiving || omitted ? undefined : total,
    has_more: hasMore,
    next_offset: hasMore ? start : undefined,
    profiles,
    notices: notices.length ? notices : undefined,
  };
}
