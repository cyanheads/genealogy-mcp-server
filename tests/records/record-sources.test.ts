/** @fileoverview Region names in places, and record sources whose response cannot be used. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { recordProviders } from '../../src/services/genealogy/record-providers.js';
import {
  recordSource,
  recordSources,
  resolveRecordPlace,
} from '../../src/services/genealogy/search-records.js';
import { expectParity, mockFetch } from './fixtures.js';

beforeEach(() => {
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'false');
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'http');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const place = (source: string, value: string) =>
  resolveRecordPlace(recordSource(source).descriptor, value);

it('registers every source once, under a page cap of 2,000 rows or fewer', () => {
  const ids = recordProviders.flatMap(({ sources }) => sources.map((s) => s.descriptor.id));
  expect(new Set(ids).size).toBe(ids.length);
  expect(recordSources.map(({ id }) => id)).toEqual(ids);
  for (const id of ids) {
    expect(recordSource(id).pageLimit).toBeGreaterThan(0);
    expect(recordSource(id).pageLimit).toBeLessThanOrEqual(2000);
  }
});

it.each([
  ['ct_deaths', 'Hartford', 'Hartford'],
  ['ct_deaths', 'Hartford, CT', 'Hartford'],
  ['ct_deaths', 'Hartford, Connecticut, U.S.A.', 'Hartford'],
  // A town that shares another state's name is still a town.
  ['ct_deaths', 'Washington, Connecticut', 'Washington'],
  ['ct_deaths', 'Hartford, VT', 'Hartford, VT'],
  // The source indexes the state's own name, so the name alone stays a filter.
  ['mn_deaths', 'Minnesota', 'Minnesota'],
  ['mn_deaths', 'Duluth, MN, USA', 'Duluth'],
  ['ny_deaths_pre1957', 'New York, NY', 'New York'],
  ['va_gravesites', 'Arlington, VA', 'Arlington, VA'],
  ['nyc_deaths', 'Brooklyn, NY, USA', 'Kings'],
  ['openarchieven', 'Gent, Belgium', 'Gent, Belgium'],
])('reads %s place %j as %j', (source, given, expected) => {
  expect(place(source, given)).toEqual({ place: expected });
});

it.each([
  ['ct_deaths', 'Connecticut'],
  ['ct_marriages', 'CT, USA'],
  ['vt_deaths', 'vermont'],
  ['va_gravesites', 'United States'],
])('searches all of %s for %j and says so', (source, given) => {
  expect(place(source, given)).toEqual({
    place: undefined,
    notice: `${given} covers every ${source} record, so the search ran without a place filter.`,
  });
});

it('drops the place filter for a whole state and carries the notice to the caller', async () => {
  const wheres: string[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    wheres.push(url.searchParams.get('$where') ?? '');
    return url.searchParams.get('$select')?.startsWith('count(')
      ? [{ matches: '1' }]
      : [{ firstname: 'ADA', lastname: 'FIXTURE', date: '1901-02-03', city: 'HARTFORD' }];
  });
  const whole = await runToolContract(searchRecordsTool, {
    source: 'ct_deaths',
    last_name: 'Fixture',
    place: 'Connecticut',
  });
  expectParity(whole);
  expect(whole.structuredContent).toMatchObject({
    total: 1,
    notices: [
      'Connecticut covers every ct_deaths record, so the search ran without a place filter.',
    ],
  });
  expect(wheres).toHaveLength(2);
  for (const where of wheres) expect(where).not.toContain('upper(city)');
});

it.each([
  [
    'a rejected request',
    () => new Response('No such column', { status: 400 }),
    'upstream_rejected',
  ],
  ['a missing dataset', () => new Response('Not found', { status: 404 }), 'upstream_rejected'],
  ['a changed layout', () => [{ matches: 12 }], 'invalid_response'],
  ['a page that is not JSON', () => new Response('<html>'), 'invalid_response'],
])(
  'reports %s from one record source as unavailable and keeps the others',
  async (_case, reply, reason) => {
    mockFetch((url) => {
      if (url.origin === 'https://api.wikitree.com')
        return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
      if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
      if (url.pathname === '/resource/vafa-pf2s.json') return reply();
      return url.searchParams.get('$select')?.startsWith('count(') ? [{ matches: '0' }] : [];
    });
    const result = await runToolContract(findPersonTool, {
      last_name: 'Fixture',
      country: 'US',
      birth_year: 1890,
      death_year: 1960,
    });
    expectParity(result);
    const { records } = findPersonTool.output.parse(result.structuredContent);
    expect(records.find(({ source }) => source === 'ny_deaths')).toEqual({
      source: 'ny_deaths',
      status: 'unavailable',
      reason,
    });
    expect(records.find(({ source }) => source === 'ct_deaths')).toMatchObject({
      status: 'ok',
      total: 0,
    });
  },
);

it('folds composed and decomposed accents alike in names and places', async () => {
  const wheres: string[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    const where = url.searchParams.get('$where') ?? '';
    if (!url.searchParams.get('$select')?.startsWith('count(')) return [];
    wheres.push(where);
    return [{ matches: '0' }];
  });
  for (const last_name of ['Müller'.normalize('NFC'), 'Müller'.normalize('NFD')])
    await runToolContract(searchRecordsTool, { source: 'ct_deaths', last_name });
  expect(wheres).toHaveLength(2);
  for (const where of wheres) expect(where).toContain("'MULLER'");
  expect(place('ct_deaths', 'Hartford, Connecti\u0301cut')).toEqual({ place: 'Hartford' });
});

it('keeps folding cheap for a long name and a long place', async () => {
  mockFetch((url) =>
    url.searchParams.get('$select')?.startsWith('count(') ? [{ matches: '0' }] : [],
  );
  const long = `a${'\u0301\u0323'.repeat(10_000)}`;
  const before = process.cpuUsage();
  const result = await runToolContract(searchRecordsTool, {
    source: 'ct_deaths',
    last_name: long,
    place: long,
  });
  const { user } = process.cpuUsage(before);
  expectParity(result);
  expect(user / 1000).toBeLessThan(1000);
}, 0);
