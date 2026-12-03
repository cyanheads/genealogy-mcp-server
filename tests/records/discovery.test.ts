/** @fileoverview Federated filtering, partial availability and reference coverage. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { expectInvalid, expectParity, mockFetch, resultText } from './fixtures.js';

beforeEach(() => {
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'false');
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
});
afterEach(() => {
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
  expect(
    data.records
      .filter((entry) => entry.source !== 'openarchieven')
      .every((entry) => entry.status === 'skipped' && entry.reason === 'country_outside_coverage'),
  ).toBe(true);
  expect(data.coverage).toContainEqual(
    expect.objectContaining({
      source: 'ny_deaths',
      country: ['US'],
      year_from: 1957,
      year_to: 1972,
    }),
  );
  expect(fetch).toHaveBeenCalledTimes(2);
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
    expect(url.origin).not.toBe('https://data.cityofnewyork.us');
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const result = await runToolContract(findPersonTool, {
    first_name: 'Ada',
    country: 'US',
    birth_year: 1900,
    death_year: 1921,
    place: 'New York',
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
      applied_filters: expect.objectContaining({ place: 'New York' }),
    }),
  );
  expect(fetch.mock.calls.some(([url]) => url.origin === 'https://data.ct.gov')).toBe(true);
});

it('finds Connecticut deaths before the catalogue start and shows both kinds of coverage', async () => {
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
  expect(data.coverage.find(({ source }) => source === 'ct_deaths')).toMatchObject({
    year_from: 1897,
    searchable_year_from: 1806,
    searchable_year_to: 2001,
  });
  expect(
    fetch.mock.calls.filter(([url]) => url.pathname === '/resource/psf6-3vsu.json'),
  ).toHaveLength(2);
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
      expect(result.structuredContent).toMatchObject({
        data: expect.arrayContaining([
          expect.objectContaining({ id: 'wikitree', access: 'live' }),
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
      expect(resultText(result)).toContain('verified indexed event-year bounds');
    }
    expect(fetch).not.toHaveBeenCalled();
  },
);
