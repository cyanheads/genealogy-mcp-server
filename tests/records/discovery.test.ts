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
      name: 'Ada Fixture 1820-1890',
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
          }),
        ]),
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  },
);
