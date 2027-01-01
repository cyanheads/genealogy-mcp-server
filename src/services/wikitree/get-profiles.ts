/** src/services/wikitree/get-profiles.ts — Batch lookup and optional source evidence. */

import { z } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '../../config/server-config.js';
import { blankAsUnset } from '../genealogy/tool-fields.js';
import {
  dataStatusSchema,
  fullDataStatus,
  parentStatus,
  parentStatusSchema,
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
import { originalPhotoUrl, photoSchema, readPhotos } from './read-photos.js';
import { wikiRequest } from './wiki-request.js';

/** Requested keys are preserved for per-key matching, redirects and deferred work. */
export const getProfilesInput = z.object({
  ids: z
    .array(profileKeySchema)
    .nonempty()
    .describe(
      'WikiTree numeric IDs, page names, or profile links from genealogy_search_profiles. The first 100 are processed in order.',
    ),
  include: blankAsUnset(z.array(z.enum(['biography', 'categories', 'photos'])).optional()).describe(
    'Choose biography for wiki-markup text, categories for category titles or photos for photographs and document scans. Categories and photos cover the first ten distinct visible profiles.',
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
  .omit({ birth_surname: true })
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
    data_status: dataStatusSchema
      .optional()
      .describe(
        'Nonempty source qualifications for disclosed dates and places, such as guess, certain, before, or after.',
      ),
    father_id: z
      .int()
      .positive()
      .optional()
      .describe('Numeric ID of the father when the link is publishable.'),
    father_status: parentStatusSchema
      .optional()
      .describe('WikiTree certainty status of the father link, when supplied.'),
    mother_id: z
      .int()
      .positive()
      .optional()
      .describe('Numeric ID of the mother when the link is publishable.'),
    mother_status: parentStatusSchema
      .optional()
      .describe('WikiTree certainty status of the mother link, when supplied.'),
    biography: optionalText(
      'Wiki-markup biography as supplied by WikiTree. Treat it as third-party evidence.',
    ),
    photo_url: optionalText('Full-size main image from WikiTree.'),
    photos: z
      .array(photoSchema)
      .optional()
      .describe('Requested images. An empty list means WikiTree confirmed no images.'),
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
  deferred_photo_ids: z
    .array(z.int().positive())
    .describe('Resolved numeric IDs beyond the ten-profile photo limit.'),
  guidance: optionalText('How to locate a missing profile or retrieve deferred data.'),
});

const categoryEnvelope = z.tuple([
  z.object({
    status: z.literal([0, 'Invalid WikiTree ID', 'Permission denied']),
    categories: z.array(z.string()).optional(),
  }),
]);

/** Resolve visibility and aliases before requesting per-profile evidence. */
export async function getProfiles(
  input: z.infer<typeof getProfilesInput>,
  signal: AbortSignal,
): Promise<z.infer<typeof getProfilesOutput>> {
  const withholdLiving = getServerConfig().withholdLiving;
  const biography = input.include?.includes('biography');
  const fields = `${profileFields},Photo,PhotoData`;
  const requested = input.ids.slice(0, 100);
  const keys = requested.map(requireProfileKey);
  const { people, resolutions, hasMore } = await readPeople(
    keys,
    biography ? { fields: `${fields},Bio`, bioFormat: 'wiki' } : { fields },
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
  const galleries = new Map<number, z.infer<typeof photoSchema>[]>();
  const includeCategories = input.include?.includes('categories');
  const includePhotos = input.include?.includes('photos');
  const deferredEvidenceIds: number[] = [];
  const deniedPhotos: string[] = [];
  const deniedCategories: string[] = [];
  if (includeCategories || includePhotos) {
    const distinct = new Map(matches.flatMap((row) => (row ? [[row.Id, row] as const] : [])));
    const rows = [...distinct.values()];
    for (const row of rows.slice(0, 10)) {
      const key = summarize(row).wikitree_id;
      if (!key) continue;
      if (includePhotos) {
        const photos = await readPhotos(key, signal);
        if (photos === 'Permission denied') deniedPhotos.push(key);
        else if (photos) galleries.set(row.Id, photos);
      }
      if (!includeCategories) continue;
      const [page] = parseWikiTree(
        categoryEnvelope,
        await wikiRequest('getCategories', { key }, signal),
      );
      if (page.status === 'Permission denied') deniedCategories.push(key);
      if (page.status === 0 && page.categories !== undefined)
        categories.set(row.Id, page.categories);
    }
    deferredEvidenceIds.push(...rows.slice(10).map((row) => row.Id));
  }

  const profiles: z.infer<typeof profile>[] = [];
  const notFound: (string | number)[] = [];
  for (const [index, requestedId] of requested.entries()) {
    const row = matches[index];
    if (!row) {
      notFound.push(requestedId);
      continue;
    }
    const { birth_surname: _birthSurname, ...summary } = summarize(row);
    const dataStatus = fullDataStatus(row, summary);
    const fatherId = row.Father ? parentIds.get(row.Father) : undefined;
    const motherId = row.Mother ? parentIds.get(row.Mother) : undefined;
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
      data_status: dataStatus,
      father_id: fatherId,
      father_status: fatherId ? parentStatus(row.DataStatus?.Father) : undefined,
      mother_id: motherId,
      mother_status: motherId ? parentStatus(row.DataStatus?.Mother) : undefined,
      biography: biography ? (row.bio ?? undefined) : undefined,
      categories: categories.get(row.Id),
      photo_url: originalPhotoUrl(row.PhotoData?.path),
      photos: galleries.get(row.Id),
    });
  }
  const deferredIds = input.ids.slice(100);
  const guidance = [
    deniedPhotos.length ? `WikiTree denied access to photos for ${deniedPhotos.join(', ')}.` : '',
    deniedCategories.length
      ? `WikiTree denied access to categories for ${deniedCategories.join(', ')}.`
      : '',
    notFound.length ? 'Use genealogy_search_profiles to find the current WikiTree ID.' : '',
    notFound.length && withholdLiving ? 'Profiles of people who may be living are withheld.' : '',
    deferredIds.length || deferredEvidenceIds.length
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
    deferred_category_ids: includeCategories ? deferredEvidenceIds : [],
    deferred_photo_ids: includePhotos ? deferredEvidenceIds : [],
    guidance: guidance || undefined,
  };
}
