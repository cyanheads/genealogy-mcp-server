/**
 * @fileoverview Resolve supplemental Open Archives birth-year links through the normal reader.
 * @module services/open-archives/birth-year-records
 */
import { z } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { countryCode } from '../genealogy/search-records.js';
import { archiveLinkKey } from './archive-link-key.js';
import { archiveJson } from './client.js';
import { readArchiveRecord } from './read-record.js';

const matchPage = z.object({
  response: z.object({
    number_found: z.int().nonnegative(),
    docs: z.array(z.object({ uri: z.string() })).optional(),
  }),
});

/** Every caller shares the Open Archives queue, so optional reads take only a few places at a time. */
const readsAtOnce = 3;

function recordCountry(place: unknown) {
  if (place && typeof place === 'object' && 'Country' in place && typeof place.Country === 'string')
    return countryCode(place.Country);
  return;
}

/** Keep successful reads if an optional lookup fails, but never swallow caller cancellation. */
async function optionalRead<T>(signal: AbortSignal, read: () => Promise<T>) {
  try {
    return await read();
  } catch (error) {
    signal.throwIfAborted();
    if (
      !(
        error instanceof McpError ||
        error instanceof z.ZodError ||
        (error instanceof DOMException && error.name === 'TimeoutError')
      )
    )
      throw error;
    return;
  }
}

/** The match endpoint ignores country_code. Require explicit documentary evidence when scoped. */
export async function birthYearRecords(
  subject: {
    searchGiven?: string | undefined;
    surnames: string[];
    birthDate?: { year?: number | undefined } | undefined;
  },
  country: string | undefined,
  existing: ReadonlyMap<string, unknown>,
  limit: number,
  signal: AbortSignal,
  optional: AbortSignal,
) {
  const notices = new Set<string>();
  const names = new Map<string, { id: string; surnames: Set<string> }>();
  let truncated = false;
  const given = subject.searchGiven;
  const birthyear = subject.birthDate?.year;
  // A stalled optional request must leave time to return the ordinary search results.
  const supplemental = AbortSignal.any([optional, AbortSignal.timeout(15_000)]);
  if (given && birthyear) {
    const pages = await Promise.all(
      subject.surnames.map((surname) =>
        optionalRead(signal, async () => {
          const name = `${given} ${surname}`.replaceAll('-', ' ');
          const { response } = matchPage.parse(
            await archiveJson('records/match', { name, birthyear, lang: 'nl' }, supplemental),
          );
          return { response, surname };
        }),
      ),
    );
    for (const page of pages) {
      if (!page) {
        notices.add('An Open Archives birth-year lookup was unavailable.');
        continue;
      }
      const { response, surname } = page;
      const docs = response.docs ?? [];
      if (docs.length < response.number_found) {
        truncated = true;
        notices.add(
          `Open Archives supplied ${docs.length} of ${response.number_found} birth-year links.`,
        );
      }
      for (const doc of docs) {
        const url = URL.parse(doc.uri);
        const id = url && archiveLinkKey(url);
        if (!id) {
          notices.add('Open Archives returned an unreadable birth-year link.');
          continue;
        }
        const key = id.toLowerCase();
        if (existing.has(key)) continue;
        const entry = names.get(key) ?? { id, surnames: new Set<string>() };
        entry.surnames.add(surname);
        names.set(key, entry);
      }
    }
  }
  if (names.size > limit) {
    truncated = true;
    notices.add(
      `Read ${limit} of ${names.size} additional birth-year links. Narrow the subject's surnames.`,
    );
  }
  const readLink = async (entry: { id: string; surnames: Set<string> }) => {
    const full = await optionalRead(signal, () => readArchiveRecord(entry.id, supplemental));
    if (!full?.found) {
      notices.add('An additional birth-year record could not be read.');
      return;
    }
    if (country) {
      const recorded =
        recordCountry(full.event?.place) ??
        recordCountry(full.citation?.source_metadata.SourcePlace);
      if (!recorded) notices.add('Omitted birth-year records whose country could not be verified.');
      if (recorded !== country.toUpperCase()) return;
    }
    return { full, surnames: entry.surnames };
  };
  const links = [...names.values()].slice(0, limit);
  const reads: Awaited<ReturnType<typeof readLink>>[] = [];
  while (reads.length < links.length)
    reads.push(
      ...(await Promise.all(
        links.slice(reads.length, reads.length + readsAtOnce).map((entry) => readLink(entry)),
      )),
    );
  return { records: reads.filter((r) => r !== undefined), truncated, notices };
}
