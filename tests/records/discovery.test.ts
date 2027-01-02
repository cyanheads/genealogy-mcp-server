/** @fileoverview Federated filtering, partial availability and reference coverage. */
import { JsonRpcErrorCode, timeout } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import { searchProfilesTool } from '../../src/mcp-server/tools/definitions/search-profiles.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { recordSource, recordSources } from '../../src/services/genealogy/search-records.js';
import * as mirror from '../../src/services/mirror/mirror-service.js';
import { expectInvalid, expectParity, mockFetch, resultText } from './fixtures.js';

beforeEach(() => {
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'false');
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('fans out only to covered sources and keeps profile evidence independent of an unavailable archive', async () => {
  const fetch = mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com') {
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        action: 'searchPerson',
        FirstName: 'Ada',
        LastName: 'Fixture',
        BirthLocation: 'Sample',
        BirthDate: '1820',
        DeathDate: '1890',
        dateSpread: '2',
        start: '0',
        limit: '10',
      });
      return [
        {
          status: 0,
          start: 0,
          limit: 10,
          total: 1,
          matches: [{ Id: 17, Name: 'Fixture-17', FirstName: 'Ada', IsLiving: 0, Privacy: 60 }],
        },
      ];
    }
    expect(url.origin + url.pathname).toBe('https://api.openarchieven.nl/1.1/records/search.json');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      name: 'Ada Fixture 1818-1892',
      eventplace: 'Sample',
      country_code: 'nl',
      number_show: '10',
      start: '0',
    });
    return { error_code: 52 };
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    last_name: 'Fixture',
    birth_year: 1820,
    death_year: 1890,
    country: 'nl',
    place: 'Sample',
    limit: 10,
  });
  expectParity(result);
  const data = findPersonTool.output.parse(result.structuredContent);
  expect(data.profiles).toMatchObject({
    source: 'wikitree',
    status: 'ok',
    rows: [{ id: 17 }],
    applied_filters: { date_spread_years: 2 },
  });
  expect(data.records.find((entry) => entry.source === 'openarchieven')).toEqual({
    source: 'openarchieven',
    status: 'unavailable',
    reason: 'upstream_unavailable',
  });
  expect(data.records.map((row) => row.source)).toEqual(['openarchieven']);
  expect(data.notices).toEqual([
    `${recordSources.length - 1} sources outside NL were not searched.`,
  ]);
  expect(result.structuredContent).not.toHaveProperty('coverage');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('searches every source for five matches by default and continues each at its own next_offset', async () => {
  vi.useFakeTimers();
  const deaths = Array.from({ length: 7 }, (_, i) => ({
    first_name: 'Ada',
    year: String(1940 + i),
  }));
  const fetch = mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com') {
      expect(url.searchParams.get('limit')).toBe('5');
      return [{ status: 0, start: 0, limit: 5, total: 0, matches: [] }];
    }
    if (url.origin === 'https://api.openarchieven.nl') {
      expect(url.searchParams.get('number_show')).toBe('5');
      return { response: { number_found: 0, docs: [] } };
    }
    if (!url.searchParams.has('$offset')) {
      return [{ matches: url.pathname.includes('797j-9xvg') ? String(deaths.length) : '0' }];
    }
    expect(url.searchParams.get('$limit')).toBe('5');
    const offset = Number(url.searchParams.get('$offset'));
    return url.pathname.includes('797j-9xvg')
      ? deaths.slice(offset, offset + Number(url.searchParams.get('$limit')))
      : [];
  });
  const pending = runToolContract(findPersonTool, { first_name: 'Ada' });
  await vi.runAllTimersAsync();
  const result = await pending;
  expectParity(result);
  const data = findPersonTool.output.parse(result.structuredContent);
  expect(data.query).toEqual({ first_name: 'Ada', limit: 5 });
  expect(data.profiles).toMatchObject({ status: 'ok', applied_filters: { limit: 5 } });
  const nyc = data.records.find(({ source }) => source === 'nyc_deaths');
  expect(nyc).toMatchObject({
    status: 'ok',
    total: 7,
    has_more: true,
    next_offset: 5,
    applied_filters: { limit: 5, offset: 0 },
  });
  expect(nyc?.rows).toHaveLength(5);
  for (const outcome of data.records.filter(({ status }) => status === 'ok'))
    expect(outcome.applied_filters).toMatchObject({ limit: 5 });
  expect(data.records.filter(({ status }) => status === 'ok').length).toBeGreaterThan(1);
  expect(data.has_more).toBe(true);
  expect(result.structuredContent).not.toHaveProperty('notices');
  expect(result.structuredContent).not.toHaveProperty('coverage');
  expect(resultText(result)).not.toContain('"coverage"');
  expect(fetch.mock.calls.some(([url]) => url.origin === 'https://api.openarchieven.nl')).toBe(
    true,
  );
});

it('caps limit at ten with a request notice and rejects a zero limit before I/O', async () => {
  const fetch = mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com') {
      expect(url.searchParams.get('limit')).toBe('10');
      return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
    }
    expect(url.searchParams.get('number_show')).toBe('10');
    return { response: { number_found: 0, docs: [] } };
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    country: 'NL',
    limit: 25,
  });
  expectParity(result);
  const data = findPersonTool.output.parse(result.structuredContent);
  expect(data.notices).toEqual([
    `${recordSources.length - 1} sources outside NL were not searched.`,
    'The requested limit was capped at 10 matches per source.',
  ]);
  expect(data.query).toMatchObject({ limit: 25 });
  expect(data.profiles.applied_filters).toMatchObject({ limit: 10 });
  expect(data.records.find(({ source }) => source === 'openarchieven')).toMatchObject({
    status: 'ok',
    applied_filters: { limit: 10 },
  });
  expect(data.has_more).toBe(false);
  expect(resultText(result)).toContain('capped at 10 matches per source');
  expect(fetch).toHaveBeenCalledTimes(2);
  const zero = await runToolContract(findPersonTool, { first_name: 'Ada', limit: 0 });
  expectInvalid(zero, 'limit');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('continues WikiTree at its upstream position, past withheld profiles, without re-reading rows', async () => {
  const withheld = new Set([2, 5, 9]);
  const slots = Array.from({ length: 15 }, (_, i) => ({
    Id: i + 1,
    Name: `Fixture-${i + 1}`,
    IsLiving: withheld.has(i + 1) ? 1 : 0,
    Privacy: 60,
  }));
  const fetch = mockFetch((url) => {
    expect(url.origin).toBe('https://api.wikitree.com');
    const start = Number(url.searchParams.get('start'));
    const limit = Number(url.searchParams.get('limit'));
    return [
      { status: 0, start, limit, total: slots.length, matches: slots.slice(start, start + limit) },
    ];
  });
  const result = await runToolContract(findPersonTool, { last_name: 'Fixture', country: 'XX' });
  expectParity(result);
  const { profiles } = findPersonTool.output.parse(result.structuredContent);
  expect(profiles.rows?.map(({ id }) => id)).toEqual([1, 3, 4, 6, 7]);
  // Seven upstream positions were read for five visible rows.
  expect(profiles).toMatchObject({ status: 'ok', has_more: true, next_offset: 7 });
  const filters = JSON.parse(JSON.stringify(profiles.applied_filters));
  const seen = profiles.rows?.map(({ id }) => id) ?? [];
  let offset: number | undefined = profiles.next_offset;
  const pages: number[][] = [];
  while (offset !== undefined) {
    const next = await runToolContract(searchProfilesTool, { ...filters, offset });
    expectParity(next);
    const page = searchProfilesTool.output.parse(next.structuredContent);
    pages.push(page.profiles.map(({ id }) => id));
    offset = page.next_offset;
  }
  expect(pages).toEqual([
    [8, 10, 11, 12, 13],
    [14, 15],
  ]);
  const all = [...seen, ...pages.flat()];
  expect(new Set(all).size).toBe(all.length);
  expect(all).toEqual(slots.filter(({ Id }) => !withheld.has(Id)).map(({ Id }) => Id));
  // Continuing at rows.length instead re-reads the last two rows of the first page.
  const rowsLength = await runToolContract(searchProfilesTool, { ...filters, offset: seen.length });
  expect(
    searchProfilesTool.output
      .parse(rowsLength.structuredContent)
      .profiles.map(({ id }) => id)
      .slice(0, 2),
  ).toEqual([6, 7]);
  expect(fetch.mock.calls.every(([url]) => url.origin === 'https://api.wikitree.com')).toBe(true);
});

