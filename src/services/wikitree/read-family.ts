/** src/services/wikitree/read-family.ts — Immediate family roles and WikiTree marriages. */

import { z } from '@cyanheads/mcp-ts-core';
import type { RawProfile } from './profile.js';
import {
  isVisible,
  parseWikiTree,
  profileFields,
  publicTreePrivacy,
  rawProfileSchema,
  sourceId,
  summarize,
  wikiTreeFailure,
} from './profile.js';
import { readPeople, resolveVisibleLinks, visiblePeople } from './read-people.js';
import { describeParents } from './walk-pedigree.js';
import { wikiRequest } from './wiki-request.js';

const collections = [
  ['Parents', 'parent'],
  ['Siblings', 'sibling'],
  ['Spouses', 'spouse'],
  ['Children', 'child'],
] as const;
type Role = (typeof collections)[number][1];
const fragment = rawProfileSchema.extend({
  marriage_date: z.string().nullish(),
  marriage_end_date: z.string().nullish(),
  marriage_location: z.string().nullish(),
  do_not_display: z.union([z.string(), z.int(), z.boolean()]).nullish(),
  data_status: z
    .object({
      marriage_date: z.string().nullish(),
      marriage_end_date: z.string().nullish(),
      marriage_location: z.string().nullish(),
    })
    .nullish(),
});
const familyCollection = z.union([z.record(z.string(), fragment), z.array(fragment)]);
const envelope = z.tuple([
  z.object({
    status: z.literal(0),
    items: z
      .array(
        z.object({
          person: rawProfileSchema.extend({
            IsRedirect: sourceId.pipe(z.union([z.literal(0), z.literal(1)])).nullish(),
            Parents: familyCollection.optional(),
            Siblings: familyCollection.optional(),
            Spouses: familyCollection.optional(),
            Children: familyCollection.optional(),
          }),
        }),
      )
      .max(1),
  }),
]);

/** Marriage properties emitted only for a published spouse link. */
export const marriageSchema = z
  .object({
    spouse_id: z.int().positive().describe('Numeric WikiTree ID of the visible spouse.'),
    date: z.string().optional().describe('Recorded marriage date.'),
    end_date: z.string().optional().describe('Recorded marriage end date.'),
    place: z.string().optional().describe('Recorded place of marriage.'),
    data_status: z
      .object({
        date: z.string().optional().describe('WikiTree qualification of the marriage date.'),
        end_date: z
          .string()
          .optional()
          .describe('WikiTree qualification of the marriage end date.'),
        place: z.string().optional().describe('WikiTree qualification of the marriage place.'),
      })
      .optional()
      .describe('Nonempty source qualifications for disclosed marriage date or place fields.'),
  })
  .describe('A marriage involving the starting profile.');

function marriageDate(value: string | null | undefined) {
  return value && !value.startsWith('0000') ? value : undefined;
}

function marriageDataStatus(
  raw: z.infer<typeof fragment>['data_status'],
  shown: { date?: string | undefined; end_date?: string | undefined; place?: string | undefined },
) {
  if (!raw) return;
  const pick = (present: string | undefined, value: string | null | undefined) => {
    const trimmed = value?.trim();
    return present && trimmed ? trimmed : undefined;
  };
  const out = {
    date: pick(shown.date, raw.marriage_date),
    end_date: pick(shown.end_date, raw.marriage_end_date),
    place: pick(shown.place, raw.marriage_location),
  };
  return Object.values(out).some(Boolean) ? out : undefined;
}

async function requestFamily(key: string, signal: AbortSignal) {
  const [result] = parseWikiTree(
    envelope,
    await wikiRequest(
      'getRelatives',
      {
        keys: key,
        fields: `${profileFields},IsRedirect`,
        getParents: '1',
        getSiblings: '1',
        getSpouses: '1',
        getChildren: '1',
      },
      signal,
    ),
  );
  return result.items[0]?.person;
}

