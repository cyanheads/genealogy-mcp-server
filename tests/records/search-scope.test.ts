/** @fileoverview Coverage and search syntax across the three record-search entry points. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import { searchProfilesTool } from '../../src/mcp-server/tools/definitions/search-profiles.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { checkLifespan, parseComparableDate } from '../../src/services/genealogy/match-compare.js';
import {
  recordSource,
  recordSources,
  resolveRecordPlace,
} from '../../src/services/genealogy/search-records.js';
import { formatData } from '../../src/services/genealogy/tool-fields.js';
import { expectInvalid, expectParity, mockFetch, resultText, search } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const person = { first_name: 'Jean-Baptiste', last_name: 'Du-Pont' };

it('rejects unusable structured search terms before any provider sees the request', async () => {
  const fetch = mockFetch(() => ({}));
  for (const field of [
    'first_name',
    'last_name',
    'last_name_current',
    'real_name',
    'father_first_name',
    'father_last_name',
    'mother_first_name',
    'mother_last_name',
    'birth_location',
    'death_location',
  ]) {
    const result = await runToolContract(searchProfilesTool, { ...person, [field]: '...' });
    expectInvalid(result, 'letter or digit', 'empty_term');
    expect(result.structuredContent).toMatchObject({ error: { data: { field } } });
    expect(resultText(result)).toContain(field);
  }
  for (const field of ['first_name', 'last_name', 'place', 'event_place', 'birth_place', 'ship']) {
    const source = field === 'ship' ? 'se_seafarers' : 'openarchieven';
    const result = await runToolContract(searchRecordsTool, { ...person, source, [field]: '— !' });
    expectInvalid(result, 'letter or digit', 'empty_term');
    expect(result.structuredContent).toMatchObject({ error: { data: { field } } });
    expect(resultText(result)).toContain(field);
  }
  for (const field of ['first_name', 'last_name', 'birth_surname']) {
    const result = await runToolContract(matchRecordsTool, {
      person: { ...person, [field]: '---' },
      sources: ['nyc_deaths'],
    });
    expectInvalid(result, 'letter or digit', 'empty_term');
    expect(result.structuredContent).toMatchObject({ error: { data: { field } } });
    expect(resultText(result)).toContain(field);
  }
  const mirror = await runToolContract(searchRecordsTool, {
    source: 'oh_births',
    last_name: '---',
  });
  expectInvalid(mirror, 'last_name', 'empty_term');
  expect(mirror.structuredContent).toMatchObject({ error: { data: { field: 'last_name' } } });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['1777', undefined, 'conflicts'],
  ['1778', undefined, 'agrees'],
  ['1777', 'guess', 'agrees'],
  ['1775', 'guess', 'conflicts'],
  ['1614', 'before', 'agrees'],
  ['1614', 'after', 'conflicts'],
] as const)('checks an event in %s against a %s death year', (event, qualifier, status) => {
  expect(
    checkLifespan(
      undefined,
      parseComparableDate('1898', qualifier),
      parseComparableDate(event),
      'other',
      'other',
    )?.status,
  ).toBe(status);
});

it('ranks an exact death above plausible lifespan ties before limiting the page', async () => {
  mockFetch((url) => {
    if (url.hostname === 'data.ct.gov')
      return ['1614', '1802'].map((date) => ({
        surname: 'Smith',
        given_name: 'John',
        date,
        collection: { description: 'State Library', url: 'https://example.org/collection' },
      }));
    if (url.searchParams.get('$select')?.startsWith('count(')) return [{ matches: '1' }];
    return [
      {
        first_name: 'John',
        last_name: 'Smith',
        year: '1898',
        month: 'JAN',
        day: '4',
        county: 'kings',
        number: '222',
      },
    ];
  });
  const input = {
    person: { first_name: 'John', last_name: 'Smith', death_date: '1898-01-04' },
    sources: ['ct_library_index', 'nyc_deaths'],
  };
  for (const limit of [1, 3]) {
    const result = await runToolContract(matchRecordsTool, { ...input, limit });
    expectParity(result);
    const { matches, truncated } = matchRecordsTool.output.parse(result.structuredContent);
    expect(matches?.map((m) => m.event_date)).toEqual(
      ['1898-01-04', '1802', '1614'].slice(0, limit),
    );
    expect(truncated).toBe(limit === 1);
    if (limit === 3)
      expect(matches?.[2]?.comparison).toContainEqual(
        expect.objectContaining({ field: 'lifespan', status: 'conflicts' }),
      );
  }
});

it('keeps real words and Open Archives expressions intact', async () => {
  const fetch = mockFetch(() => ({ response: { number_found: 0, docs: [] } }));
  const source = 'openarchieven';
  for (const first_name of ['جرجس', 'J.', '李', 'Á.', '3', '   ']) {
    await search({ source, first_name, last_name: "O'Neill" });
  }
  await search({ source, query: '? Bakker $' });
  expect(fetch.mock.calls.map(([url]) => url.searchParams.get('name'))).toEqual([
    "جرجس O'Neill",
    "J. O'Neill",
    "李 O'Neill",
    "Á. O'Neill",
    "3 O'Neill",
    "O'Neill",
    '? Bakker $',
  ]);
});

it('keeps a death match first when only its NYC death index is selected', async () => {
  mockFetch((url) =>
    url.searchParams.get('$select')?.startsWith('count(')
      ? [{ matches: '1' }]
      : [
          {
            first_name: 'John',
            last_name: 'Smith',
            year: '1898',
            month: 'JAN',
            day: '4',
            county: 'kings',
            number: '222',
          },
        ],
  );
  const result = await runToolContract(matchRecordsTool, {
    person: { first_name: 'John', last_name: 'Smith', death_date: '1898-01-04' },
    sources: ['nyc_deaths'],
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    matches: [{ event_date: '1898-01-04', conflicts_count: 0 }],
  });
});

it('keeps page markup, line breaks and unique image links outside compact JSON', () => {
  const row = {
    remarks: 'One\n```\nTwo',
    photo_url: 'https://www.wikitree.com/photo.php/a/ab/A.jpg',
    images: [{ image_url: 'https://www.wikitree.com/photo.php/a/ab/A.jpg' }],
  };
  const text = formatData(row)[0]?.text;
  expect(text?.split('\n').slice(0, 3)).toEqual(['````json', JSON.stringify(row), '````']);
  expect(text?.split('\n').slice(4)).toEqual([
    '[Profile photo](<https://www.wikitree.com/photo.php/a/ab/A.jpg>)',
  ]);
});

it.each([
  'us_german_arrivals',
  'us_russian_arrivals',
  'us_italian_arrivals',
  'us_irish_famine_arrivals',
])('keeps US destination suffix handling for %s', (source) => {
  const { descriptor } = recordSource(source);
  expect(resolveRecordPlace(descriptor, 'Boston, USA')).toEqual({ place: 'Boston' });
  expect(resolveRecordPlace(descriptor, 'United States')?.place).toBeUndefined();
});

it('retains explicit country conflicts before requesting either a profile or an index', async () => {
  const fetch = mockFetch(() => ({}));
  const filters = { sources: ['nyc_deaths'], country: 'NL' };
  for (const result of [
    await runToolContract(findPersonTool, { ...person, ...filters }),
    await runToolContract(matchRecordsTool, { person, ...filters }),
  ]) {
    expectInvalid(result, 'conflict', 'conflicting_filters');
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('counts omitted indexes and preserves WikiTree when no record source covers the country', async () => {
  const fetch = mockFetch(() => [{ status: 0, start: 0, limit: 5, total: 0, matches: [] }]);
  const found = await runToolContract(findPersonTool, { ...person, country: 'jp' });
  const matched = await runToolContract(matchRecordsTool, { person, country: 'JP' });
  expectParity(found);
  expectParity(matched);
  expect(found.structuredContent).toMatchObject({ profiles: { status: 'ok' }, records: [] });
  expect(matched.structuredContent).toMatchObject({ sources: [], matches: [] });
  for (const { notices } of [
    findPersonTool.output.parse(found.structuredContent),
    matchRecordsTool.output.parse(matched.structuredContent),
  ]) {
    expect(notices).toContainEqual(
      expect.stringContaining(`${recordSources.length} sources outside JP`),
    );
    expect(notices).toContainEqual(expect.stringContaining('genealogy_list_reference'));
  }
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('preserves the country-only cap and discloses other reasons for skipping an eligible source', async () => {
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'false');
  const fetch = mockFetch(() => ({}));
  const result = await runToolContract(matchRecordsTool, { person, country: 'DE', limit: 101 });
  expectParity(result);
  const output = matchRecordsTool.output.parse(result.structuredContent);
  expect(output.sources?.map((row) => row.source)).toEqual(
    recordSources.filter((s) => s.country.includes('DE')).map((s) => s.id),
  );
  expect(output.sources).toContainEqual(
    expect.objectContaining({ source: 'de_ww1_casualties', reason: 'mirror_disabled' }),
  );
  expect(output.notices).toContainEqual(expect.stringContaining('outside DE'));
  expect(output.notices).toContainEqual(expect.stringContaining('capped'));
  expect(fetch).not.toHaveBeenCalled();
});

it('preserves query operators while separating compound names', async () => {
  const fetch = mockFetch(() => ({ response: { number_found: 0, docs: [] } }));
  for (const query of [
    'Éloïse-Marie & Du-Pont -Piet 1800-1850',
    'Jansen -Piet',
    'Léon-Paul* 1801',
    "D'Arc & Émile-Léon",
    'J.-B. St.-Jean -St. Jansen',
    'A-B-C',
  ]) {
    const page = await search({ source: 'openarchieven', query });
    expect(page.notices?.some((n) => n.includes('sort: 4'))).toBe(query.includes('18'));
  }
  expect(fetch.mock.calls.map(([url]) => url.searchParams.get('name'))).toEqual([
    'Éloïse Marie & Du Pont -Piet 1800-1850',
    'Jansen -Piet',
    'Léon Paul* 1801',
    "D'Arc & Émile Léon",
    'J. B. St. Jean -St. Jansen',
    'A B C',
  ]);
});

it('carries year notices through discovery and adds only undated hits to the matching window', async () => {
  const fetch = mockFetch((url) => {
    if (url.pathname.endsWith('/show.json')) return new Response(null, { status: 404 });
    const doc = {
      archive_code: 'abc',
      personname: 'Jean Baptiste Du Pont',
      relationtype: 'Kind',
      eventtype: 'Geboorte',
    };
    const rows =
      url.searchParams.get('sort') === '4'
        ? [
            { ...doc, identifier: 'missing' },
            { ...doc, identifier: 'too-early', eventdate: { year: 1700 } },
          ]
        : [{ ...doc, identifier: 'named', eventdate: { year: 1810 } }];
    return { response: { number_found: rows.length, docs: rows } };
  });
  const sources = ['openarchieven'];
  const found = await runToolContract(findPersonTool, { ...person, sources, year_to: 1840 });
  const matched = await runToolContract(matchRecordsTool, {
    person: { ...person, death_date: '1840', father: 'Jean-Pierre Du-Pont' },
    sources,
  });
  expectParity(found);
  expectParity(matched);
  const requests = fetch.mock.calls
    .map(([url]) => url)
    .filter((u) => u.pathname.endsWith('/search.json'))
    .map((u) => u.searchParams);
  expect(requests[0]?.get('name')).toBe('Jean Baptiste Du Pont 0001-1840');
  expect(requests.filter((q) => q.get('sort') === '4').map((q) => q.get('name'))).toEqual([
    'Jean Baptiste Du Pont',
  ]);
  expect(requests.some((q) => q.get('name')?.includes(' & '))).toBe(true);
  expect(requests.some((q) => /\p{L}-\p{L}/u.test(q.get('name') ?? ''))).toBe(false);
  expect(findPersonTool.output.parse(found.structuredContent).records[0]?.notices).toContainEqual(
    expect.stringContaining('sort: 4'),
  );
  expect(matchRecordsTool.output.parse(matched.structuredContent).sources?.[0]?.compared).toBe(2);
});