it('continues a record index from its outcome with the applied filters and next_offset', async () => {
  const docs = Array.from({ length: 12 }, (_, i) => ({
    archive_code: 'abc',
    identifier: `fixture-${i + 1}`,
    personname: 'Ada Fixture',
  }));
  mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 5, total: 0, matches: [] }];
    const start = Number(url.searchParams.get('start'));
    const size = Number(url.searchParams.get('number_show'));
    return { response: { number_found: docs.length, docs: docs.slice(start, start + size) } };
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    last_name: 'Fixture',
    country: 'NL',
  });
  expectParity(result);
  const archive = findPersonTool.output
    .parse(result.structuredContent)
    .records.find(({ source }) => source === 'openarchieven');
  expect(archive).toMatchObject({ status: 'ok', has_more: true, next_offset: 5 });
  const filters = JSON.parse(JSON.stringify(archive?.applied_filters));
  const ids = [archive?.rows?.map((row) => row.record_id)];
  let offset: number | undefined = archive?.next_offset;
  while (offset !== undefined) {
    const next = await runToolContract(searchRecordsTool, { ...filters, offset });
    expectParity(next);
    const page = searchRecordsTool.output.parse(next.structuredContent);
    ids.push(page.records.map(({ record_id }) => record_id));
    offset = page.next_offset;
  }
  expect(ids).toEqual([
    ['abc:fixture-1', 'abc:fixture-2', 'abc:fixture-3', 'abc:fixture-4', 'abc:fixture-5'],
    ['abc:fixture-6', 'abc:fixture-7', 'abc:fixture-8', 'abc:fixture-9', 'abc:fixture-10'],
    ['abc:fixture-11', 'abc:fixture-12'],
  ]);
});

it.each([
  [{ birth_year: 1856 }, { year_from: 1854 }, '1854-9999'],
  [{ death_year: 1882 }, { year_to: 1884 }, '0001-1884'],
  [{ birth_year: 1856, death_year: 1882 }, { year_from: 1854, year_to: 1884 }, '1854-1884'],
  [{ birth_year: 1, death_year: 9999 }, { year_from: 1, year_to: 9999 }, '0001-9999'],
  [{}, {}, ''],
] as const)('sends effective Open Archives bounds for %o', async (years, bounds, range) => {
  const fetch = mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
    expect(url.origin).toBe('https://api.openarchieven.nl');
    expect(url.searchParams.get('name')).toBe(range ? `Ada Fixture ${range}` : 'Ada Fixture');
    return { response: { number_found: 0, docs: [] } };
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    last_name: 'Fixture',
    country: 'NL',
    limit: 10,
    ...years,
  });
  expectParity(result);
  const archive = findPersonTool.output
    .parse(result.structuredContent)
    .records.find(({ source }) => source === 'openarchieven');
  expect(JSON.parse(JSON.stringify(archive?.applied_filters))).toEqual({
    source: 'openarchieven',
    first_name: 'Ada',
    last_name: 'Fixture',
    country: 'NL',
    limit: 10,
    offset: 0,
    ...bounds,
  });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('attributes empty WikiTree result advice to the tool that accepts the filter', async () => {
  const fetch = mockFetch(() => [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }]);
  const input = { last_name: 'Fixture', birth_year: 1856, place: 'Example', country: 'XX' };
  const result = await runToolContract(findPersonTool, input);
  expectParity(result);
  const { profiles } = findPersonTool.output.parse(result.structuredContent);
  expect(profiles.notices).toContain(
    'Use genealogy_search_profiles with a larger date_spread_years to widen date matching.',
  );
  expect(profiles.notices).toContain('Remove a location filter to include alternate place names.');
  expect(profiles.notices).toContain(
    'Country scopes the record indexes. WikiTree profiles are searched worldwide.',
  );
  expect(resultText(result)).not.toContain('Set last_name_match to all');
  const profileOnlyFilter = { ...input, date_spread_years: 4 };
  const invalid = await runToolContract(findPersonTool, profileOnlyFilter);
  expectInvalid(invalid, 'Unrecognized key', 'invalid_arguments');
  expect(invalid.structuredContent).toMatchObject({
    error: {
      data: { recovery: { hint: expect.stringContaining('Unknown key date_spread_years') } },
    },
  });
  expect(resultText(invalid)).toContain('Unknown key date_spread_years');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('skips WikiTree when it refuses the birth year and still returns the record sources', async () => {
  const fetch = mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com') {
      expect(url.searchParams.get('BirthDate')).toBe('1950');
      return [
        {
          status:
            'Birth dates after 1940 can only be searched within the Watchlists of logged-in members.',
        },
      ];
    }
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'John',
    last_name: 'Fixture',
    birth_year: 1950,
    country: 'US',
  });
  expectParity(result);
  const data = findPersonTool.output.parse(result.structuredContent);
  expect(data.profiles).toEqual({
    source: 'wikitree',
    status: 'skipped',
    reason: 'birth_date_restricted',
    notices: [
      'WikiTree searches birth years before 1940 only. Search it with genealogy_search_profiles without birth_date, narrowing by death_date or birth_location.',
    ],
  });
  expect(data.records.find(({ source }) => source === 'va_gravesites')).toMatchObject({
    status: 'ok',
  });
  expect(fetch.mock.calls.some(([url]) => url.origin === 'https://data.va.gov')).toBe(true);
  expect(
    fetch.mock.calls.filter(([url]) => url.origin === 'https://api.wikitree.com'),
  ).toHaveLength(1);
});