/** Retrieve immediate role links, classifying partial profiles under the active privacy policy. */
export async function readFamily(key: string, withholdLiving: boolean, signal: AbortSignal) {
  let root = await requestFamily(key, signal);
  if (root?.IsRedirect === 1) {
    const { resolutions, people, hasMore } = await readPeople(
      [key],
      { fields: 'Id,Name,Privacy,IsLiving,DeathDate,DeathDateDecade' },
      signal,
    );
    if (hasMore) throw wikiTreeFailure();
    const canonical = resolutions.get(key);
    if (canonical === undefined) return;
    if (canonical === root.Id) throw wikiTreeFailure();
    if (!visiblePeople(people, withholdLiving).has(canonical)) return;
    root = await requestFamily(String(canonical), signal);
    if (root && (root.Id !== canonical || root.IsRedirect === 1)) throw wikiTreeFailure();
  }
  if (!root || !isVisible(root, withholdLiving)) return;
  const fragments = collections.flatMap(([field, role]) =>
    Object.entries(root[field] ?? {}).map(([rawId, row]) => {
      const id = row.Id ?? (Array.isArray(root[field]) ? undefined : Number(rawId));
      return { role, row: { ...row, Id: id && Number.isSafeInteger(id) ? id : undefined } };
    }),
  );

  const uncertainIds = new Set<number>();
  if (withholdLiving) {
    for (const { row } of fragments) {
      if (row.IsLiving == null && row.Id && row.Id > 0 && !isVisible(row, true))
        uncertainIds.add(row.Id);
    }
  }
  const verified = new Map<number, RawProfile & { Id: number }>();
  const uncertainKeys = [...uncertainIds].map(String);
  for (let offset = 0; offset < uncertainKeys.length; offset += 100) {
    const { resolutions, people, hasMore } = await readPeople(
      uncertainKeys.slice(offset, offset + 100),
      {},
      signal,
    );
    if (hasMore) throw wikiTreeFailure();
    const valid = visiblePeople(people, true);
    for (const [requested, id] of resolutions) {
      const row = valid.get(id);
      if (row) verified.set(Number(requested), row);
    }
  }

  const relatives = new Map<number, { row: RawProfile & { Id: number }; roles: Set<Role> }>();
  const marriages: z.infer<typeof marriageSchema>[] = [];
  for (const { role, row } of fragments) {
    const profile = isVisible(row, withholdLiving)
      ? row
      : row.IsLiving == null && row.Id
        ? verified.get(row.Id)
        : undefined;
    if (
      !profile ||
      profile.Id === root.Id ||
      (withholdLiving && (profile.Privacy ?? 0) < publicTreePrivacy)
    )
      continue;
    const existing = relatives.get(profile.Id);
    if (existing) existing.roles.add(role);
    else relatives.set(profile.Id, { row: profile, roles: new Set([role]) });
    if (role === 'spouse' && ![1, '1', true].includes(row.do_not_display ?? false)) {
      const date = marriageDate(row.marriage_date);
      const endDate = marriageDate(row.marriage_end_date);
      const place = row.marriage_location || undefined;
      const dataStatus = marriageDataStatus(row.data_status, {
        date,
        end_date: endDate,
        place,
      });
      marriages.push({
        spouse_id: profile.Id,
        date,
        end_date: endDate,
        place,
        ...(dataStatus && { data_status: dataStatus }),
      });
    }
  }

  const parentIds = new Set<number>();
  for (const row of [root, ...[...relatives.values()].map(({ row }) => row)]) {
    for (const id of [row.Father, row.Mother]) if (id && id > 0) parentIds.add(id);
  }
  const allowed = withholdLiving
    ? await resolveVisibleLinks(parentIds, signal)
    : new Map([...parentIds].map((id) => [id, id]));
  const parentLink = (id: number) => allowed.get(id);
  const openEnds = describeParents(root, parentLink).openEnds;
  const people = [...relatives.values()].map(({ row, roles }) => {
    const details = describeParents(row, parentLink);
    openEnds.push(...details.openEnds);
    return { ...details.person, roles: [...roles] };
  });
  // Keep structured names off the public relative rows. Only visible relatives reach this map.
  const nameParts = (id: number) => {
    const row = relatives.get(id)?.row;
    if (!row) return;
    return {
      first: row.FirstName || row.RealName || undefined,
      preferred: row.RealName || undefined,
      nicknames: row.Nicknames || undefined,
      middle: row.MiddleName || undefined,
      surnames: [row.LastNameAtBirth || undefined, row.LastNameCurrent || undefined],
    };
  };
  return { root: summarize(root), people, openEnds, marriages, nameParts };
}
