/** @fileoverview Exercise INSEE searches and cross-archive grouping through the real tools. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { searchRecords } from '../../src/services/genealogy/search-records.js';
import { rateLimitedHint } from '../../src/services/genealogy/upstream.js';
import { expectInvalid, expectParity, mockFetch, resultText, search } from './fixtures.js';

const source = 'fr_insee_deaths';
const pompidou = {
  id: 'uwXdH7exqUaS',
  source: '1974',
  sex: 'M',
  name: { first: ['Georges', 'Jean', 'Raymond'], last: 'Pompidou' },
  birth: {
    date: '19110705',
    location: { city: 'Montboudif', code: '15129', departmentCode: '15', country: 'France' },
  },
  death: {
    date: '19740402',
    age: 62,
    certificateId: '277',
    location: {
      city: ['Paris', 'Paris 4e Arrondissement'],
      code: '75104',
      departmentCode: '75',
      country: 'France',
    },
  },
};
const namesake = {
  id: 'z-wDKkGlb3u2',
  name: { first: ['Georges', 'Charles', 'Tristan'], last: 'Pompidou' },
  death: { date: '20150110', location: { city: 'Toulon' }, certificateId: '75' },
};
const metadata = { lastRecordDate: '30/11/2026' };
function page(url: URL, persons: unknown[], total = persons.length) {
  const size = Number(url.searchParams.get('size'));
  const page = Number(url.searchParams.get('page'));
  return { response: { page, size, total, persons } };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('isolates a date outside the matchID grammar from discovery and comparison of other records', async () => {
  const fetch = mockFetch((url) => {
    if (url.hostname !== 'data.novascotia.ca') throw new Error('Unexpected provider');
    return url.pathname.startsWith('/api/views/') ? { rowsUpdatedAt: 1750000000 } : [];
  });
  const sources = [source, 'ns_acadian_parish'];
  const expected = expect.arrayContaining([
    expect.objectContaining({ source, status: 'skipped', reason: 'years_outside_coverage' }),
    expect.objectContaining({ source: 'ns_acadian_parish', status: 'ok' }),
  ]);
  const discovery = await runToolContract(findPersonTool, {
    sources,
    last_name: 'Prijan',
    birth_year: 1702,
  });
  expectParity(discovery);
  expect(discovery.structuredContent).toMatchObject({ records: expected });
  const match = await runToolContract(matchRecordsTool, {
    sources,
    person: { last_name: 'Prijan', birth_date: '1702' },
  });
  expectParity(match);
  expect(match.structuredContent).toMatchObject({ sources: expected });
  expect(fetch.mock.calls.every(([url]) => url.hostname === 'data.novascotia.ca')).toBe(true);
});

it('reports invalid matchID place syntax per discovery source', async () => {
  const fetch = mockFetch(() => ({}));
  const result = await runToolContract(findPersonTool, {
    sources: [source],
    last_name: 'Martin',
    place: 'department:Paris',
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    records: [{ source, status: 'skipped', reason: 'unsupported_place' }],
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('applies discovery birth and death windows on the live French index', async () => {
  const params: URLSearchParams[] = [];
  mockFetch((url) => {
    if (url.pathname.endsWith('/version')) return metadata;
    params.push(url.searchParams);
    return page(url, [pompidou]);
  });
  const result = await runToolContract(findPersonTool, {
    sources: [source],
    country: 'FR',
    last_name: 'Pompidou',
    birth_year: 1911,
    death_year: 1974,
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({ records: [{ source, status: 'ok', total: 1 }] });
  expect(params[0]?.get('birthDate')).toBe('00/00/1909 - 31/12/1913');
  expect(params[0]?.get('deathDate')).toBe('00/00/1972 - 31/12/1976');
});

it('sends separate locations and inclusive birth and death ranges, preserving city variants and citation', async () => {
  const requests: URL[] = [];
  mockFetch((url) => {
    if (url.pathname.endsWith('/version')) return metadata;
    requests.push(new URL(url));
    return page(url, [pompidou]);
  });
  const result = await search({
    source,
    first_name: 'Georges',
    last_name: 'Pompidou',
    birth_year_from: 1911,
    birth_year_to: 1911,
    year_from: 1974,
    year_to: 1974,
    place: 'Paris',
    birth_place: 'department:15',
    limit: 2500,
  });
  expect(Object.fromEntries(requests[0]?.searchParams ?? [])).toMatchObject({
    firstName: 'Georges',
    lastName: 'Pompidou',
    deathCity: 'Paris',
    birthDepartment: '15',
    birthDate: '00/00/1911 - 31/12/1911',
    deathDate: '00/00/1974 - 31/12/1974',
    fuzzy: 'false',
    size: '1000',
  });
  expect(result).toMatchObject({
    limit: 1000,
    total: 1,
    as_of: '2026-11-30',
    records: [
      {
        persons: [{ name: 'Georges Jean Raymond Pompidou', role: 'decedent' }],
        event_date: { year: 1974, month: 4, day: 2 },
        event_place: 'Paris 4e Arrondissement, Paris, France',
        url: 'https://deces.matchid.io/id/uwXdH7exqUaS',
        details: {
          birth_date: '1911-07-05',
          birth_place: 'Montboudif, France',
          birth_location: { departmentCode: '15' },
          death_location: { code: '75104', city: ['Paris', 'Paris 4e Arrondissement'] },
          certificate_number: '277',
          age: 62,
          id: 'uwXdH7exqUaS',
          source: '1974',
          sex: 'M',
        },
      },
    ],
  });
  await search({
    source,
    last_name: 'Pompidou',
    place: 'department:2a',
    birth_place: 'country:France',
    year_from: 1974,
    birth_year_to: 1911,
  });
  expect(Object.fromEntries(requests[1]?.searchParams ?? [])).toMatchObject({
    deathDepartment: '2A',
    birthCountry: 'France',
    deathDate: '00/00/1974 - 31/12/2099',
    birthDate: '00/00/1800 - 31/12/1911',
  });
});

it('re-slices across one-based pages, including a sparse date, past-end page and final accessible row', async () => {
  const seen: number[] = [];
  mockFetch((url) => {
    if (url.pathname.endsWith('/version')) return metadata;
    const p = Number(url.searchParams.get('page'));
    seen.push(p);
    if (p === 10000) return page(url, [pompidou], 111903);
    if (p === 1) return page(url, [pompidou, namesake], 3);
    if (p === 2)
      return page(url, [{ id: '3', name: { last: 'Pompidou' }, death: { date: '19740000' } }], 3);
    return page(url, [], 3);
  });
  const query = { source, last_name: 'Pompidou', limit: 2 };
  const result = await search({ ...query, offset: 1 });
  expect(seen).toEqual([1, 2]);
  expect(result.records.map((r) => r.details.id)).toEqual(['z-wDKkGlb3u2', '3']);
  expect(result.records[1]?.event_date).toEqual({ raw: '1974-00-00', year: 1974 });
  expect(result.has_more).toBe(false);
  expect((await search({ ...query, offset: 4 })).records).toEqual([]);
  const last = await search({ ...query, limit: 1, offset: 9999 });
  expect(last).toMatchObject({ total: 111903, has_more: false });
  expect(last.next_offset).toBeUndefined();
  expect(last.notices?.join(' ')).toContain('10,000');
});

it('rejects invalid places, dates and inaccessible pages before any I/O', async () => {
  const fetch = mockFetch(() => ({}));
  for (const [values, reason] of [
    [{ birth_place: 'department:Paris' }, 'unsupported_place'],
    [{ place: 'country:' }, 'unsupported_place'],
    [{ offset: 10000 }, 'page_out_of_range'],
    [{ birth_year_to: 1799 }, 'years_outside_coverage'],
  ] as const) {
    expectInvalid(
      await runToolContract(searchRecordsTool, { source, last_name: 'Martin', ...values }),
      'matchID',
      reason,
    );
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('reads only accessible hits when a requested page would cross the result window', async () => {
  const requested: number[] = [];
  mockFetch((url) => {
    if (url.pathname.endsWith('/version')) return metadata;
    const size = Number(url.searchParams.get('size'));
    const end = Number(url.searchParams.get('page')) * size;
    requested.push(end);
    return page(
      url,
      Array.from({ length: size }, (_, i) => ({ ...namesake, id: String(end - size + i) })),
      111903,
    );
  });
  const result = await search({ source, last_name: 'Martin', offset: 9997, limit: 3 });
  expect(requested).toEqual([10000]);
  expect(result.records.map((row) => row.details.id)).toEqual(['9997', '9998', '9999']);
  expect(result.has_more).toBe(false);
});

it('reports a changed total instead of returning a mixed page', async () => {
  mockFetch((url) => {
    if (url.pathname.endsWith('/version')) return metadata;
    return page(url, [pompidou, namesake], url.searchParams.get('page') === '1' ? 4 : 5);
  });
  const result = await runToolContract(searchRecordsTool, {
    source,
    last_name: 'Pompidou',
    offset: 1,
    limit: 2,
  });
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_response' } },
  });
  expect(resultText(result)).toContain('Restart at offset zero');
});

it('distinguishes a true miss from a failed search inside HTTP 200', async () => {
  let failed = false;
  mockFetch((url) =>
    url.pathname.endsWith('/version')
      ? metadata
      : { ...page(url, []), ...(failed && { msg: 'Elasticsearch request failed' }) },
  );
  const query = { source, last_name: 'Martin' };
  expect(await search(query)).toMatchObject({ total: 0, records: [] });
  failed = true;
  const result = await runToolContract(searchRecordsTool, query);
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_response' } },
  });
  expect(resultText(result)).toContain('invalid_response');
});

it('drops partial-token hits on multi-token surnames and still compares full recorded surnames on single-token searches', async () => {
  const multiTokenNames = [
    { first: ['Valery', 'Rene', 'Marie', 'Georges'], last: 'Giscard D Estaing' },
    { first: ['Valery', 'Rene'], last: 'D Hert' },
  ];
  mockFetch((url) =>
    url.pathname.endsWith('/version')
      ? metadata
      : page(
          url,
          multiTokenNames.map((name, i) => ({ name, id: String(i), death: {} })),
        ),
  );
  const multi = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Valéry', last_name: 'Giscard d’Estaing' },
    sources: [source],
  });
  expectParity(multi);
  const { matches: multiMatches } = matchRecordsTool.output.parse(multi.structuredContent);
  expect(
    multiMatches?.map((m) => m.comparison.find((field) => field.field === 'name')?.status),
  ).toEqual(['agrees']);

  const singleTokenNames = [
    { first: ['Yves'], last: 'Goff' },
    { first: ['Yves'], last: 'Le Goff' },
  ];
  mockFetch((url) =>
    url.pathname.endsWith('/version')
      ? metadata
      : page(
          url,
          singleTokenNames.map((name, i) => ({ name, id: String(i), death: {} })),
        ),
  );
  const single = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Yves', last_name: 'Goff' },
    sources: [source],
  });
  expectParity(single);
  const { matches: singleMatches } = matchRecordsTool.output.parse(single.structuredContent);
  expect(
    singleMatches?.map((m) => m.comparison.find((field) => field.field === 'name')?.status),
  ).toEqual(['agrees', 'conflicts']);
});

it('groups the same INSEE death with its ins copy while leaving conflicting certificates, partial dates and namesakes alone', async () => {
  const identifier = '95b114fc-2fab-d300-7f0b-afabaa73e4cb';
  mockFetch((url) => {
    if (url.pathname.endsWith('/version')) return metadata;
    if (url.hostname === 'deces.matchid.io')
      return page(url, [
        pompidou,
        namesake,
        { ...pompidou, id: 'different', death: { ...pompidou.death, certificateId: '278' } },
        { ...pompidou, id: 'partial', death: { ...pompidou.death, date: '19740400' } },
      ]);
    if (url.pathname.endsWith('/search.json'))
      return {
        response: {
          number_found: 1,
          docs: [
            {
              pid: 'Person1',
              archive_code: 'ins',
              identifier,
              personname: 'Georges Jean Raymond Pompidou',
              relationtype: 'Overledene',
              eventtype: 'Overlijden',
              eventdate: { year: 1974, month: 4, day: 2 },
              eventplace: ['Paris'],
              sourcetype: 'BS Overlijden',
            },
          ],
        },
      };
    return {
      Person: [
        {
          '@pid': 'Person1',
          PersonName: {
            PersonNameFirstName: 'Georges Jean Raymond',
            PersonNameLastName: 'Pompidou',
          },
          BirthDate: { Year: '1911', Month: '7', Day: '5' },
        },
      ],
      Event: {
        '@eid': 'Event1',
        EventType: 'Overlijden',
        EventDate: { Year: '1974', Month: '4', Day: '2' },
        EventPlace: {
          Country: 'Frankrijk',
          Place: 'Paris 4e Arrondissement, Paris, Île-de-France',
        },
      },
      RelationEP: [{ PersonKeyRef: 'Person1', EventKeyRef: 'Event1', RelationType: 'Overledene' }],
      Source: {
        SourceType: 'BS Overlijden',
        SourceReference: { InstitutionName: 'INSEE', DocumentNumber: '277' },
      },
    };
  });
  const result = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Georges', last_name: 'Pompidou' },
    sources: [source, 'openarchieven'],
  });
  expectParity(result);
  const { matches } = matchRecordsTool.output.parse(result.structuredContent);
  expect(matches).toHaveLength(4);
  const copies = matches?.flatMap((m) => m.duplicate_records ?? []);
  expect(copies).toHaveLength(2);
  expect(copies).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source,
        document_number: '277',
        url: 'https://deces.matchid.io/id/uwXdH7exqUaS',
      }),
      expect.objectContaining({
        source: 'openarchieven',
        record_id: `ins:${identifier}`,
        document_number: '277',
      }),
    ]),
  );
});

it('keeps single-token surname queries, multi-part given-name tokens, and HTTP 422 validation errors intact', async () => {
  const seen: URLSearchParams[] = [];
  const beregovoy = {
    id: 'jJDpcH6Sv710',
    name: { first: ['Pierre', 'Eugene'], last: 'Beregovoy' },
    death: { date: '19930501', location: { city: 'Paris', country: 'France' } },
  };
  let mode: 'ok' | 'validation422' = 'ok';
  mockFetch((url) => {
    if (url.hostname !== 'deces.matchid.io') throw new Error(`Unexpected host ${url.hostname}`);
    if (url.pathname.endsWith('/version')) return metadata;
    seen.push(new URLSearchParams(url.searchParams));
    if (mode === 'validation422') {
      return Response.json(
        {
          message: 'Validation Failed',
          code: 'VALIDATION_FAILED',
          details: [{ field: 'sort', code: 'INVALID_FIELD' }],
        },
        { status: 422 },
      );
    }
    return page(url, [beregovoy], 1);
  });

  const single = await search({
    source,
    first_name: 'Pierre Jean',
    last_name: 'Bérégovoy',
    limit: 10,
  });
  expect(seen[0]?.get('lastName')).toBe('Bérégovoy');
  expect(seen[0]?.get('firstName')).toBe('Pierre Jean');
  expect(seen[0]?.get('size')).toBe('10');
  expect(single).toMatchObject({ total: 1, has_more: false });
  expect(single.records[0]?.details.surname).toBe('Beregovoy');

  mode = 'validation422';
  const rejected = await runToolContract(searchRecordsTool, {
    source,
    last_name: 'Delacroix',
  });
  expectInvalid(rejected, 'HTTP 422', 'upstream_rejected');
  expect(rejected.structuredContent).toMatchObject({
    error: { data: { status: 422, reason: 'upstream_rejected', retryable: false } },
  });
  expect(seen[1]?.get('lastName')).toBe('Delacroix');
});

it('drops partial-word surname hits and reports exact total 0 when all matchID rows are read from offset 0', async () => {
  let requests = 0;
  const partialRows = [
    {
      id: '0O0O_3kZi71t',
      name: { first: ['Charles', 'Henri'], last: 'De Pelacot' },
      birth: { date: '19050411', location: { city: ['Lyon', 'Lyon 3e Arrondissement'] } },
      death: { date: '19740301', location: { city: 'Boulogne-Billancourt' } },
    },
    {
      id: 'dZTmRNOKuXO7',
      name: { first: ['Charles', 'Edmond'], last: 'De La Chapelle-Bizot' },
      birth: { date: '19050119', location: { city: ['Lyon', 'Lyon 2e Arrondissement'] } },
      death: { date: '19881010', location: { city: ['Paris', 'Paris 16e Arrondissement'] } },
    },
  ];
  mockFetch((url) => {
    if (url.hostname !== 'deces.matchid.io') throw new Error(`Unexpected host ${url.hostname}`);
    if (url.pathname.endsWith('/version')) return metadata;
    requests++;
    return page(url, partialRows, 2);
  });

  const result = await search({
    source,
    first_name: 'Charles',
    last_name: 'De Gaulle',
    birth_place: 'Lyon',
    birth_year_from: 1900,
    birth_year_to: 1905,
  });
  expect(requests).toBe(1);
  expect(result).toMatchObject({ total: 0, records: [], has_more: false });
  expect(result.next_offset).toBeUndefined();
  expect(result.notices?.join(' ')).toContain('No matching entries');
  expect(result.notices?.join(' ')).not.toContain('partial-word');
});

it('filters multi-token surnames across bounded pages by consumed upstream positions within the 10,000-row window', async () => {
  const upstreamTotal = 151318;
  const rows = (start: number, count: number) =>
    Array.from({ length: count }, (_, idx) => {
      const pos = start + idx;
      if (pos < 13) {
        return { id: `gaulle-${pos}`, name: { first: ['Marie'], last: 'Gaulle' }, death: {} };
      }
      if (pos < 30) {
        const last = pos === 14 ? 'De-Gaulle' : pos === 15 ? 'De Gaulle-Anthonioz' : 'De Gaulle';
        return { id: `de-gaulle-${pos}`, name: { first: ['Jean'], last }, death: {} };
      }
      return {
        id: `other-${pos}`,
        name: { first: ['Paul'], last: 'De Leusse De Syon' },
        death: {},
      };
    });

  const fetched: Array<{ page: number; size: number }> = [];
  mockFetch((url) => {
    if (url.hostname !== 'deces.matchid.io') throw new Error(`Unexpected host ${url.hostname}`);
    if (url.pathname.endsWith('/version')) return metadata;
    const p = Number(url.searchParams.get('page'));
    const size = Number(url.searchParams.get('size'));
    fetched.push({ page: p, size });
    const start = (p - 1) * size;
    const count = Math.max(0, Math.min(size, upstreamTotal - start));
    return page(url, rows(start, count), upstreamTotal);
  });

  const page1 = await search({ source, last_name: 'De Gaulle', limit: 10, offset: 0 });
  expect(fetched).toEqual([{ page: 1, size: 100 }]);
  expect(page1.records).toHaveLength(10);
  expect(page1.records.map((r) => r.details.id)).toEqual(
    Array.from({ length: 10 }, (_, i) => `de-gaulle-${13 + i}`),
  );
  expect(page1).toMatchObject({ total: upstreamTotal, has_more: true, next_offset: 23 });
  expect(page1.notices?.join(' ')).toContain('partial-word');
  expect(page1.notices?.join(' ')).toContain('10,000');

  fetched.length = 0;
  const page2 = await search({ source, last_name: 'De Gaulle', limit: 10, offset: 23 });
  expect(fetched).toHaveLength(3);
  expect(page2.records).toHaveLength(7);
  expect(page2.records.map((r) => r.details.id)).toEqual(
    Array.from({ length: 7 }, (_, i) => `de-gaulle-${23 + i}`),
  );
  expect(page2).toMatchObject({ total: upstreamTotal, has_more: true, next_offset: 300 });
  expect(page2.notices?.join(' ')).toContain('partial-word');

  fetched.length = 0;
  const page3 = await search({ source, last_name: 'De Gaulle', limit: 10, offset: 300 });
  expect(fetched).toHaveLength(3);
  expect(page3).toMatchObject({
    total: upstreamTotal,
    records: [],
    has_more: true,
    next_offset: 600,
  });
  expect(page3.notices?.join(' ')).not.toContain('past the last visible match');

  fetched.length = 0;
  const tail = await search({ source, last_name: 'De Gaulle', limit: 10, offset: 9950 });
  expect(fetched).toEqual([{ page: 100, size: 100 }]);
  expect(tail).toMatchObject({ total: upstreamTotal, records: [], has_more: false });
  expect(tail.next_offset).toBeUndefined();
});

it('handles multi-token offset past end and accepts hyphenated, apostrophe, joined, and accented surnames verbatim', async () => {
  const sentLastNames: string[] = [];
  const dataset = [
    { id: 'se-1', name: { first: ['Jeanne'], last: 'Saint Exupery' }, death: {} },
    { id: 'se-2', name: { first: ['Eugene'], last: 'Saint-Exupery' }, death: {} },
    { id: 'se-3', name: { first: ['Gilles'], last: 'De Saint-Exupery' }, death: {} },
    { id: 'se-4', name: { first: ['Paul'], last: 'Saint Martin' }, death: {} },
    { id: 'lh-1', name: { first: ['Jules'], last: 'L Hoste' }, death: {} },
    { id: 'lh-2', name: { first: ['Simone'], last: "L'Hoste" }, death: {} },
    { id: 'lh-3', name: { first: ['Philippe'], last: 'Lhoste' }, death: {} },
    { id: 'lh-4', name: { first: ['Jean'], last: 'Hoste' }, death: {} },
  ];
  mockFetch((url) => {
    if (url.hostname !== 'deces.matchid.io') throw new Error(`Unexpected host ${url.hostname}`);
    if (url.pathname.endsWith('/version')) return metadata;
    const lastName = url.searchParams.get('lastName') ?? '';
    sentLastNames.push(lastName);
    const p = Number(url.searchParams.get('page'));
    const size = Number(url.searchParams.get('size'));
    const start = (p - 1) * size;
    const slice = dataset.slice(start, start + size);
    return page(url, slice, dataset.length);
  });

  const saint = await search({ source, last_name: 'Saint-Exupéry', limit: 10 });
  expect(saint.total).toBe(3);
  expect(saint.records.map((r) => r.details.id)).toEqual(['se-1', 'se-2', 'se-3']);
  expect(saint.notices?.join(' ')).not.toContain('partial-word');

  const lhoste = await search({ source, last_name: "L'Hoste", limit: 10 });
  expect(lhoste.total).toBe(3);
  expect(lhoste.records.map((r) => r.details.id)).toEqual(['lh-1', 'lh-2', 'lh-3']);

  const pastEnd = await search({ source, last_name: "L'Hoste", offset: 50, limit: 10 });
  expect(pastEnd).toMatchObject({ total: dataset.length, records: [], has_more: false });
  expect(pastEnd.notices?.join(' ')).toContain('Offset is past the last visible match');

  expect(sentLastNames).toEqual(['Saint-Exupéry', "L'Hoste", "L'Hoste"]);
});

it('caps fr_insee_deaths pageLimit at 1000 with score/deathDate sort and filters Yves Le Goff across 1,088 rows in 2 requests', async () => {
  const allRows = [
    ...Array.from({ length: 41 }, (_, i) => ({
      id: `legoff-${i}`,
      name: { first: ['Yves'], last: 'Le Goff' },
      birth: { date: '19210510' },
      death: { date: `197201${String((i % 28) + 1).padStart(2, '0')}` },
    })),
    {
      id: 'goff-41',
      name: { first: ['Yves'], last: 'Goff' },
      birth: { date: '19210301' },
      death: { date: '20010602' },
    },
    ...Array.from({ length: 1046 }, (_, i) => ({
      id: `lefloch-${i}`,
      name: { first: ['Yves'], last: 'Le Floch' },
      birth: { date: '19210704' },
      death: { date: '19800101' },
    })),
  ];
  const calls: Array<{ page: number; size: number; sort: string | null }> = [];
  mockFetch((url) => {
    if (url.hostname !== 'deces.matchid.io') throw new Error(`Unexpected host ${url.hostname}`);
    if (url.pathname.endsWith('/version')) return metadata;
    const p = Number(url.searchParams.get('page'));
    const size = Number(url.searchParams.get('size'));
    calls.push({ page: p, size, sort: url.searchParams.get('sort') });
    const start = (p - 1) * size;
    return page(url, allRows.slice(start, start + size), allRows.length);
  });

  const matched = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Yves', last_name: 'Le Goff', birth_date: '1921' },
    sources: [source],
  });
  expectParity(matched);
  const parsed = matchRecordsTool.output.parse(matched.structuredContent);
  expect(calls).toEqual([
    { page: 1, size: 1000, sort: JSON.stringify([{ score: 'desc' }, { deathDate: 'asc' }]) },
    { page: 2, size: 1000, sort: JSON.stringify([{ score: 'desc' }, { deathDate: 'asc' }]) },
  ]);
  expect(parsed.sources).toEqual([
    expect.objectContaining({ source, status: 'ok', total: 41, compared: 41 }),
  ]);
  expect(parsed.matches?.length).toBeGreaterThan(0);
  expect(parsed.matches?.every((m) => m.person_name === 'Yves Le Goff')).toBe(true);
});

it('maps matchID HTTP 422 anonymous quota exhaustion to rate_limited while bounding error-body reads', async () => {
  const quotaMessage =
    'No token provided and temporary anonymous usage expired, please register with email or wait 24 hours';
  let quotaCalls = 0;
  mockFetch((url) => {
    if (url.hostname !== 'deces.matchid.io') throw new Error(`Unexpected host ${url.hostname}`);
    if (url.pathname.endsWith('/version')) return metadata;
    quotaCalls++;
    return Response.json({ message: quotaMessage }, { status: 422 });
  });

  const quotaResult = await runToolContract(searchRecordsTool, {
    source,
    last_name: 'Pompidou',
  });
  expect(quotaCalls).toBe(1);
  expect(quotaResult).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.RateLimited,
        data: {
          status: 422,
          reason: 'rate_limited',
          retryable: true,
          retryAfter: 86400,
          recovery: { hint: rateLimitedHint },
        },
      },
    },
  });
  expect(resultText(quotaResult)).toContain('rate_limited');
  expect(resultText(quotaResult)).toContain(rateLimitedHint);
  expect(resultText(quotaResult)).not.toContain('please register with email');

  const discovery = await runToolContract(findPersonTool, {
    sources: [source],
    last_name: 'Pompidou',
  });
  expectParity(discovery);
  expect(discovery.structuredContent).toMatchObject({
    records: [{ source, status: 'unavailable', reason: 'rate_limited' }],
  });

  // Non-JSON and oversized 422 bodies remain upstream_rejected (retryable: false).
  mockFetch((url) => {
    if (url.hostname !== 'deces.matchid.io') throw new Error(`Unexpected host ${url.hostname}`);
    if (url.pathname.endsWith('/version')) return metadata;
    return new Response('<html>422 Unprocessable Entity</html>', {
      status: 422,
      headers: { 'content-type': 'text/html' },
    });
  });
  const nonJson = await runToolContract(searchRecordsTool, { source, last_name: 'Pompidou' });
  expectInvalid(nonJson, 'HTTP 422', 'upstream_rejected');
  expect(nonJson.structuredContent).toMatchObject({
    error: { data: { status: 422, reason: 'upstream_rejected', retryable: false } },
  });

  mockFetch((url) => {
    if (url.hostname !== 'deces.matchid.io') throw new Error(`Unexpected host ${url.hostname}`);
    if (url.pathname.endsWith('/version')) return metadata;
    return new Response(
      JSON.stringify({ message: `${'x'.repeat(16_000)} temporary anonymous usage expired` }),
      { status: 422, headers: { 'content-type': 'application/json' } },
    );
  });
  const oversized = await runToolContract(searchRecordsTool, { source, last_name: 'Pompidou' });
  expectInvalid(oversized, 'HTTP 422', 'upstream_rejected');
});

it('retries a 422 quota reply without a wait duration, bounds stalled 422 bodies to 2s, and honors caller abort', async () => {
  // Run caller-abort first on real timers before fake-timer cases advance an isolated pacer clock.
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  mockFetch((url) => {
    if (url.hostname !== 'deces.matchid.io') throw new Error(`Unexpected host ${url.hostname}`);
    if (url.pathname.endsWith('/version')) return metadata;
    markStarted();
    return new Response(new ReadableStream({ start() {} }), {
      status: 422,
      headers: { 'content-type': 'application/json' },
    });
  });
  const controller = new AbortController();
  const aborted = searchRecords(
    { source, last_name: 'Pompidou', limit: 10, offset: 0 },
    controller.signal,
  );
  await started;
  const reason = new DOMException('Cancelled by caller', 'AbortError');
  controller.abort(reason);
  await expect(aborted).rejects.toBe(reason);

  // Isolate fake-timer tests on a fresh module graph so advancing timers cannot skew the shared pacer.
  vi.resetModules();
  vi.useFakeTimers();
  const { searchRecordsTool: isolatedTool } = await import(
    '../../src/mcp-server/tools/definitions/search-records.tool.js'
  );
  let retryCalls = 0;
  mockFetch((url) => {
    if (url.hostname !== 'deces.matchid.io') throw new Error(`Unexpected host ${url.hostname}`);
    if (url.pathname.endsWith('/version')) return metadata;
    retryCalls++;
    return Response.json({ message: 'Temporary anonymous usage expired' }, { status: 422 });
  });
  const retryPending = runToolContract(isolatedTool, { source, last_name: 'Pompidou' });
  await vi.advanceTimersByTimeAsync(10_000);
  const retried = await retryPending;
  expect(retryCalls).toBe(3);
  expect(retried).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'rate_limited', retryable: true, recovery: { hint: rateLimitedHint } },
      },
    },
  });

  // Stalled 422 body hits the 2-second error-body timeout and falls back to upstream_rejected.
  mockFetch((url) => {
    if (url.hostname !== 'deces.matchid.io') throw new Error(`Unexpected host ${url.hostname}`);
    if (url.pathname.endsWith('/version')) return metadata;
    return new Response(new ReadableStream({ start() {} }), {
      status: 422,
      headers: { 'content-type': 'application/json' },
    });
  });
  const stalledPending = runToolContract(isolatedTool, { source, last_name: 'Pompidou' });
  await vi.advanceTimersByTimeAsync(3_000);
  const stalled = await stalledPending;
  expectInvalid(stalled, 'HTTP 422', 'upstream_rejected');
  expect(stalled.structuredContent).toMatchObject({
    error: { data: { status: 422, reason: 'upstream_rejected', retryable: false } },
  });
});
