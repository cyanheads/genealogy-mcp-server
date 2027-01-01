/** src/services/wikitree/read-people.ts — Validated getPeople responses and canonical key resolution. */

import { z } from '@cyanheads/mcp-ts-core';
import { forbidden, validationError } from '@cyanheads/mcp-ts-core/errors';
import type { RawProfile } from './profile.js';
import {
  isVisible,
  normalizeProfileKey,
  parseWikiTree,
  profileFields,
  profilePageName,
  publicTreePrivacy,
  rawProfileSchema,
  sourceId,
  wikiTreeFailure,
} from './profile.js';
import { wikiRequest } from './wiki-request.js';

const peopleEnvelope = z.tuple([
  z.object({
    status: z.string().regex(/^(?:|Maximum number of profiles \(\d+\) reached\.)$/),
    resultByKey: z.record(
      z.string(),
      z.object({ Id: sourceId.nullish(), status: z.string().nullish() }),
    ),
    people: z.union([z.record(z.string(), rawProfileSchema), z.array(rawProfileSchema)]),
  }),
]);
const redirectStatus = /^Redirected to ([1-9]\d*)\/([^/]+)$/u;

/** Canonicalize a key at the service boundary, including non-tool consumers. */
export function requireProfileKey(value: string | number): string {
  const key = normalizeProfileKey(value);
  if (key === undefined)
    throw validationError('Supply a positive WikiTree numeric ID, page name, or profile link.');
  return key;
}

/** Read profiles or one upstream walk page, validating per-key status even on aggregate success. */
export async function readPeople(
  keys: string[],
  options: Record<string, string>,
  signal: AbortSignal,
) {
  const [page] = parseWikiTree(
    peopleEnvelope,
    await wikiRequest(
      'getPeople',
      {
        keys: [...new Set(keys)].join(','),
        fields: profileFields,
        ...options,
      },
      signal,
    ),
  );

  const people = Object.values(page.people);
  const resolutions = new Map<string, number>();
  const redirects = new Map<string, string>();
  for (const key of keys) {
    const row = Object.hasOwn(page.resultByKey, key) ? page.resultByKey[key] : undefined;
    if (!row) throw wikiTreeFailure();
    if (
      row.status === 'Ancestor/Descendant permission denied.' &&
      (options.ancestors || options.descendants)
    ) {
      throw forbidden('WikiTree declined permission to traverse the starting profile.', {
        reason: 'pedigree_permission_denied',
        retryable: false,
      });
    }
    const redirect = row.status?.match(redirectStatus);
    if (redirect) {
      const id = Number(redirect[1]);
      const name = redirect[2] ?? '';
      const target = people.find((profile) => profile.Id === id);
      if (
        !Number.isSafeInteger(id) ||
        id === row.Id ||
        !profilePageName.test(name) ||
        (!target && !options.ancestors && !options.descendants) ||
        (target?.Name && target.Name !== name)
      )
        throw wikiTreeFailure();
      resolutions.set(key, id);
      redirects.set(key, name);
      continue;
    }
    if (
      row.status &&
      !['Invalid profile', 'Private profile', 'Profile not found'].includes(row.status)
    )
      throw wikiTreeFailure();
    if (!row.status && row.Id && row.Id > 0) resolutions.set(key, row.Id);
  }
  return { resolutions, redirects, people, hasMore: page.status !== '' };
}

/** Index rows by canonical person ID. */
export function visiblePeople(people: RawProfile[], withholdLiving: boolean) {
  return new Map(
    people
      .filter((profile) => isVisible(profile, withholdLiving))
      .map((profile) => [profile.Id, profile]),
  );
}

/** Resolve relationships in one provider batch before publishing their numeric IDs. */
export async function resolveVisibleLinks(ids: Set<number>, signal: AbortSignal) {
  const resolved = new Map<number, number>();
  const keys = [...ids].map(String);
  for (let start = 0; start < keys.length; start += 100) {
    const { people, resolutions, hasMore } = await readPeople(
      keys.slice(start, start + 100),
      { fields: 'Id,Privacy,IsLiving,DeathDate,DeathDateDecade' },
      signal,
    );
    if (hasMore) throw wikiTreeFailure();
    const visible = visiblePeople(people, true);
    for (const [key, canonical] of resolutions) {
      const profile = visible.get(canonical);
      if (profile && (profile.Privacy ?? 0) >= publicTreePrivacy)
        resolved.set(Number(key), canonical);
    }
  }
  return resolved;
}
