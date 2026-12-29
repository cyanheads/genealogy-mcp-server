/** @fileoverview Coverage and search syntax across the three record-search entry points. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import {
  recordSource,
  recordSources,
  resolveRecordPlace,
} from '../../src/services/genealogy/search-records.js';
import { formatData } from '../../src/services/genealogy/tool-fields.js';
import { expectInvalid, expectParity, mockFetch, search } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const person = { first_name: 'Jean-Baptiste', last_name: 'Du-Pont' };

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
