/** @fileoverview Exercise every live Socrata layout through the MCP contract and fetch boundary. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { expectInvalid, expectParity, mockFetch, resultText } from './fixtures.js';

beforeEach(() => {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const cases = [
  [
    'va_gravesites',
    'data.va.gov/3u66-fxug',
    'burial',
    'd_first_name',
    'd_last_name',
    'd_death_date',
    '03/04/1900',
    'state',
    'decedent',
    1200,
  ],
  [
    'ny_deaths',
    'health.data.ny.gov/vafa-pf2s',
    'death',
    'decedent_fn',
    'decedent_ln',
    'dateof_death',
    '1900-03-04',
    '',
    'decedent',
    1500,
  ],
  [
    'nyc_deaths',
    'data.cityofnewyork.us/797j-9xvg',
    'death',
    'first_name',
    'last_name',
    'year',
    '1900',
    'county',
    'registered person',
    1500,
  ],
  [
    'ct_deaths',
    'data.ct.gov/psf6-3vsu',
    'death',
    'firstname',
    'lastname',
    'date',
    '1900-03-04',
    'city',
    'decedent',
    2000,
  ],
  [
    'ct_marriages',
    'data.ct.gov/fy7b-hj53',
    'marriage',
    'bride_first_name',
    'bride_surname',
    'date',
    '03/04/1900',
    'city_town',
    'bride',
    1700,
  ],
  [
    'nyc_births',
    'data.cityofnewyork.us/5gq7-rgmv',
    'birth',
    'first_name',
    'last_name',
    'year',
    '1900',
    'county',
    'registered person',
    1600,
  ],
  [
    'nyc_marriages',
    'data.cityofnewyork.us/j62e-7maa',
    'marriage',
    'first_name',
    'last_name',
    'year',
    '1900',
    'county',
    'registered person',
    1600,
  ],
  [
    'ct_divorces',
    'data.ct.gov/nec2-j5qx',
    'divorce',
    'wife_first_name_s',
    'wife_former_name',
    'date_of_divorce',
    '03/04/1900',
    'town',
    'wife',
    1500,
  ],
] as const;

it.each(cases)(
  'maps the %s layout, page and published reference',
  async (source, endpoint, kind, first, last, date, raw, place, role, cap) => {
    const [host, dataset] = endpoint.split('/');
    const placeValue = place === 'county' ? 'Kings' : 'Fixture County';
    const fetch = mockFetch((url) => {
      expect(url.href.split('?')[0]).toBe(`https://${host}/resource/${dataset}.json`);
      const where = url.searchParams.get('$where');
      expect(where).toContain(`upper(${first}) = 'ADA' AND upper(${last}) = 'O''FIXTURE'`);
      if (place) expect(where).toContain(`upper(${place}) = '${placeValue.toUpperCase()}'`);
      if (source === 'ct_marriages')
        expect(where).toContain(
          "upper(groom_first_name) = 'ADA' AND upper(groom_surname) = 'O''FIXTURE'",
        );
      if (source === 'ct_divorces')
        expect(where).toContain(
          "upper(husb_first_name_s) = 'ADA' AND upper(husband_surname) = 'O''FIXTURE'",
        );
      if (url.searchParams.get('$select') === 'count(*) as matches') return [{ matches: '4' }];
      expect(url.searchParams.get('$select')?.split(',')).toEqual(
        expect.arrayContaining([first, last, date]),
      );
      expect(url.searchParams.get('$order')).toBe(':id');
      expect(url.searchParams.get('$limit')).toBe(String(cap));
      expect(url.searchParams.get('$offset')).toBe('2');
      return [
        {
          [first]: 'Ada',
          [last]: "O'Fixture",
          [date]: raw,
          ...(place && { [place]: placeValue }),
          ...(source === 'ct_divorces' && {
            link: { url: 'https://example.org/case', description: 'Case file' },
          }),
        },
      ];
    });
    const result = await runToolContract(searchRecordsTool, {
      source,
      first_name: ' Ada ',
      last_name: "O'Fixture",
      ...(place && { place: placeValue }),
      offset: 2,
      limit: 2001,
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      source,
      offset: 2,
      limit: cap,
      total: 4,
      has_more: true,
      next_offset: 3,
      records: [
        {
          record_type: kind,
          persons: [{ name: "Ada O'Fixture", role }],
          event_date: { raw, year: 1900 },
          ...(place && { event_place: placeValue }),
          ...(source === 'ct_divorces' && {
            details: { link: { url: 'https://example.org/case', description: 'Case file' } },
          }),
          url: `https://${host}/d/${dataset}`,
        },
      ],
    });
    expect(resultText(result)).toContain(`https://${host}/api/views/${dataset}.json`);
    if (host === 'data.cityofnewyork.us')
      expect(resultText(result)).toContain('Fields projected and normalized');
    expect(resultText(result)).toContain(`up to ${cap}`);
    expect(resultText(result)).not.toContain('record_id');
    expect(fetch.mock.calls.map(([url]) => url.searchParams.get('$where'))).toEqual([
      expect.any(String),
      fetch.mock.calls[0]?.[0].searchParams.get('$where'),
    ]);
  },
);

it('counts only unambiguous terminal divorce years across upstream pages', async () => {
  const fetch = mockFetch((url) => {
    expect(url.pathname).toBe('/resource/nec2-j5qx.json');
    expect(url.searchParams.get('$where')).toContain("between '1880' and '1920'");
    expect(url.searchParams.get('$limit')).toBe('1000');
    const valid = { wife_former_name: 'Fixture', date_of_divorce: ' 03/04/1900 ' };
    if (url.searchParams.get('$offset') === '0')
      return [
        valid,
        ...Array.from({ length: 999 }, () => ({ ...valid, date_of_divorce: '1899 or 1900' })),
      ];
    expect(url.searchParams.get('$offset')).toBe('1000');
    return [
      { ...valid, date_of_divorce: '1903' },
      { ...valid, date_of_divorce: '1904 uncertain' },
    ];
  });
  const result = await runToolContract(searchRecordsTool, {
    source: 'ct_divorces',
    last_name: 'Fixture',
    year_from: 1880,
    year_to: 1920,
    offset: 1,
    limit: 1,
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    total: 2,
    has_more: false,
    records: [{ event_date: { raw: '1903', year: 1903 } }],
  });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('filters protected event years and distinguishes empty matches from an offset past the end', async () => {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'http');
  const cutoff = new Date().getUTCFullYear() - 101;
  const fetch = mockFetch((url) => {
    expect(url.searchParams.get('$where')).toContain(`between '1850' and '${cutoff}'`);
    if (url.searchParams.get('$select') !== 'count(*) as matches') return [];
    return [{ matches: url.searchParams.get('$where')?.includes('ABSENT') ? '0' : '1' }];
  });
  const args = { source: 'nyc_marriages', year_from: 1850, year_to: 1990 };
  const empty = await runToolContract(searchRecordsTool, { ...args, last_name: 'Absent' });
  expectParity(empty);
  expect(resultText(empty)).toContain('No matching entries');
  const past = await runToolContract(searchRecordsTool, {
    ...args,
    last_name: 'Fixture',
    offset: 5,
  });
  expectParity(past);
  expect(past.structuredContent).toMatchObject({
    offset: 5,
    total: 1,
    records: [],
    has_more: false,
  });
  expect(resultText(past)).toContain('Restart at offset 0');
  const invalid = await runToolContract(searchRecordsTool, {
    source: 'ny_deaths',
    first_name: 'Ada',
    place: 'Fixture',
  });
  expectInvalid(invalid, 'Available filters', 'unsupported_filter');
  expect(resultText(invalid)).toContain('topic=sources');
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('keeps the exact year and borough in direct record searches', async () => {
  const fetch = mockFetch((url) => {
    expect(url.searchParams.get('$where')).toContain("upper(county) = 'KINGS'");
    expect(url.searchParams.get('$where')).toContain('year between 1935 and 1935');
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const result = await runToolContract(searchRecordsTool, {
    source: 'nyc_deaths',
    first_name: 'Ada',
    place: ' kings ',
    year_from: 1935,
    year_to: 1935,
  });
  expectParity(result);
  expect(resultText(result)).toContain('No matching entries');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('rejects queries outside the verified New York State death index years before I/O', async () => {
  const fetch = mockFetch((url) => (url.searchParams.has('$offset') ? [] : [{ matches: '0' }]));
  const result = await runToolContract(searchRecordsTool, {
    source: 'ny_deaths',
    last_name: 'Example',
    year_from: 1880,
    year_to: 1890,
  });
  expectInvalid(result, '1957–1972', 'years_outside_coverage');
  expect(result.structuredContent).toMatchObject({
    error: { data: { year_from: 1957, year_to: 1972 } },
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('searches before a descriptive Connecticut marriage span and qualifies a genuine empty result', async () => {
  const fetch = mockFetch((url) => {
    expect(url.searchParams.get('$where')).toContain("between '1880' and '1890'");
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const result = await runToolContract(searchRecordsTool, {
    source: 'ct_marriages',
    last_name: 'Example',
    year_from: 1880,
    year_to: 1890,
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({ total: 0, records: [] });
  expect(resultText(result)).toContain('outside the catalogue span');
  expect(resultText(result)).toContain('1897–2001');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('rejects impossible venue and year scopes before any provider request', async () => {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'http');
  vi.spyOn(Date.prototype, 'getUTCFullYear').mockReturnValue(2026);
  const fetch = mockFetch((url) => (url.searchParams.has('$offset') ? [] : [{ matches: '0' }]));
  const name = { first_name: 'Ada' };
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      ...name,
      source: 'nyc_deaths',
      year_from: 1700,
      year_to: 1800,
    }),
    '1862',
    'years_outside_coverage',
  );
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      ...name,
      source: 'nyc_marriages',
      year_from: 1930,
      year_to: 1937,
    }),
    '1925',
    'years_outside_privacy',
  );
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      ...name,
      source: 'nyc_marriages',
      place: 'New York',
    }),
    'Manhattan',
    'unsupported_place',
  );
  expect(fetch).not.toHaveBeenCalled();
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  const result = await runToolContract(searchRecordsTool, {
    ...name,
    source: 'nyc_marriages',
    year_from: 1930,
    year_to: 1937,
  });
  expectParity(result);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('finds both marriage rows by certificate and normalizes Brooklyn for count and page', async () => {
  const fetch = mockFetch((url) => {
    const where = url.searchParams.get('$where');
    expect(where).toContain("number = '39A'");
    expect(where).toContain("upper(county) = 'KINGS'");
    expect(where).toContain("year between '1866' and '1866'");
    expect(where).not.toContain('first_name');
    if (!url.searchParams.has('$offset')) return [{ matches: '2' }];
    const names = [
      { first_name: 'Ada', last_name: 'Fixture' },
      { first_name: 'Ada', last_name: 'Example' },
    ];
    return names
      .map((name) => ({ ...name, year: '1866', number: '39A', county: 'KINGS' }))
      .slice(Number(url.searchParams.get('$offset')), Number(url.searchParams.get('$offset')) + 1);
  });
  const args = {
    source: 'nyc_marriages',
    certificate_number: '39A',
    place: 'Brooklyn',
    year_from: 1866,
    year_to: 1866,
    limit: 1,
  };
  const first = await runToolContract(searchRecordsTool, args);
  expectParity(first);
  expect(first.structuredContent).toMatchObject({
    total: 2,
    has_more: true,
    next_offset: 1,
    records: [
      { event_place: 'KINGS', details: { number: '39A' }, persons: [{ name: 'Ada Fixture' }] },
    ],
  });
  const second = await runToolContract(searchRecordsTool, { ...args, offset: 1 });
  expectParity(second);
  expect(second.structuredContent).toMatchObject({
    total: 2,
    has_more: false,
    records: [{ persons: [{ name: 'Ada Example' }] }],
  });
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('combines a given name and Soundex and requires scope for a nameless certificate request', async () => {
  const fetch = mockFetch((url) => {
    const where = url.searchParams.get('$where');
    expect(where).toContain("upper(first_name) = 'ADA'");
    expect(where).toContain("upper(soundex) = 'K400'");
    expect(where).not.toContain('last_name');
    return url.searchParams.has('$offset')
      ? [{ first_name: 'Ada', last_name: 'Kelley', soundex: 'K400' }]
      : [{ matches: '1' }];
  });
  const source = 'nyc_deaths';
  const result = await runToolContract(searchRecordsTool, {
    source,
    first_name: 'Ada',
    soundex: 'k400',
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    total: 1,
    records: [{ details: { soundex: 'K400' }, persons: [{ name: 'Ada Kelley' }] }],
  });
  const missingScope = await runToolContract(searchRecordsTool, {
    source,
    certificate_number: '39A',
    place: 'Brooklyn',
    year_from: 1900,
    year_to: 1901,
  });
  expectInvalid(missingScope, 'single year', 'certificate_scope_required');
  expect(resultText(missingScope)).toContain('set year_from and year_to to the same year');
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source,
      certificate_number: '39A',
      year_from: 1900,
      year_to: 1900,
    }),
    'requires a borough',
    'certificate_scope_required',
  );
  expectInvalid(
    await runToolContract(searchRecordsTool, { source, soundex: 'K400' }),
    'Supply a name',
  );
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'ct_deaths',
      first_name: 'Ada',
      soundex: 'K400',
    }),
    'soundex',
    'unsupported_filter',
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});