it.each([
  [{ death_year: 2010 }, { DeathDate: '2010' }],
  [{ place: 'Example County' }, { BirthLocation: 'Example County' }],
] as const)(
  'searches WikiTree without a refused birth year when %o can still narrow it',
  async (narrowing, sent) => {
    const wikiTree: URLSearchParams[] = [];
    mockFetch((url) => {
      if (url.origin !== 'https://api.wikitree.com')
        return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
      wikiTree.push(url.searchParams);
      if (url.searchParams.has('BirthDate'))
        return [
          {
            status:
              'Birth dates after 1940 can only be searched within the Watchlists of logged-in members.',
          },
        ];
      return [
        {
          status: 0,
          start: 0,
          limit: 5,
          total: 9,
          matches: [1, 2, 3, 4, 5].map((id) => ({
            Id: id,
            Name: `Fixture-${id}`,
            FirstName: 'John',
            LastNameAtBirth: 'Fixture',
            IsLiving: 0,
            DeathDate: '2010-01-01',
            Privacy: 60,
          })),
        },
      ];
    });
    const result = await runToolContract(findPersonTool, {
      first_name: 'John',
      last_name: 'Fixture',
      birth_year: 1950,
      country: 'US',
      ...narrowing,
    });
    expectParity(result);
    const { profiles } = findPersonTool.output.parse(result.structuredContent);
    expect(wikiTree.map((query) => query.get('BirthDate'))).toEqual(['1950', null]);
    expect(Object.fromEntries(wikiTree[1] ?? [])).toMatchObject(sent);
    expect(profiles).toMatchObject({
      source: 'wikitree',
      status: 'ok',
      has_more: true,
      next_offset: 5,
    });
    expect(profiles.rows).toHaveLength(5);
    expect(profiles.applied_filters).not.toHaveProperty('birth_date');
    expect(profiles.notices?.[0]).toBe(
      'WikiTree searches birth years from 1940 on only for logged-in members, so it was searched without birth_year.',
    );
    expect(resultText(result)).toContain('searched without birth_year');
  },
);

it.each<[string, () => Response, string]>([
  ['rejects the request', () => new Response('Rejected', { status: 403 }), 'upstream_rejected'],
  ['answers with a web page', () => new Response('<html></html>'), 'invalid_response'],
  ['changes its layout', () => Response.json([{ profiles: [] }]), 'invalid_response'],
])('keeps the record sources when WikiTree %s', async (_case, reply, reason) => {
  mockFetch((url) =>
    url.origin === 'https://api.wikitree.com'
      ? reply()
      : { response: { number_found: 0, docs: [] } },
  );
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    last_name: 'Fixture',
    country: 'NL',
  });
  expectParity(result);
  const { profiles, records } = findPersonTool.output.parse(result.structuredContent);
  expect(profiles).toMatchObject({ source: 'wikitree', status: 'unavailable', reason });
  expect(records.find((entry) => entry.source === 'openarchieven')).toMatchObject({ status: 'ok' });
});

it('stops the record searches still running when WikiTree refuses the name', async () => {
  let recordSignal: AbortSignal | undefined;
  let recordStarted = () => {};
  const started = new Promise<void>((resolve) => {
    recordStarted = resolve;
  });
  vi.stubGlobal('fetch', (url: URL, options: RequestInit) => {
    if (url.origin === 'https://api.wikitree.com')
      return started.then(() =>
        Response.json([{ status: 'You must provide something to search with.' }]),
      );
    recordSignal = options.signal ?? undefined;
    recordStarted();
    return new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
        once: true,
      });
    });
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    last_name: 'Fixture',
    country: 'NL',
  });
  expect(result).toMatchObject({
    isError: true,
    structuredContent: { error: { data: { reason: 'search_name_required' } } },
  });
  expect(recordSignal?.aborted).toBe(true);
});

it('reports a record source whose own deadline expired as unavailable instead of failing the search', async () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 48_000
      ? AbortSignal.abort(new DOMException('The operation timed out.', 'TimeoutError'))
      : timeout(ms),
  );
  mockFetch((url) => {
    expect(url.origin).toBe('https://api.wikitree.com');
    return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    last_name: 'Fixture',
    country: 'nl',
  });
  expectParity(result);
  const data = findPersonTool.output.parse(result.structuredContent);
  expect(data.profiles).toMatchObject({ source: 'wikitree', status: 'ok' });
  expect(data.records.find((entry) => entry.source === 'openarchieven')).toEqual({
    source: 'openarchieven',
    status: 'unavailable',
    reason: 'upstream_timeout',
  });
});

it('rejects invalid discovery arguments before I/O', async () => {
  const fetch = mockFetch(() => []);
  expectInvalid(await runToolContract(findPersonTool, { first_name: ' ' }), 'at least one');
  expectInvalid(
    await runToolContract(findPersonTool, {
      first_name: 'Ada',
      birth_year: 1910,
      death_year: 1890,
    }),
    'no later',
  );
  const invalid = await runToolContract(findPersonTool, { first_name: 'Ada', country: 'USA' });
  expectInvalid(invalid, 'country');
  expect(fetch).not.toHaveBeenCalled();
});

it('leaves the marriage and divorce lower bounds open when only a death year is supplied', async () => {
  const fetch = mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const result = await runToolContract(findPersonTool, {
    last_name: 'Fixture',
    country: 'US',
    death_year: 1920,
  });
  expectParity(result);
  const { records } = findPersonTool.output.parse(result.structuredContent);
  for (const source of ['nyc_marriages', 'ct_marriages', 'ct_divorces']) {
    const outcome = records.find((entry) => entry.source === source);
    expect(outcome).toMatchObject({ status: 'ok', applied_filters: { year_to: 1920 } });
    expect(outcome?.applied_filters?.year_from).toBeUndefined();
  }
  for (const dataset of ['j62e-7maa', 'fy7b-hj53', 'nec2-j5qx']) {
    const calls = fetch.mock.calls.filter(
      ([url]) => url.pathname.startsWith('/resource/') && url.pathname.includes(dataset),
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const [url] of calls)
      expect(url.searchParams.get('$where')).toContain("between '0001' and '1920'");
  }
});

