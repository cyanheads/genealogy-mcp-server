/** @fileoverview Candidate discovery, identity and per-query accounting at the provider boundary. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { matchProfilesTool } from '../../src/mcp-server/tools/definitions/match-profiles.tool.js';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { expectParity, mockFetch, search } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('describes candidate selection and omissions without the internal request plan', () => {
  expect(matchProfilesTool.description).toContain('deferred_persons');
  expect(matchRecordsTool.description).not.toContain('relative-paired');
});

it('keeps the requested given names in search and tries the shorter name in matching only', async () => {
  const f = mockFetch((url) =>
    url.searchParams.get('first_name') === 'nils'
      ? {
          totalHits: 1,
          items: [
            {
              id: 'ABC',
              metadata: { childsName: 'Nils', date: '1877-09-29', parish: 'Malmö Caroli' },
              _links: {},
            },
          ],
        }
      : { totalHits: 0, items: [] },
  );
  const page = await search({ source: 'se_births', first_name: 'Nils Christian' });
  expect(page.notices).toContainEqual(expect.stringContaining('Nils'));
  expect(f).toHaveBeenCalledTimes(1);
  const result = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'Nils',
      middle_name: 'Christian',
      birth_place: 'Caroli Församling, Malmö, Skåne, Sweden',
    },
    sources: ['se_births'],
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    matches: [{ record_id: 'riksarkivet:ABC', conflicts_count: 0, agrees_count: 2 }],
  });
  expect(f.mock.calls.map(([u]) => u.searchParams.get('first_name'))).toEqual([
    'nils christian',
    'nils christian',
    'nils',
  ]);
});

const sources = ['openarchieven'];
it('keeps a Swedish child search on the child when a namesake parent has fewer conflicts', async () => {
  mockFetch(() => ({
    totalHits: 1,
    items: [
      {
        id: 'Child',
        metadata: {
          childsName: 'Nils',
          fathersName: 'Nilsson, Nils',
          date: '1868-04-15',
          parish: 'Gumlösa',
        },
        _links: {},
      },
    ],
  }));
  const res = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'Nils',
      last_name: 'Nilsson',
      birth_date: '1870-09-30',
      birth_place: 'Vä, Kristianstad, Sverige',
      father: 'Johan Andersson',
    },
    sources: ['se_births'],
  });
  expectParity(res);
  expect(res.structuredContent).toMatchObject({
    matches: [{ role: 'child', person_name: 'Nils' }],
  });
});
const person = { first_name: 'Jan', last_name: 'Bakker' };
const hit = {
  archive_code: 'abc',
  identifier: 'one',
  personname: 'Jan Bakker',
  pid: 'a',
  relationtype: 'Vader',
  eventtype: 'Geboorte',
};
const named = (pid: string, first: string, year?: number) => ({
  '@pid': pid,
  PersonName: { PersonNameFirstName: first, PersonNameLastName: 'Bakker' },
  ...(year && { BirthDate: { Year: year } }),
});
const resultPage = (docs: unknown[], total = docs.length) => ({
  response: { number_found: total, docs },
});
it('compares only people identified by matched rows, retaining a search role absent from the detail', async () => {
  const f = mockFetch((url) =>
    url.pathname.endsWith('/search.json')
      ? resultPage([hit, { ...hit, pid: 'b', personname: 'Jan Pieter Bakker' }])
      : {
          Person: [named('a', 'Piet'), named('b', 'Jan Pieter', 1880), named('c', 'Jan')],
          Source: {},
          Event: { EventType: 'Geboorte' },
          RelationEP: [{ PersonKeyRef: 'c', RelationType: 'Kind' }],
        },
  );
  const res = await runToolContract(matchRecordsTool, {
    person: { ...person, children: ['Jan Bakker'] },
    sources,
  });
  expectParity(res);
  expect(res.structuredContent).toMatchObject({
    sources: [{ compared: 1 }],
    matches: [
      {
        role: 'Vader',
        person_name: 'Jan Pieter Bakker',
        comparison: expect.arrayContaining([
          expect.objectContaining({ field: 'child', status: 'agrees' }),
        ]),
      },
    ],
  });
  expect(f.mock.calls.filter(([u]) => u.pathname.endsWith('/show.json'))).toHaveLength(1);
});

it('reports unread source rows even if all grouped matches fit', async () => {
  const fetch = mockFetch((url) =>
    url.pathname.endsWith('/search.json')
      ? resultPage([hit], 137)
      : new Response(null, { status: 404 }),
  );
  const res = await runToolContract(matchRecordsTool, { person, sources, limit: 100 });
  expectParity(res);
  expect(fetch.mock.calls[0]?.[0].searchParams.get('number_show')).toBe('100');
  expect(res.structuredContent).toMatchObject({
    truncated: true,
    sources: [
      {
        notices: expect.arrayContaining([
          expect.stringMatching(/1 of 137.*genealogy_search_records/),
        ]),
      },
    ],
  });
});

it('preserves ordinary hits when a birth-year lookup fails and propagates aborts', async () => {
  const controller = new AbortController();
  let cancelling = false;
  mockFetch((url) => {
    if (url.pathname.endsWith('/search.json')) return resultPage([hit]);
    if (cancelling && url.pathname.endsWith('/match.json'))
      controller.abort(new DOMException('Stop supplement', 'AbortError'));
    return new Response(null, { status: 404 });
  });
  const input = { person: { ...person, birth_date: '1851' }, sources };
  const res = await runToolContract(matchRecordsTool, input);
  expectParity(res);
  expect(res.structuredContent).toMatchObject({
    truncated: false,
    sources: [
      {
        compared: 1,
        notices: expect.arrayContaining([expect.stringContaining('birth-year lookup')]),
      },
    ],
  });
  cancelling = true;
  const cancelled = await runToolContract(matchRecordsTool, input, {
    context: { signal: controller.signal },
  });
  expect(cancelled.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled },
  });
});

it('keeps overlap distinct from truncation and handles the boundary of an undated page', async () => {
  let dated = false;
  mockFetch((url) => {
    if (!url.pathname.endsWith('/search.json')) return new Response(null, { status: 404 });
    return url.searchParams.get('sort') === '4'
      ? resultPage([hit, ...(dated ? [{ ...hit, eventdate: { year: 1600 } }] : [])], 200)
      : resultPage([hit]);
  });
  for (dated of [true, false]) {
    const result = await runToolContract(matchRecordsTool, {
      person: { ...person, death_date: '1851' },
      sources,
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      truncated: !dated,
      sources: [{ compared: 1 }],
    });
  }
});

it('uses the matching birth year among namesakes, retaining conflicting dates and explicit country scope', async () => {
  const fetch = mockFetch((url) => {
    if (url.pathname.endsWith('/search.json')) return resultPage([]);
    if (url.pathname.endsWith('/match.json'))
      return resultPage(
        ['one', 'two', 'three', 'four', 'one'].map((id) => ({
          uri: `https://www.openarchieven.nl/abc:${id}`,
        })),
      );
    const id = url.searchParams.get('identifier');
    return {
      Source: {
        SourcePlace: {
          Country: id === 'two' ? 'Belgium' : id === 'three' ? undefined : 'Nederland',
        },
      },
      Event: { EventType: 'Registratie' },
      Person:
        id === 'four'
          ? [named('c', 'Piet', 1851)]
          : [
              named('a', 'Jan', 1824),
              { ...named('b', 'Jan'), BirthDate: { Year: 1851, Month: 2, Day: 26 } },
            ],
    };
  });
  const res = await runToolContract(matchRecordsTool, {
    person: { ...person, birth_date: '1851-03-01' },
    sources,
    country: 'NL',
  });
  expectParity(res);
  expect(res.structuredContent).toMatchObject({
    sources: [{ compared: 1 }],
    matches: [
      {
        record_id: 'abc:one',
        comparison: expect.arrayContaining([
          expect.objectContaining({
            field: 'birth_date',
            status: 'conflicts',
            record: '1851-02-26',
          }),
        ]),
      },
    ],
  });
  expect(fetch.mock.calls.filter(([u]) => u.pathname.endsWith('/show.json'))).toHaveLength(4);
  expect(
    fetch.mock.calls
      .find(([u]) => u.pathname.endsWith('/match.json'))?.[0]
      .searchParams.get('birthyear'),
  ).toBe('1851');
});

it('budgets additional reads across surnames, excluding overlaps with ordinary and undated results', async () => {
  vi.useFakeTimers();
  const fetch = mockFetch((url) => {
    if (url.pathname.endsWith('/search.json'))
      return resultPage([
        url.searchParams.get('sort') === '4' ? { ...hit, identifier: 'undated' } : hit,
      ]);
    if (url.pathname.endsWith('/match.json')) {
      const names =
        url.searchParams.get('name') === 'Jan Bakker'
          ? ['one', 'undated', ...Array.from({ length: 15 }, (_, i) => String(i))]
          : Array.from({ length: 12 }, (_, i) => String(i + 10));
      return resultPage(names.map((id) => ({ uri: `https://www.openarchieven.nl/abc:${id}` })));
    }
    return { Source: {}, Person: named('a', 'Jan', 1851) };
  });
  const pending = runToolContract(matchRecordsTool, {
    person: { ...person, birth_date: '1851', other_surnames: ['Smith'] },
    sources,
    limit: 100,
  });
  await vi.advanceTimersByTimeAsync(15000);
  const res = await pending;
  expectParity(res);
  const reads = fetch.mock.calls
    .filter(([u]) => u.pathname.endsWith('/show.json'))
    .map(([u]) => u.searchParams.get('identifier'));
  expect(reads).toHaveLength(22);
  expect(new Set(reads).size).toBe(22);
  expect(res.structuredContent).toMatchObject({
    truncated: true,
    sources: [{ notices: expect.arrayContaining([expect.stringContaining('20 of 22')]) }],
  });
});

it('lets another archive search through while it reads birth-year links', async () => {
  vi.useFakeTimers();
  const fetch = mockFetch((url) => {
    if (url.pathname.endsWith('/search.json')) return resultPage([hit]);
    if (url.pathname.endsWith('/match.json'))
      return resultPage(
        Array.from({ length: 20 }, (_, i) => ({ uri: `https://www.openarchieven.nl/abc:${i}` })),
      );
    return { Source: {}, Person: named('a', 'Jan', 1851) };
  });
  const matching = runToolContract(matchRecordsTool, {
    person: { ...person, birth_date: '1851' },
    sources,
  });
  const matched = () => fetch.mock.calls.some(([url]) => url.pathname.endsWith('/match.json'));
  while (!matched()) await vi.advanceTimersByTimeAsync(100);
  let settled = false;
  const searching = runToolContract(searchRecordsTool, {
    source: 'openarchieven',
    last_name: 'Bakker',
  }).finally(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(2000);
  expect(settled).toBe(true);
  expect((await searching).structuredContent).toMatchObject({ total: 1 });
  await vi.advanceTimersByTimeAsync(15_000);
  expect((await matching).structuredContent).toMatchObject({ sources: [{ compared: 21 }] });
});

it.each(['NL', 'BE', undefined])(
  'checks a supplemental registration against its scoped search (%s)',
  async (country) => {
    vi.useFakeTimers();
    const f = mockFetch((url) => {
      if (url.pathname.endsWith('/match.json'))
        return resultPage([{ uri: 'https://www.openarchieven.nl/abc:one' }]);
      if (url.pathname.endsWith('/show.json'))
        return { Source: {}, Event: { EventType: 'Registratie' }, Person: named('a', 'Jan', 1851) };
      const params = url.searchParams;
      return resultPage(
        params.get('country_code') === 'nl' && params.get('name') === 'Jan Bakker 1851'
          ? [{ ...hit, eventtype: 'Registratie' }]
          : [],
      );
    });
    const pending = runToolContract(matchRecordsTool, {
      person: { ...person, birth_date: '1851' },
      sources,
      country,
    });
    // Drain the shared pacer's queue, including any start gap left by a prior fake clock.
    await vi.runAllTimersAsync();
    const result = await pending;
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      matches: country === 'BE' ? [] : [{ record_id: 'abc:one' }],
    });
    expect(
      f.mock.calls.filter(([u]) => u.searchParams.get('name') === 'Jan Bakker 1851'),
    ).toHaveLength(country ? 1 : 0);
  },
);
