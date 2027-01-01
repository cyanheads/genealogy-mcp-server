/** src/services/wikitree/profile.ts — WikiTree profiles, privacy and identifiers. */

import { z } from '@cyanheads/mcp-ts-core';
import { serializationError } from '@cyanheads/mcp-ts-core/errors';

/** Bare WikiTree profile page names as sent in provider responses. */
export const profilePageName = /^[\p{L}\p{N}\p{M}_.’'()-]+-[1-9]\d*$/u;
const decimalId = /^\d+$/;

/** Extract a WikiTree profile key without following links. */
export function normalizeProfileKey(input: string | number): string | undefined {
  const value = String(input).trim();
  if (decimalId.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0) {
    return String(Number(value));
  }
  if (profilePageName.test(value)) return value;
  const url = URL.parse(value);
  if (
    !url ||
    !['https:', 'http:'].includes(url.protocol) ||
    !['www.wikitree.com', 'wikitree.com'].includes(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    !url.pathname.startsWith('/wiki/')
  )
    return undefined;
  try {
    const key = decodeURIComponent(url.pathname.slice(6));
    return profilePageName.test(key) ? key : undefined;
  } catch {
    return undefined;
  }
}

/** A numeric WikiTree ID, page name or canonical profile link. */
export const profileKeySchema = z
  .union([
    z.string().describe('WikiTree page name, numeric ID, or canonical profile link.'),
    z.int().positive().describe('WikiTree numeric person ID.'),
  ])
  .refine(
    (value) => normalizeProfileKey(value) !== undefined,
    'Supply a positive WikiTree numeric ID, a page name such as Clemens-1, or its WikiTree profile link.',
  )
  .describe('WikiTree profile identifier.');

const positiveId = z.int().positive();
/** WikiTree integer ID, sent as a JSON number or a decimal string. */
export const sourceId = z
  .union([z.int(), z.string().regex(/^-?\d+$/)])
  .transform(Number)
  .pipe(z.int());
const sourceText = z.string().nullish();
const rawStatusCode = z.union([z.string(), z.number()]).nullish();
const sourceDate = z.string().regex(/^[1-9]\d{3}(?:-(?:0\d|1[0-2])(?:-(?:[0-2]\d|3[01]))?)?$/);
const exactDate = z.iso.date().refine((value) => !value.startsWith('0000'));
const deathDecade = /^[1-9]\d{2}0s$/;

/** Profile and partial family-row fields requested from WikiTree. */
export const rawProfileSchema = z.object({
  Id: sourceId.nullish(),
  Name: sourceText,
  Privacy: sourceId.nullish(),
  IsLiving: z
    .union([z.literal(0), z.literal(1), z.literal('0'), z.literal('1'), z.boolean()])
    .nullish(),
  FirstName: sourceText,
  RealName: sourceText,
  MiddleName: sourceText,
  LastNameAtBirth: sourceText,
  LastNameCurrent: sourceText,
  LastNameOther: sourceText,
  Nicknames: sourceText,
  Prefix: sourceText,
  Suffix: sourceText,
  BirthDate: sourceText,
  DeathDate: sourceText,
  BirthDateDecade: sourceText,
  DeathDateDecade: sourceText,
  BirthLocation: sourceText,
  DeathLocation: sourceText,
  Gender: sourceText,
  DataStatus: z
    .object({
      BirthDate: sourceText,
      DeathDate: sourceText,
      BirthLocation: sourceText,
      DeathLocation: sourceText,
      Father: rawStatusCode,
      Mother: rawStatusCode,
    })
    .nullish(),
  Father: sourceId.nullish(),
  Mother: sourceId.nullish(),
  bio: sourceText,
  PhotoData: z
    .union([z.object({ path: sourceText }), z.tuple([]).transform(() => undefined)])
    .nullish(),
  Meta: z.object({ Degrees: sourceId.pipe(z.int().nonnegative()) }).optional(),
});

export type RawProfile = z.infer<typeof rawProfileSchema>;

/** Provider fields shared by search, lookup and traversal. */
export const profileFields =
  'Id,Name,Privacy,IsLiving,FirstName,RealName,MiddleName,LastNameAtBirth,LastNameCurrent,LastNameOther,Nicknames,Prefix,Suffix,BirthDate,DeathDate,BirthDateDecade,DeathDateDecade,BirthLocation,DeathLocation,Gender,DataStatus,Father,Mother';

export const parentStatusSchema = z
  .enum(['non_biological', 'uncertain', 'confident', 'confirmed_with_dna'])
  .describe('WikiTree certainty status of a parent link.');
export type ParentStatus = z.infer<typeof parentStatusSchema>;

const parentStatusCodes = new Map<string, ParentStatus>([
  ['5', 'non_biological'],
  ['10', 'uncertain'],
  ['20', 'confident'],
  ['30', 'confirmed_with_dna'],
]);

/** Map a WikiTree parent certainty code (5, 10, 20, 30) to its label, ignoring unknown or absent values. */
export function parentStatus(value: string | number | null | undefined): ParentStatus | undefined {
  if (value == null) return undefined;
  return parentStatusCodes.get(String(value).trim());
}

const summaryDataStatuses = new Set(['guess', 'before', 'after']);

export const dataStatusSchema = z
  .object({
    birth_date: z.string().optional().describe('WikiTree qualification of the birth date.'),
    death_date: z.string().optional().describe('WikiTree qualification of the death date.'),
    birth_location: z.string().optional().describe('WikiTree qualification of the birthplace.'),
    death_location: z.string().optional().describe('WikiTree qualification of the place of death.'),
  })
  .describe('Source qualifications for disclosed dates and places.');

function pickDataStatus(
  profile: RawProfile,
  shown: {
    birth_date?: string | undefined;
    death_date?: string | undefined;
    birth_location?: string | undefined;
    death_location?: string | undefined;
  },
  includeAll: boolean,
) {
  const ds = profile.DataStatus;
  if (!ds) return;
  const pick = (present: string | undefined, value: string | null | undefined) => {
    if (!present || !value) return;
    const trimmed = value.trim();
    if (!trimmed) return;
    return includeAll || summaryDataStatuses.has(trimmed) ? trimmed : undefined;
  };
  const out = {
    birth_date: pick(shown.birth_date, ds.BirthDate),
    death_date: pick(shown.death_date, ds.DeathDate),
    birth_location: pick(shown.birth_location, ds.BirthLocation),
    death_location: pick(shown.death_location, ds.DeathLocation),
  };
  return Object.values(out).some(Boolean) ? out : undefined;
}

/** Nonempty date/place qualifications for full profile reads (`genealogy_get_profiles`). */
export function fullDataStatus(
  profile: RawProfile,
  shown: {
    birth_date?: string | undefined;
    death_date?: string | undefined;
    birth_location?: string | undefined;
    death_location?: string | undefined;
  },
) {
  return pickDataStatus(profile, shown, true);
}

/** WikiTree's source attribution and shared profile response shape. */
export const source = 'wikitree' as const;
/** Lowest WikiTree privacy level whose family tree links are published anonymously (35 = semi-private tree). */
export const publicTreePrivacy = 35;
export const profileSummarySchema = z
  .object({
    id: positiveId.describe('Stable numeric WikiTree person ID.'),
    wikitree_id: z.string().optional().describe('WikiTree page name, when shared.'),
    name: z
      .string()
      .optional()
      .describe('Display name assembled from the name fields WikiTree shares.'),
    birth_surname: z
      .string()
      .optional()
      .describe('Surname at birth when WikiTree supplies one that differs from the shown surname.'),
    birth_date: z.string().optional().describe('Birth date or decade as shared by WikiTree.'),
    death_date: z.string().optional().describe('Death date or decade as shared by WikiTree.'),
    birth_location: z
      .string()
      .optional()
      .describe('Birth location as recorded in the shared tree.'),
    death_location: z
      .string()
      .optional()
      .describe('Death location as recorded in the shared tree.'),
    data_status: dataStatusSchema
      .optional()
      .describe(
        'Qualifications for disclosed dates and places when marked guess, before, or after.',
      ),
    privacy_limited: z
      .boolean()
      .describe('Whether WikiTree restricts ordinary public profile fields.'),
    url: z.string().optional().describe('Canonical HTTPS WikiTree link for attribution.'),
  })
  .describe('WikiTree profile summary with source attribution.');

/** An upstream field set failed validation. Keep provider data out of errors and logs. */
export function parseWikiTree<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw wikiTreeFailure();
  return result.data;
}

/** WikiTree returned an unsuccessful or unrecognized response. */
export function wikiTreeFailure() {
  return serializationError(
    'WikiTree returned an unexpected response. Retry the request or reduce the search scope.',
    { reason: 'invalid_response', retryable: false },
  );
}

/** Apply operator policy before shaping a profile or inspecting its links. */
export function isVisible<T extends RawProfile>(
  profile: T,
  withholdLiving: boolean,
): profile is T & { Id: number } {
  if (!profile.Id || profile.Id < 0) return false;
  if (!withholdLiving) return true;
  if (profile.IsLiving != null)
    return profile.IsLiving === false || profile.IsLiving === 0 || profile.IsLiving === '0';
  return (
    exactDate.safeParse(profile.DeathDate).success ||
    deathDecade.test(profile.DeathDateDecade ?? '')
  );
}

/** Build an attributable profile summary from fields the provider actually disclosed. */
export function summarize(
  profile: RawProfile & { Id: number },
): z.infer<typeof profileSummarySchema> {
  const key = profile.Name && profilePageName.test(profile.Name) ? profile.Name : undefined;
  const shownSurname = profile.LastNameCurrent || profile.LastNameAtBirth || undefined;
  const birthSurname =
    profile.LastNameAtBirth &&
    shownSurname &&
    profile.LastNameAtBirth.toLowerCase() !== shownSurname.toLowerCase()
      ? profile.LastNameAtBirth
      : undefined;
  const birthDate = sourceDate.safeParse(profile.BirthDate).success
    ? (profile.BirthDate ?? undefined)
    : profile.BirthDateDecade || undefined;
  const deathDate = sourceDate.safeParse(profile.DeathDate).success
    ? (profile.DeathDate ?? undefined)
    : profile.DeathDateDecade || undefined;
  const birthLocation = profile.BirthLocation || undefined;
  const deathLocation = profile.DeathLocation || undefined;
  const dataStatus = pickDataStatus(
    profile,
    {
      birth_date: birthDate,
      death_date: deathDate,
      birth_location: birthLocation,
      death_location: deathLocation,
    },
    false,
  );
  return {
    id: profile.Id,
    wikitree_id: key,
    url: key ? `https://www.wikitree.com/wiki/${encodeURIComponent(key)}` : undefined,
    name:
      [
        profile.Prefix,
        // Private profiles share only the preferred name (RealName); FirstName is the given name.
        profile.FirstName || profile.RealName,
        profile.MiddleName,
        shownSurname,
        profile.Suffix,
      ]
        .filter(Boolean)
        .join(' ') || key,
    birth_surname: birthSurname,
    birth_date: birthDate,
    death_date: deathDate,
    birth_location: birthLocation,
    death_location: deathLocation,
    data_status: dataStatus,
    privacy_limited: (profile.Privacy ?? 0) < 50,
  };
}
