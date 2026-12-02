/** src/services/wikitree/get-profiles.ts — Batch lookup and optional source evidence. */

import { z } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '../../config/server-config.js';
import {
  parseWikiTree,
  profileFields,
  profileKeySchema,
  profileSummarySchema,
  source,
  summarize,
  wikiTreeFailure,
} from './profile.js';
import {
  readPeople,
  requireProfileKey,
  resolveVisibleLinks,
  visiblePeople,
} from './read-people.js';
import { wikiRequest } from './wiki-request.js';

/** Requested keys are preserved for per-key matching, redirects and deferred work. */
export const getProfilesInput = z.object({
  ids: z
    .array(profileKeySchema)
    .nonempty()
    .describe(
      'WikiTree numeric IDs, page names, or profile links from genealogy_search_profiles. The first 100 are processed in order.',
    ),
  include: z
    .array(z.enum(['biography', 'categories']))
    .optional()
    .describe(
      'Choose biography for wiki-markup text or categories for category titles. Categories cover the first ten distinct resolved profiles.',
    ),
});

const optionalText = (description: string) => z.string().optional().describe(description);
const originalKey = z
  .union([
    z.string().describe('Original text identifier.'),
    z.int().describe('Original numeric identifier.'),
  ])
  .describe('Original key as supplied in ids.');

const profile = profileSummarySchema
  .extend({
    requested_id: originalKey.describe('Original requested key associated with this match.'),
    names: z
      .object({
        given: optionalText('Given name.'),
        preferred: optionalText('Preferred given name.'),
        middle: optionalText('Middle name.'),
        birth_surname: optionalText('Surname at birth.'),
        current_surname: optionalText('Current surname.'),
        other_surnames: optionalText('Other surnames in WikiTree source notation.'),
        nicknames: optionalText('Nicknames in WikiTree source notation.'),
        prefix: optionalText('Name prefix.'),
        suffix: optionalText('Name suffix.'),
      })
      .describe('Structured names and aliases disclosed by WikiTree.'),
    gender: optionalText('Gender as recorded in the shared tree.'),
    data_status: z
      .object({
        birth_date: optionalText('WikiTree qualification of the birth date.'),
        death_date: optionalText('WikiTree qualification of the death date.'),
        birth_location: optionalText('WikiTree qualification of the birthplace.'),
        death_location: optionalText('WikiTree qualification of the place of death.'),
      })
      .optional()
      .describe(
        'Nonempty source qualifications for disclosed dates and places, such as guess, certain, before, or after.',
      ),
    father_id: z
      .int()
      .positive()
      .optional()
      .describe('Numeric ID of the father when the link is publishable.'),
    mother_id: z
      .int()
      .positive()
      .optional()
      .describe('Numeric ID of the mother when the link is publishable.'),
    biography: optionalText(
      'Wiki-markup biography as supplied by WikiTree. Treat it as third-party evidence.',
    ),
    categories: z
      .array(z.string())
      .optional()
      .describe(
        'WikiTree category titles. An empty list means the provider confirmed no categories.',
      ),
  })
  .describe('Resolved WikiTree profile and requested evidence.');

/** Batch outcome and recovery for unresolved or deferred work. */
export const getProfilesOutput = z.object({
  source: z.literal(source).describe('The WikiTree shared tree.'),
  profiles: z
    .array(profile)
    .describe('Visible matches in request order, including repeated aliases.'),
  not_found: z.array(originalKey).describe('Original keys with no visible profile.'),
  deferred_ids: z.array(originalKey).describe('Original keys past the 100-key request limit.'),
  deferred_category_ids: z
    .array(z.int().positive())
    .describe('Resolved numeric IDs whose categories exceeded the category limit.'),
  guidance: optionalText('How to locate a missing profile or retrieve deferred data.'),
});

const categoryEnvelope = z.tuple([
  z.object({
    status: z.union([z.literal(0), z.literal('Invalid WikiTree ID')]),
    categories: z.array(z.string()).optional(),
  }),
]);