it('widens approximate event years before testing source coverage and echoes effective years', async () => {
  const fetch = mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
    if (url.pathname.includes('797j-9xvg')) {
      expect(url.searchParams.get('$where')).toContain('year between 1947 and 1948');
      if (url.searchParams.has('$offset')) return [{ first_name: 'Ada', year: '1948' }];
      return [{ matches: '1' }];
    }
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    country: 'US',
    birth_year: 1910,
    death_year: 1949,
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    records: expect.arrayContaining([
      expect.objectContaining({
        source: 'nyc_births',
        status: 'ok',
        applied_filters: expect.objectContaining({ year_from: 1908, year_to: 1909 }),
      }),
      expect.objectContaining({
        source: 'nyc_deaths',
        status: 'ok',
        applied_filters: expect.objectContaining({ year_from: 1947, year_to: 1948 }),
        rows: [
          expect.objectContaining({
            record_type: 'death',
            event_date: expect.objectContaining({ raw: '1948', year: 1948 }),
          }),
        ],
      }),
    ]),
  });
  expect(fetch.mock.calls.some(([url]) => url.pathname.includes('797j-9xvg'))).toBe(true);
});

it('skips unsupported NYC places without suppressing other discovery providers', async () => {
  const fetch = mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    expect(url.origin).not.toBe('https://data.cityofnewyork.us');
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    country: 'US',
    birth_year: 1900,
    death_year: 1921,
    place: 'Albany',
  });
  expectParity(result);
  const data = findPersonTool.output.parse(result.structuredContent);
  expect(data.profiles.status).toBe('ok');
  for (const source of ['nyc_births', 'nyc_deaths', 'nyc_marriages'])
    expect(data.records).toContainEqual({ source, status: 'skipped', reason: 'unsupported_place' });
  expect(data.records).toContainEqual(
    expect.objectContaining({
      source: 'ct_deaths',
      status: 'ok',
      applied_filters: expect.objectContaining({ place: 'Albany' }),
    }),
  );
  expect(fetch.mock.calls.some(([url]) => url.origin === 'https://data.ct.gov')).toBe(true);
});

it('searches all five NYC boroughs for New York / NYC in find_person and applies other-life-year and birth-year bounds', async () => {
  const fetch = mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const nyc = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    country: 'US',
    birth_year: 1900,
    death_year: 1921,
    place: 'New York',
  });
  expectParity(nyc);
  const nycData = findPersonTool.output.parse(nyc.structuredContent);
  for (const source of ['nyc_births', 'nyc_deaths', 'nyc_marriages']) {
    const entry = nycData.records.find((r) => r.source === source);
    expect(entry).toMatchObject({
      status: 'ok',
      notices: expect.arrayContaining([
        'New York City covers all five boroughs, so the search ran without a borough filter.',
      ]),
    });
    expect(entry?.applied_filters?.place).toBeUndefined();
  }
  expect(nycData.records.find((r) => r.source === 'va_gravesites')).toMatchObject({
    status: 'ok',
    applied_filters: {
      birth_year_from: 1898,
      birth_year_to: 1902,
      year_from: 1919,
      year_to: 1923,
    },
  });

  // #31: birth_year alone bounds death/burial year_from = birth_year - 2 and skips earlier death indexes.
  const birthOnly = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    country: 'US',
    birth_year: 1960,
  });
  expectParity(birthOnly);
  const birthData = findPersonTool.output.parse(birthOnly.structuredContent);
  expect(birthData.records.find((r) => r.source === 'nyc_deaths')).toEqual({
    source: 'nyc_deaths',
    status: 'skipped',
    reason: 'years_outside_coverage',
  });
  expect(birthData.records.find((r) => r.source === 'ct_deaths')).toMatchObject({
    status: 'ok',
    applied_filters: { year_from: 1958 },
  });
  expect(birthData.records.find((r) => r.source === 'va_gravesites')).toMatchObject({
    status: 'ok',
    applied_filters: { year_from: 1958, birth_year_from: 1958, birth_year_to: 1962 },
  });

  // #31: death_year alone bounds birth year_to = death_year + 2, skipping later indexes and bounding covered ones.
  const deathOnly = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    country: 'US',
    death_year: 1840,
  });
  expectParity(deathOnly);
  const deathData = findPersonTool.output.parse(deathOnly.structuredContent);
  expect(deathData.records.find((r) => r.source === 'nyc_births')).toEqual({
    source: 'nyc_births',
    status: 'skipped',
    reason: 'years_outside_coverage',
  });
  const deathCovered = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    country: 'US',
    death_year: 1900,
  });
  expectParity(deathCovered);
  const deathCoveredData = findPersonTool.output.parse(deathCovered.structuredContent);
  const nycBirthsCovered = deathCoveredData.records.find((r) => r.source === 'nyc_births');
  expect(nycBirthsCovered).toMatchObject({
    status: 'ok',
    applied_filters: { year_to: 1902 },
  });
  expect(nycBirthsCovered?.applied_filters?.year_from).toBeUndefined();
  expect(fetch).toHaveBeenCalled();
});

it('degrades WikiTree to rate_limited on HTTP 200 Limit exceeded. while returning record sources', async () => {
  mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com') return [{ status: 'Limit exceeded.' }];
    if (url.origin === 'https://api.openarchieven.nl')
      return { response: { number_found: 0, docs: [] } };
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    last_name: 'Fixture',
    country: 'NL',
    place: '  ',
  });
  expectParity(result);
  const data = findPersonTool.output.parse(result.structuredContent);
  expect(data.profiles).toEqual({
    source: 'wikitree',
    status: 'unavailable',
    reason: 'rate_limited',
  });
  expect(data.records.find((r) => r.source === 'openarchieven')).toMatchObject({ status: 'ok' });
});

it('finds Connecticut deaths before the catalogue start and leaves coverage to the sources reference', async () => {
  const fetch = mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
    if (url.pathname === '/resource/psf6-3vsu.json') {
      const included = url.searchParams.get('$where')?.includes("between '1895' and '1899'");
      return url.searchParams.has('$offset')
        ? included
          ? [{ firstname: 'Ida', lastname: 'Blanchard', date: '1895-04-17', city: 'Killingly' }]
          : []
        : [{ matches: included ? '1' : '0' }];
    }
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ida',
    last_name: 'Blanchard',
    death_year: 1897,
    country: 'US',
  });
  expectParity(result);
  const data = findPersonTool.output.parse(result.structuredContent);
  expect(data.records.find(({ source }) => source === 'ct_deaths')).toMatchObject({
    status: 'ok',
    applied_filters: { year_from: 1895, year_to: 1899 },
    rows: [{ persons: [{ name: 'Ida Blanchard' }], event_date: { year: 1895 } }],
  });
  // The catalogue and verified spans are static; the sources reference test asserts them.
  expect(result.structuredContent).not.toHaveProperty('coverage');
  expect(
    fetch.mock.calls.filter(([url]) => url.pathname === '/resource/psf6-3vsu.json'),
  ).toHaveLength(2);
});

