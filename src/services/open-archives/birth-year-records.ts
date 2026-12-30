/**
 * @fileoverview Resolve supplemental Open Archives birth-year links through the normal reader.
 * @module services/open-archives/birth-year-records
 */
import { z } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { countryCode, recordLimit } from '../genealogy/search-records.js';
import { archiveLinkKey } from './archive-link-key.js';
import { archiveJson } from './client.js';
import { readArchiveRecord } from './read-record.js';
import { archiveSource, searchArchiveRecords } from './search-records.js';

const matchPage = z.object({
  response: z.object({
    number_found: z.int().nonnegative(),
    docs: z.array(z.object({ uri: z.string(), eventtype: z.unknown().optional() })).optional(),
  }),
});

/** Every caller shares the Open Archives queue, so optional reads take only a few places at a time. */
const readsAtOnce = 3;

interface BirthYearLink {
  event?: string;
  id: string;
  surnames: Set<string>;
}

function recordCountry(place: unknown) {
  if (place && typeof place === 'object' && 'Country' in place && typeof place.Country === 'string')
    return place.Country.trim() || undefined;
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

/** The match endpoint ignores country_code. Only detail or a scoped search can verify it. */
export async function birthYearRecords(
  subject: {
    searchGiven?: string | undefined;
    surnames: string[];
    birthDate?: { year?: number | undefined } | undefined;
  },
  country: string | undefined,
  existing: ReadonlyMap<string, unknown>,
  include: (key: string, event: string | undefined) => boolean,
  limit: number,
  signal: AbortSignal,
  optional: AbortSignal,
) {
  const notices = new Set<string>();
  const names = new Map<string, BirthYearLink>();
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
        const event = typeof doc.eventtype === 'string' ? doc.eventtype : undefined;
        if (event && !include(key, event)) continue;
        const entry = names.get(key) ?? {
          id,
          surnames: new Set<string>(),
          ...(event && { event }),
        };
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
  const readLink = async (entry: BirthYearLink) => {
    const full = await optionalRead(signal, () => readArchiveRecord(entry.id, supplemental));
    if (!full?.found) {
      notices.add('An additional birth-year record could not be read.');
      return;
    }
    if (!include(full.record_id.toLowerCase(), full.event?.type?.value ?? entry.event)) return;
    const recorded =
      recordCountry(full.event?.place) ?? recordCountry(full.citation.source_metadata.SourcePlace);
    if (country && recorded) {
      const code = countryCode(recorded);
      if (!code) notices.add('Omitted birth-year records whose country could not be verified.');
      if (code !== country.toUpperCase()) return;
    }
    return { full, surnames: entry.surnames, recorded };
  };
  const links = [...names.values()].slice(0, limit);
  const reads: Awaited<ReturnType<typeof readLink>>[] = [];
  while (reads.length < links.length)
    reads.push(
      ...(await Promise.all(
        links.slice(reads.length, reads.length + readsAtOnce).map((entry) => readLink(entry)),
      )),
    );
  const records = reads.filter((r) => r !== undefined);
  if (!country || !given || !birthyear) return { records, truncated, notices };

  // One page per unresolved name within the existing deadline. An absent ID proves nothing.
  const missing = new Set(records.flatMap((r) => (r.recorded ? [] : [...r.surnames])));
  const pages = await Promise.all(
    [...missing].map((surname) =>
      optionalRead(signal, () =>
        searchArchiveRecords(
          {
            source: archiveSource.id,
            first_name: given,
            last_name: surname,
            country,
            year_from: birthyear,
            year_to: birthyear,
            offset: 0,
            limit: recordLimit(archiveSource),
          },
          supplemental,
        ),
      ),
    ),
  );
  signal.throwIfAborted();
  const verified = new Set(
    pages.flatMap((page) => page?.records.map((r) => r.record_id?.toLowerCase()) ?? []),
  );
  const scoped = records.filter((r) => r.recorded || verified.has(r.full.record_id.toLowerCase()));
  if (scoped.length !== records.length)
    notices.add('Omitted birth-year records whose country could not be verified.');
  return { records: scoped, truncated, notices };
}
