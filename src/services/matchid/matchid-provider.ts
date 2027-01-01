/**
 * @fileoverview Search INSEE deaths through matchID's anonymous search endpoint.
 * @module services/matchid/matchid-provider
 */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, serializationError } from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { datasetDate } from '../genealogy/dataset-date.js';
import { requiredWords } from '../genealogy/name-folding.js';
import { recordedBirthNotice, toRecordPage } from '../genealogy/record-page.js';
import type { GenealogyRecord, RecordProvider, RecordQuery } from '../genealogy/records.js';
import { readPartialDate } from '../genealogy/source-date.js';
import { requestJson } from '../genealogy/upstream.js';

const site = 'https://deces.matchid.io/';
const base = `${site}deces/api/v1/`;
const metadata = `${base}version`;
const publisher = 'INSEE via matchID';
const pacer = createPacer({
  name: 'matchID',
  maxConcurrent: 2,
  minStartGapMs: 500,
  maxQueueDepth: 32,
});
/** The maximum number of matchID hits the API allows callers to page through. */
export const matchIdWindow = 10000;
const sort = JSON.stringify([
  { score: 'desc' },
  { deathDate: 'asc' },
  { birthDate: 'asc' },
  { lastName: 'asc' },
  { firstName: 'asc' },
  { deathLocationCode: 'asc' },
]);
const placeSyntax =
  'city name, department:75 for a department code or country:France for a country';
const placeFields = new Map([
  ['city', 'City'],
  ['country', 'Country'],
  ['department', 'Department'],
]);
const version = z.object({
  lastRecordDate: z
    .string()
    .regex(/^\d{2}\/\d{2}\/\d{4}$/u)
    .transform((raw) => raw.split('/').reverse().join('-'))
    .pipe(z.iso.date()),
});
function asOf(_id: string, signal: AbortSignal) {
  return datasetDate(metadata, (body) => version.safeParse(body).data?.lastRecordDate, signal);
}

const location = z.object({
  city: z.union([z.string(), z.array(z.string())]).nullish(),
  code: z.string().nullish(),
  departmentCode: z.string().nullish(),
  country: z.string().nullish(),
  countryCode: z.string().nullish(),
});
const date = z
  .string()
  .regex(/^\d{8}$/u)
  .transform((raw) => readPartialDate(`${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}`));
const event = z.object({ date: date.nullish(), location: location.nullish() });
const person = z.object({
  id: z.string().min(1),
  name: z.object({ first: z.array(z.string()).nullish(), last: z.string().nullish() }),
  sex: z.string().nullish(),
  birth: event.nullish(),
  death: event.extend({ age: z.number().nullish(), certificateId: z.string().nullish() }),
  source: z.string().nullish(),
});
// A failed backend search can return HTTP 200 and a plausible empty response beside msg.
const envelope = z.object({
  msg: z.never().optional(),
  response: z.object({
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    size: z.number().int().positive(),
    persons: z.array(person),
  }),
});

function place(loc: z.infer<typeof location> | null | undefined) {
  const city = loc?.city;
  const names = Array.isArray(city) ? city.toReversed() : [city];
  return [...new Set([...names, loc?.country].filter(Boolean))].join(', ') || undefined;
}

function locationDetails(loc: z.infer<typeof location>) {
  return Object.fromEntries(
    Object.entries(loc).flatMap(([key, value]) => (value == null ? [] : [[key, value] as const])),
  );
}

function normalize(row: z.infer<typeof person>): GenealogyRecord {
  const { birth, death, name } = row;
  const fullName = [...(name.first ?? []), name.last].filter(Boolean).join(' ');
  const birthplace = place(birth?.location);
  return {
    record_type: 'death',
    persons: fullName ? [{ name: fullName, role: 'decedent' }] : [],
    event_date: death.date ?? undefined,
    event_place: place(death.location),
    details: {
      publisher,
      id: row.id,
      ...(name.first && { given_names: name.first }),
      ...(name.last && { surname: name.last }),
      ...(row.sex && { sex: row.sex }),
      ...(birth?.date && { birth_date: birth.date.raw }),
      ...(birthplace && { birth_place: birthplace }),
      ...(birth?.location && { birth_location: locationDetails(birth.location) }),
      ...(death.location && { death_location: locationDetails(death.location) }),
      ...(death.age != null && { age: death.age }),
      ...(death.certificateId && { certificate_number: death.certificateId }),
      ...(row.source && { source: row.source }),
    },
    url: `${site}id/${encodeURIComponent(row.id)}`,
  };
}

function setPlace(params: URLSearchParams, prefix: 'birth' | 'death', place: string | undefined) {
  if (!place) return;
  const colon = place.indexOf(':');
  const kind = colon < 0 ? 'city' : place.slice(0, colon).trim().toLowerCase();
  const value = place.slice(colon + 1).trim();
  const field = placeFields.get(kind);
  if (!field || !value || (field === 'Department' && !/^(?:\d{2,3}|2[AB])$/iu.test(value))) {
    throw invalidParams(`For a matchID place use a ${placeSyntax}.`, {
      reason: 'unsupported_place',
      field: prefix === 'birth' ? 'birth_place' : 'place',
    });
  }
  requiredWords(value);
  params.set(prefix + field, field === 'Department' ? value.toUpperCase() : value);
}