it.each([
  [1800, { nyc_marriages: 1866, ct_marriages: 1810, ct_divorces: 1810 }],
  [1870, { nyc_marriages: 1880, ct_marriages: 1880, ct_divorces: 1880 }],
] as const)(
  'uses age and verified coverage to start discovery for a %d birth',
  async (birth_year, starts) => {
    const fetch = mockFetch((url) => {
      if (url.origin === 'https://api.wikitree.com')
        return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
      if (url.pathname === '/resource/j62e-7maa.json') {
        const lower = Number(
          /between '(\d{4})' and '1920'/u.exec(url.searchParams.get('$where') ?? '')?.[1],
        );
        const rows = Array.from({ length: 11 }, (_, i) => ({
          first_name: 'Ada',
          year: String(starts.nyc_marriages + i),
        }));
        rows.unshift({ first_name: 'Ada', year: String(starts.nyc_marriages - 1) });
        const matches = rows.filter((row) => Number(row.year) >= lower);
        return url.searchParams.has('$offset')
          ? matches.slice(0, Number(url.searchParams.get('$limit')))
          : [{ matches: String(matches.length) }];
      }
      return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
    });
    const result = await runToolContract(findPersonTool, {
      first_name: 'Ada',
      country: 'US',
      birth_year,
      death_year: 1920,
      limit: 10,
    });
    expectParity(result);
    const { records } = findPersonTool.output.parse(result.structuredContent);
    for (const [source, year_from] of Object.entries(starts))
      expect(records.find((entry) => entry.source === source)).toMatchObject({
        status: 'ok',
        applied_filters: { year_from, year_to: 1920 },
      });
    const nyc = records.find((entry) => entry.source === 'nyc_marriages');
    expect(nyc).toMatchObject({ total: 11, has_more: true });
    expect(nyc?.rows).toHaveLength(10);
    expect(nyc?.rows?.[0]).toMatchObject({ event_date: { year: starts.nyc_marriages } });
    for (const [dataset, lower] of [
      ['j62e-7maa', starts.nyc_marriages],
      ['fy7b-hj53', starts.ct_marriages],
      ['nec2-j5qx', starts.ct_divorces],
    ] as const) {
      const calls = fetch.mock.calls.filter(
        ([url]) => url.pathname.startsWith('/resource/') && url.pathname.includes(dataset),
      );
      expect(calls.length).toBeGreaterThan(0);
      for (const [url] of calls)
        expect(url.searchParams.get('$where')).toContain(`between '${lower}' and '1920'`);
    }
  },
);

it.each([
  [1880, 1889, 'empty_event_window'],
  [1932, 1945, 'years_outside_privacy'],
] as const)(
  'skips empty marriage and divorce windows for %d–%d and searches other sources',
  async (birth_year, death_year, reason) => {
    vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
    vi.spyOn(Date.prototype, 'getUTCFullYear').mockReturnValue(2026);
    const lookup = vi.spyOn(mirror, 'searchMirror').mockImplementation(async (query) => ({
      ...query,
      total: 0,
      has_more: false,
      records: [],
    }));
    const fetch = mockFetch((url) => {
      if (url.origin === 'https://api.wikitree.com')
        return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
      expect(url.pathname).not.toMatch(/j62e-7maa|fy7b-hj53|nec2-j5qx/u);
      return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
    });
    const result = await runToolContract(findPersonTool, {
      first_name: 'Ada',
      country: 'US',
      birth_year,
      death_year,
    });
    expectParity(result);
    const { profiles, records } = findPersonTool.output.parse(result.structuredContent);
    expect(profiles).toMatchObject({ status: 'ok' });
    expect(records.find(({ source }) => source === 'va_gravesites')).toMatchObject({
      status: 'ok',
    });
    for (const source of ['ct_marriages', 'ct_divorces', 'hi_marriages'])
      expect(records).toContainEqual({ source, status: 'skipped', reason });
    expect(records).toContainEqual({
      source: 'nyc_marriages',
      status: 'skipped',
      // nyc_marriages ends in 1937, wholly inside the 85-year marriage privacy cutoff (1941).
      reason: reason === 'years_outside_privacy' ? 'years_outside_coverage' : reason,
    });
    expect(lookup.mock.calls.some(([query]) => query.source === 'hi_marriages')).toBe(false);
    expect(fetch.mock.calls.some(([url]) => url.origin === 'https://data.va.gov')).toBe(true);
  },
);

it('passes the Hawaii release start and 85-year marriage privacy cutoff to the marriage mirror lookup', async () => {
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.spyOn(Date.prototype, 'getUTCFullYear').mockReturnValue(2026);
  const lookup = vi.spyOn(mirror, 'searchMirror').mockImplementation(async (query) => ({
    ...query,
    total: 0,
    has_more: false,
    records: [],
  }));
  mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    country: 'US',
    birth_year: 1870,
    death_year: 1950,
    limit: 10,
  });
  expectParity(result);
  const { records } = findPersonTool.output.parse(result.structuredContent);
  const applied = { source: 'hi_marriages', year_from: 1909, year_to: 1941, limit: 10, offset: 0 };
  expect(records.find(({ source }) => source === 'hi_marriages')).toMatchObject({
    status: 'ok',
    applied_filters: applied,
    rows: [],
    total: 0,
  });
  expect(lookup).toHaveBeenCalledWith(expect.objectContaining(applied), expect.any(AbortSignal));

  // Marriages for a 1916–1930 life window (events 1926–1930) are now searchable under the 85-year cutoff.
  const midCentury = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    sources: ['nyc_marriages', 'ct_marriages', 'oh_births'],
    birth_year: 1916,
    death_year: 1930,
  });
  expectParity(midCentury);
  const midRecords = findPersonTool.output.parse(midCentury.structuredContent).records;
  expect(midRecords.find((r) => r.source === 'nyc_marriages')).toMatchObject({
    status: 'ok',
    applied_filters: { year_from: 1926, year_to: 1930 },
  });
  expect(midRecords.find((r) => r.source === 'ct_marriages')).toMatchObject({
    status: 'ok',
    applied_filters: { year_from: 1926, year_to: 1930 },
  });
  expect(midRecords.find((r) => r.source === 'oh_births')).toMatchObject({
    status: 'ok',
    applied_filters: { year_from: 1914, year_to: 1918 },
  });
});