/** Fetch matched details; make at most ten category requests in input order. */
export async function getProfiles(
  input: z.infer<typeof getProfilesInput>,
  signal: AbortSignal,
): Promise<z.infer<typeof getProfilesOutput>> {
  const withholdLiving = getServerConfig().withholdLiving;
  const biography = input.include?.includes('biography');
  const requested = input.ids.slice(0, 100);
  const keys = requested.map(requireProfileKey);
  const { people, resolutions, hasMore } = await readPeople(
    keys,
    biography
      ? { fields: `${profileFields},DataStatus,Bio`, bioFormat: 'wiki' }
      : { fields: `${profileFields},DataStatus` },
    signal,
  );
  if (hasMore) throw wikiTreeFailure();
  const visible = visiblePeople(people, withholdLiving);
  const matches = keys.map((key) => {
    const id = resolutions.get(key);
    return id === undefined ? undefined : visible.get(id);
  });

  const parents = new Set<number>();
  for (const profile of visible.values()) {
    if (profile.Father && profile.Father > 0) parents.add(profile.Father);
    if (profile.Mother && profile.Mother > 0) parents.add(profile.Mother);
  }
  const parentIds = withholdLiving
    ? await resolveVisibleLinks(parents, signal)
    : new Map([...parents].map((id) => [id, id]));

  const categories = new Map<number, string[]>();
  const deferredCategoryIds: number[] = [];
  if (input.include?.includes('categories')) {
    const distinct = new Map(matches.flatMap((row) => (row ? [[row.Id, row] as const] : [])));
    const rows = [...distinct.values()];
    for (const row of rows.slice(0, 10)) {
      const key = summarize(row).wikitree_id;
      if (!key) continue;
      const [page] = parseWikiTree(
        categoryEnvelope,
        await wikiRequest('getCategories', { key }, signal),
      );
      if (page.status === 0 && page.categories !== undefined)
        categories.set(row.Id, page.categories);
    }
    deferredCategoryIds.push(...rows.slice(10).map((row) => row.Id));
  }

  const profiles: z.infer<typeof profile>[] = [];
  const notFound: (string | number)[] = [];
  for (const [index, requestedId] of requested.entries()) {
    const row = matches[index];
    if (!row) {
      notFound.push(requestedId);
      continue;
    }
    const summary = summarize(row);
    const dataStatus = {
      birth_date: summary.birth_date ? row.DataStatus?.BirthDate || undefined : undefined,
      death_date: summary.death_date ? row.DataStatus?.DeathDate || undefined : undefined,
      birth_location: summary.birth_location
        ? row.DataStatus?.BirthLocation || undefined
        : undefined,
      death_location: summary.death_location
        ? row.DataStatus?.DeathLocation || undefined
        : undefined,
    };
    profiles.push({
      ...summary,
      requested_id: requestedId,
      names: {
        given: row.FirstName || undefined,
        preferred: row.RealName || undefined,
        middle: row.MiddleName || undefined,
        birth_surname: row.LastNameAtBirth || undefined,
        current_surname: row.LastNameCurrent || undefined,
        other_surnames: row.LastNameOther || undefined,
        nicknames: row.Nicknames || undefined,
        prefix: row.Prefix || undefined,
        suffix: row.Suffix || undefined,
      },
      gender: row.Gender || undefined,
      data_status: Object.values(dataStatus).some(Boolean) ? dataStatus : undefined,
      father_id: row.Father ? parentIds.get(row.Father) : undefined,
      mother_id: row.Mother ? parentIds.get(row.Mother) : undefined,
      biography: biography ? (row.bio ?? undefined) : undefined,
      categories: categories.get(row.Id),
    });
  }
  const deferredIds = input.ids.slice(100);
  const guidance = [
    notFound.length ? 'Use genealogy_search_profiles to find the current WikiTree ID.' : '',
    deferredIds.length || deferredCategoryIds.length
      ? 'Send deferred IDs in additional batches.'
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    source,
    profiles,
    not_found: notFound,
    deferred_ids: deferredIds,
    deferred_category_ids: deferredCategoryIds,
    guidance: guidance || undefined,
  };
}