/** The API accepts only years 1800–2099. Its undated months and days are written 00. */
function setYears(
  params: URLSearchParams,
  key: 'birthDate' | 'deathDate',
  from?: number,
  to?: number,
) {
  if (from === undefined && to === undefined) return;
  const lower = Math.max(1800, from ?? 1800);
  const upper = Math.min(2099, to ?? 2099);
  if (lower > upper)
    throw invalidParams('matchID accepts date filters overlapping 1800–2099.', {
      reason: 'years_outside_coverage',
      field: key === 'birthDate' ? 'birth_year' : 'year',
      year_from: 1800,
      year_to: 2099,
    });
  params.set(key, `00/00/${lower} - 31/12/${upper}`);
}

async function search(input: RecordQuery, signal: AbortSignal) {
  if (input.offset >= matchIdWindow)
    throw invalidParams(
      'matchID exposes the first 10,000 results. Narrow by year and restart at offset 0.',
      { reason: 'page_out_of_range' },
    );
  const url = new URL('search', base);
  const params = url.searchParams;
  params.set('fuzzy', 'false');
  params.set('sort', sort);
  if (input.first_name) params.set('firstName', input.first_name);
  if (input.last_name) params.set('lastName', input.last_name);
  setPlace(params, 'death', input.place);
  setPlace(params, 'birth', input.birth_place);
  setYears(params, 'birthDate', input.birth_year_from, input.birth_year_to);
  setYears(params, 'deathDate', input.year_from, input.year_to);
  /**
   * A partial final page still counts in full against the backend's window. Pick an aligned
   * size only at that edge, so ordinary requests keep the caller's page size.
   */
  const end = Math.min(input.offset + input.limit, matchIdWindow);
  let size = end - input.offset;
  while (Math.ceil(end / size) * size > matchIdWindow) size++;
  params.set('size', String(size));
  const [page, updated] = await Promise.all([
    readPage(input, url, end, size, signal),
    asOf(input.source, signal),
  ]);
  if (updated) page.as_of = updated;
  return page;
}

async function readPage(
  input: RecordQuery,
  url: URL,
  end: number,
  size: number,
  signal: AbortSignal,
) {
  const records: GenealogyRecord[] = [];
  let total: number | undefined;
  for (
    let start = input.offset - (input.offset % size);
    start < Math.min(end, total ?? end);
    start += size
  ) {
    const page = start / size + 1;
    url.searchParams.set('page', String(page));
    const parsed = envelope.safeParse(await requestJson(url, pacer, signal, 'matchID'));
    if (!parsed.success)
      throw serializationError('matchID did not return a valid search page.', {
        reason: 'invalid_response',
        retryable: false,
      });
    const response = parsed.data.response;
    total ??= response.total;
    if (
      response.page !== page ||
      response.size !== size ||
      response.total !== total ||
      response.persons.length !== Math.max(0, Math.min(size, total - start))
    )
      throw serializationError(
        'matchID returned inconsistent pagination. Restart at offset zero.',
        { reason: 'invalid_response', retryable: false },
      );
    records.push(
      ...response.persons.slice(Math.max(0, input.offset - start), end - start).map(normalize),
    );
  }
  if (total === undefined) throw new Error('Missing matchID page.');
  const notices: string[] = [];
  if (input.birth_year_from !== undefined || input.birth_year_to !== undefined)
    notices.push(recordedBirthNotice);
  if (total > matchIdWindow)
    notices.push(
      'matchID exposes only the first 10,000 results. Narrow by year or place for the remainder.',
    );
  return toRecordPage(input, {
    total,
    records,
    positions: { read: records.length, total: Math.min(matchIdWindow, total) },
    notices,
    asOf: undefined,
  });
}

/** Independent live access to the INSEE index, including recent monthly releases. */
export const matchidProvider: RecordProvider = {
  provider: 'matchid',
  sources: [
    {
      descriptor: {
        id: 'fr_insee_deaths',
        country: ['FR'],
        kind: 'death',
        access: 'live',
        publisher,
        url: site,
        metadata_url: metadata,
        year_from: 1970,
        source_rows: 29357141,
        count_date: '2027-01-01',
        filters: [
          'first_name',
          'last_name',
          'year_from',
          'year_to',
          'birth_year_from',
          'birth_year_to',
          'place',
          'birth_place',
        ],
        place_filter: placeSyntax,
        description:
          'INSEE deaths since 1970, including deaths abroad, also indexed in Open Archives (ins). Anonymous matchID searches have a limited quota. The first 10,000 matches are accessible.',
      },
      group: 'death',
      window: 'death',
      pageLimit: 1300,
    },
  ],
  nameSyntax:
    'matchID searches given names and surname separately with fuzzy matching off. A token can match part of a multi-name field. For place and birth_place use a city, department:75 or country:France.',
  asOf,
  search,
};