it.each([
  ['sources', 'ready'],
  ['identifiers', 'archive_code:identifier'],
  ['privacy_levels', 'withhold_living'],
  ['dates', '1853-00-00'],
  ['relation_types', 'Bride'],
  ['search_syntax', 'phonetic'],
  ['limits', 'result_window'],
] as const)(
  'renders the %s reference without opening a provider or mirror',
  async (topic, token) => {
    const fetch = mockFetch(() => []);
    const result = await runToolContract(listReferenceTool, { topic });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({ topic, data: expect.any(Array) });
    expect(resultText(result)).toContain(token);
    if (topic === 'sources') {
      expect(fetch).not.toHaveBeenCalled();
      const details = await runToolContract(listReferenceTool, { topic, filter: 'US' });
      expectParity(details);
      expect(details.structuredContent).toMatchObject({
        data: expect.arrayContaining([
          expect.objectContaining({ id: 'va_gravesites', access: 'live' }),
          expect.objectContaining({
            id: 'va_gravesites',
            place_filter:
              'cemetery city, state/district/territory (name or USPS code), or city, state',
          }),
          expect.objectContaining({
            id: 'ct_deaths',
            year_from: 1897,
            searchable_year_from: 1806,
            searchable_year_to: 2001,
          }),
          ...['nyc_births', 'nyc_deaths', 'nyc_marriages'].map((id) =>
            expect.objectContaining({
              id,
              filters: expect.arrayContaining(['certificate_number', 'soundex']),
              place_values: expect.arrayContaining([
                'Brooklyn',
                'Kings County',
                'New York County',
                'Staten Island',
              ]),
            }),
          ),
          expect.objectContaining({
            id: 'ct_marriages',
            source_rows: 3322380,
            count_date: '2026-12-01',
            metadata_url: 'https://data.ct.gov/api/views/fy7b-hj53.json',
          }),
          expect.objectContaining({ id: 'va_birls', access: 'mirror', ready: false }),
          expect.objectContaining({
            id: 'oh_births',
            published_year_to: 2020,
            year_to: Math.min(2020, new Date().getUTCFullYear() - 101),
            privacy_year_to: new Date().getUTCFullYear() - 101,
          }),
        ]),
      });
      expect(result.structuredContent).toMatchObject({
        data: expect.arrayContaining([expect.objectContaining({ id: 'wikitree', access: 'live' })]),
      });
      expect(resultText(details)).toContain('verified indexed event-year bounds');
      expect(
        fetch.mock.calls.every(([url]) =>
          /^\/api\/(?:views|explore\/v2\.1\/catalog\/datasets)\//u.test(url.pathname),
        ),
      ).toBe(true);
    } else {
      expect(fetch).not.toHaveBeenCalled();
    }
  },
);

it.each(['first_name', 'last_name', 'place'])(
  'rejects a punctuation-only %s before discovery fanout',
  async (field) => {
    const fetch = mockFetch(() => ({}));
    const result = await runToolContract(findPersonTool, {
      first_name: 'Jean',
      last_name: 'Fixture',
      [field]: '*',
    });
    expectInvalid(result, 'letter or digit', 'empty_term');
    expect(result.structuredContent).toMatchObject({ error: { data: { field } } });
    expect(resultText(result)).toContain(field);
    expect(fetch).not.toHaveBeenCalled();
  },
);

it('filters discovery by kinds and omits unselected sources and WikiTree with zero WikiTree I/O', async () => {
  const origins: string[] = [];
  mockFetch((url) => {
    origins.push(url.origin);
    if (url.hostname === 'data.riksarkivet.se')
      return { totalHits: 0, hits: 0, offset: 0, items: [] };
    return new Response(null, { status: 404 });
  });
  const result = await runToolContract(findPersonTool, {
    last_name: 'Nilsson',
    country: 'SE',
    kinds: ['birth'],
    limit: 40,
  });
  expectParity(result);
  const data = findPersonTool.output.parse(result.structuredContent);
  expect(data.profiles).toEqual({
    source: 'wikitree',
    status: 'skipped',
    reason: 'excluded_by_filter',
  });
  expect(data.records.map((r) => r.source)).toEqual(['se_births']);
  expect(data.records[0]).toMatchObject({
    source: 'se_births',
    status: 'ok',
    applied_filters: { limit: 40 },
  });
  const outside = recordSources.filter(
    (s) => recordSource(s.id).group === 'birth' && !s.country.includes('SE'),
  );
  expect(data.notices).toEqual([`${outside.length} sources outside SE were not searched.`]);
  expect(origins.every((o) => o === 'https://data.riksarkivet.se')).toBe(true);

  // Lone string coerced to a single-element array by the framework on a read-only tool.
  const loneString = await runToolContract(findPersonTool, {
    last_name: 'Nilsson',
    country: 'SE',
    kinds: 'birth' as unknown as ['birth'],
  });
  expectParity(loneString);
  expect(
    findPersonTool.output.parse(loneString.structuredContent).records.map((r) => r.source),
  ).toEqual(['se_births']);
});

it('filters discovery by explicit sources (deduplicated) and handles wikitree-only or mixed calls', async () => {
  const seenOrigins: string[] = [];
  mockFetch((url) => {
    seenOrigins.push(url.origin);
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 50, total: 0, matches: [] }];
    if (url.origin === 'https://api.openarchieven.nl')
      return { response: { number_found: 0, docs: [] } };
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });

  // Duplicate record source deduplicates cleanly and skips WikiTree without calling it.
  const deduped = await runToolContract(findPersonTool, {
    last_name: 'Smith',
    sources: ['ct_deaths', 'ct_deaths'],
    limit: 150,
  });
  expectParity(deduped);
  const dedupedData = findPersonTool.output.parse(deduped.structuredContent);
  expect(dedupedData.query.sources).toEqual(['ct_deaths']);
  expect(dedupedData.profiles).toEqual({
    source: 'wikitree',
    status: 'skipped',
    reason: 'excluded_by_filter',
  });
  expect(dedupedData.records.map((r) => r.source)).toEqual(['ct_deaths']);
  expect(dedupedData.records[0]?.applied_filters).toMatchObject({ limit: 100 });
  expect(dedupedData.notices).toEqual([
    'The requested limit was capped at 100 matches per source.',
  ]);
  expect(seenOrigins).not.toContain('https://api.wikitree.com');

  // wikitree + openarchieven with country=NL runs both and caps at 50 each.
  seenOrigins.length = 0;
  const mixed = await runToolContract(findPersonTool, {
    last_name: 'Jansen',
    country: 'NL',
    sources: ['wikitree', 'openarchieven'],
    limit: 75,
  });
  expectParity(mixed);
  const mixedData = findPersonTool.output.parse(mixed.structuredContent);
  expect(mixedData.profiles).toMatchObject({
    source: 'wikitree',
    status: 'ok',
    applied_filters: { limit: 50 },
    notices: expect.arrayContaining([
      'Country scopes the record indexes. WikiTree profiles are searched worldwide.',
    ]),
  });
  expect(mixedData.records.map((r) => r.source)).toEqual(['openarchieven']);
  expect(mixedData.records[0]?.applied_filters).toMatchObject({ limit: 50 });
  expect(mixedData.notices).toEqual(['The requested limit was capped at 50 matches per source.']);

  // wikitree alone skips all record indexes and allows up to 100 rows.
  const wtOnly = await runToolContract(findPersonTool, {
    last_name: 'Clemens',
    sources: ['wikitree'],
    limit: 80,
  });
  expectParity(wtOnly);
  const wtData = findPersonTool.output.parse(wtOnly.structuredContent);
  expect(wtData.records).toEqual([]);
  expect(wtData.profiles).toMatchObject({
    source: 'wikitree',
    status: 'ok',
    applied_filters: { limit: 80 },
  });
  expect(wtData.notices).toBeUndefined();
});

