/** @fileoverview Exercise INSEE searches and cross-archive grouping through the real tools. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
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
afterEach(() => vi.unstubAllGlobals());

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
    size: '1300',
  });
  expect(result).toMatchObject({
    limit: 1300,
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

it('compares the complete recorded surname even when another hit shares a token', async () => {
  const names = [
    { first: ['Valery', 'Rene', 'Marie', 'Georges'], last: 'Giscard D Estaing' },
    { first: ['Valery', 'Rene'], last: 'D Hert' },
  ];
  mockFetch((url) =>
    url.pathname.endsWith('/version')
      ? metadata
      : page(
          url,
          names.map((name, i) => ({ name, id: String(i), death: {} })),
        ),
  );
  const result = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Valéry', last_name: 'Giscard d’Estaing' },
    sources: [source],
  });
  expectParity(result);
  const { matches } = matchRecordsTool.output.parse(result.structuredContent);
  expect(matches?.map((m) => m.comparison.find((field) => field.field === 'name')?.status)).toEqual(
    ['agrees', 'conflicts'],
  );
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