it('scales the dynamic per-source limit cap for filtered calls and clamps at 10 for 10+ sources', async () => {
  mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });

  // 3 active sources -> floor(100 / 3) = 33
  const three = await runToolContract(findPersonTool, {
    last_name: 'Smith',
    sources: ['ct_deaths', 'nyc_deaths', 'ny_deaths'],
    limit: 50,
  });
  expectParity(three);
  const threeData = findPersonTool.output.parse(three.structuredContent);
  expect(threeData.notices).toEqual(['The requested limit was capped at 33 matches per source.']);
  for (const outcome of threeData.records)
    expect(outcome.applied_filters).toMatchObject({ limit: 33 });

  // 10+ active sources (kinds: ['death']) -> floor to 10
  const many = await runToolContract(findPersonTool, {
    last_name: 'Smith',
    kinds: ['death'],
    limit: 25,
  });
  expectParity(many);
  const manyData = findPersonTool.output.parse(many.structuredContent);
  expect(manyData.records.length).toBeGreaterThanOrEqual(10);
  expect(manyData.notices).toEqual([
    'Open Archives (openarchieven) holds mixed record kinds. Include other in kinds to search it.',
    'The requested limit was capped at 10 matches per source.',
  ]);
  for (const outcome of manyData.records.filter((r) => r.status === 'ok'))
    expect(outcome.applied_filters).toMatchObject({ limit: 10 });
});

it('rejects conflicting sources/kinds/country, reversed event years, and empty filter arrays before I/O', async () => {
  const fetch = mockFetch(() => []);
  expectInvalid(
    await runToolContract(findPersonTool, {
      last_name: 'Smith',
      sources: ['wikitree'],
      kinds: ['birth'],
    }),
    'wikitree',
    'conflicting_filters',
  );
  expectInvalid(
    await runToolContract(findPersonTool, {
      last_name: 'Smith',
      sources: ['ct_deaths'],
      kinds: ['birth'],
    }),
    'ct_deaths',
    'conflicting_filters',
  );
  expectInvalid(
    await runToolContract(findPersonTool, {
      last_name: 'Smith',
      sources: ['ct_deaths'],
      country: 'SE',
    }),
    'ct_deaths',
    'conflicting_filters',
  );
  expectInvalid(
    await runToolContract(findPersonTool, {
      last_name: 'Smith',
      sources: ['wikitree', 'ct_deaths'],
      country: 'NL',
    }),
    'ct_deaths',
    'conflicting_filters',
  );
  expectInvalid(
    await runToolContract(findPersonTool, {
      last_name: 'Smith',
      year_from: 1920,
      year_to: 1910,
    }),
    'no later',
    'reversed_years',
  );
  expectInvalid(
    await runToolContract(findPersonTool, { last_name: 'Smith', kinds: [] }),
    'kinds',
    'invalid_arguments',
  );
  expectInvalid(
    await runToolContract(findPersonTool, { last_name: 'Smith', sources: [] }),
    'sources',
    'invalid_arguments',
  );
  expect(fetch).not.toHaveBeenCalled();
});

it('returns empty records with a recovery notice and zero I/O when country + kinds match no source', async () => {
  const fetch = mockFetch(() => []);
  const result = await runToolContract(findPersonTool, {
    last_name: 'Smith',
    country: 'NL',
    kinds: ['military'],
  });
  expectParity(result);
  const data = findPersonTool.output.parse(result.structuredContent);
  expect(data.profiles).toEqual({
    source: 'wikitree',
    status: 'skipped',
    reason: 'excluded_by_filter',
  });
  expect(data.records).toEqual([]);
  expect(data.has_more).toBe(false);
  expect(data.notices?.[0]).toContain('No record source matches');
  expect(data.notices?.[0]).toContain('topic=sources');
  expect(resultText(result)).toContain('No record source matches');
  expect(fetch).not.toHaveBeenCalled();
});

it('applies explicit year_from/year_to while preserving searchable_year, privacy cutoffs, birth_year filtering, and WikiTree notice', async () => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  vi.spyOn(Date.prototype, 'getUTCFullYear').mockReturnValue(2026);
  mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 5, total: 0, matches: [] }];
    if (url.hostname === 'data.riksarkivet.se')
      return { totalHits: 0, hits: 0, offset: 0, items: [] };
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });

  const result = await runToolContract(findPersonTool, {
    last_name: 'Smith',
    sources: ['wikitree', 'va_gravesites', 'nyc_marriages', 'ct_marriages', 'se_births'],
    birth_year: 1855,
    year_from: 1850,
    year_to: 1960,
  });
  expectParity(result);
  const data = findPersonTool.output.parse(result.structuredContent);

  // WikiTree ignores event years and emits a notice.
  expect(data.profiles).toMatchObject({
    source: 'wikitree',
    status: 'ok',
    applied_filters: { birth_date: '1855' },
    notices: expect.arrayContaining([
      'Event years apply to record indexes only; WikiTree searches by birth_year and death_year.',
    ]),
  });

  // va_gravesites gets explicit event years AND preserves birth_year ± 2.
  expect(data.records.find((r) => r.source === 'va_gravesites')).toMatchObject({
    status: 'ok',
    applied_filters: {
      year_from: 1850,
      year_to: 1960,
      birth_year_from: 1853,
      birth_year_to: 1857,
    },
  });

  // nyc_marriages clamps explicit event years to searchable_year_from (1866) and searchable_year_to (1937).
  expect(data.records.find((r) => r.source === 'nyc_marriages')).toMatchObject({
    status: 'ok',
    applied_filters: { year_from: 1866, year_to: 1937 },
  });

  // ct_marriages clamps to 85-year marriage cutoff (1941); se_births clamps to 100-year birth cutoff (1925).
  expect(data.records.find((r) => r.source === 'ct_marriages')).toMatchObject({
    status: 'ok',
    applied_filters: { year_from: 1850, year_to: 1941 },
  });
  expect(data.records.find((r) => r.source === 'se_births')).toMatchObject({
    status: 'ok',
    applied_filters: { year_from: 1850, year_to: 1925 },
  });

  // Explicit year_from past marriage privacy cutoff skips with years_outside_privacy.
  const futureMarriage = await runToolContract(findPersonTool, {
    last_name: 'Smith',
    sources: ['ct_marriages'],
    year_from: 1942,
    year_to: 1950,
  });
  expectParity(futureMarriage);
  expect(findPersonTool.output.parse(futureMarriage.structuredContent).records).toEqual([
    { source: 'ct_marriages', status: 'skipped', reason: 'years_outside_privacy' },
  ]);
});

it('degrades WikiTree 45-second deadline and mirror_timeout cleanly while propagating caller cancellation', async () => {
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 45_000
      ? AbortSignal.abort(new DOMException('The operation timed out.', 'TimeoutError'))
      : realTimeout(ms),
  );
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.spyOn(mirror, 'searchMirror').mockRejectedValueOnce(
    timeout('The local mirror query timed out. Narrow the name or year range and retry.', {
      reason: 'mirror_timeout',
      retryable: true,
      recovery: { hint: 'Narrow the name or year range and retry.' },
    }),
  );
  mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com') return new Promise(() => {});
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });

  const degraded = await runToolContract(findPersonTool, {
    last_name: 'Smith',
    sources: ['wikitree', 'ct_deaths', 'nj_deaths'],
  });
  expectParity(degraded);
  const degradedData = findPersonTool.output.parse(degraded.structuredContent);
  expect(degradedData.profiles).toEqual({
    source: 'wikitree',
    status: 'unavailable',
    reason: 'upstream_timeout',
  });
  expect(degradedData.records.find((r) => r.source === 'ct_deaths')).toMatchObject({
    status: 'ok',
  });
  expect(degradedData.records.find((r) => r.source === 'nj_deaths')).toEqual({
    source: 'nj_deaths',
    status: 'unavailable',
    reason: 'mirror_timeout',
  });

  vi.restoreAllMocks();
  const controller = new AbortController();
  controller.abort(new DOMException('Caller aborted discovery.', 'AbortError'));
  const cancelled = await runToolContract(
    findPersonTool,
    { last_name: 'Smith', sources: ['ct_deaths'] },
    { context: { signal: controller.signal } },
  );
  expect(cancelled).toMatchObject({
    isError: true,
    structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
  });
});

it('keeps existing non-census sources in their established other group', () => {
  for (const id of [
    'openarchieven',
    'ct_library_index',
    'se_seafarers',
    'african_names',
    'enslaved_org',
    'us_wra_internees',
  ]) {
    expect(recordSource(id).group, id).toBe('other');
  }
  expect(recordSource('us_census_1940').group).toBe('census');
});

it('selects us_census_1940 with kinds=["census"] and skips it pre-I/O when life years exclude 1940 (#166)', async () => {
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  const lookup = vi.spyOn(mirror, 'searchMirror').mockImplementation(async (query) => ({
    ...query,
    total: 0,
    has_more: false,
    records: [],
  }));
  const fetch = mockFetch(() => new Response(null, { status: 404 }));

  // kinds: ['census'] selects ONLY us_census_1940 and applies birth_year ± 2 + year 1940!
  const active = await runToolContract(findPersonTool, {
    first_name: 'Tilden',
    last_name: 'Hughes',
    birth_year: 1902,
    death_year: 1980,
    kinds: ['census'],
    limit: 20,
  });
  expectParity(active);
  const activeData = findPersonTool.output.parse(active.structuredContent);
  expect(activeData.profiles).toEqual({
    source: 'wikitree',
    status: 'skipped',
    reason: 'excluded_by_filter',
  });
  expect(activeData.records.map((r) => r.source)).toEqual(['us_census_1940']);
  expect(activeData.records[0]).toMatchObject({
    source: 'us_census_1940',
    status: 'ok',
    applied_filters: {
      source: 'us_census_1940',
      year_from: 1940,
      year_to: 1940,
      birth_year_from: 1900,
      birth_year_to: 1904,
      limit: 20,
    },
  });
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();

  // death_year < 1938 skips us_census_1940 pre-I/O with zero mirror calls!
  lookup.mockClear();
  const diedBefore = await runToolContract(findPersonTool, {
    last_name: 'Hughes',
    death_year: 1937,
    kinds: ['census'],
  });
  expectParity(diedBefore);
  expect(findPersonTool.output.parse(diedBefore.structuredContent).records).toEqual([
    { source: 'us_census_1940', status: 'skipped', reason: 'years_outside_coverage' },
  ]);
  expect(lookup).not.toHaveBeenCalled();

  // birth_year > 1942 skips us_census_1940 pre-I/O with zero mirror calls!
  const bornAfter = await runToolContract(findPersonTool, {
    last_name: 'Hughes',
    birth_year: 1943,
    kinds: ['census'],
  });
  expectParity(bornAfter);
  expect(findPersonTool.output.parse(bornAfter.structuredContent).records).toEqual([
    { source: 'us_census_1940', status: 'skipped', reason: 'years_outside_coverage' },
  ]);
  expect(lookup).not.toHaveBeenCalled();

  // genealogy_match_records accepts kinds: ['census'] and routes to us_census_1940 cleanly.
  const matched = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Tilden', last_name: 'Hughes', birth_date: '1902', death_date: '1980' },
    country: 'US',
    kinds: ['census'],
  });
  expectParity(matched);
  expect(matchRecordsTool.output.parse(matched.structuredContent).sources).toEqual([
    expect.objectContaining({ source: 'us_census_1940', status: 'ok' }),
  ]);

  // topic=sources reports group='census' for us_census_1940.
  const ref = await runToolContract(listReferenceTool, {
    topic: 'sources',
    filter: 'us_census_1940',
  });
  expectParity(ref);
  expect(ref.structuredContent).toMatchObject({
    data: [
      expect.objectContaining({
        id: 'us_census_1940',
        kind: 'census',
        group: 'census',
        year_from: 1940,
        year_to: 1940,
        searchable_year_from: 1940,
        searchable_year_to: 1940,
        access: 'mirror',
      }),
    ],
  });
});
