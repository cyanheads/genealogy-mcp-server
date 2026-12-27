/** @fileoverview Exercise every live Socrata layout through the MCP contract and fetch boundary. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { expectInvalid, expectParity, mockFetch, resultText, search } from './fixtures.js';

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

it('requires a name or scoped certificate before searching a valid year window', async () => {
  const fetch = mockFetch(() => []);
  const result = await runToolContract(searchRecordsTool, {
    source: 'nyc_marriages',
    year_from: 1900,
    year_to: 1901,
  });
  expectInvalid(result, 'Supply a name');
  expect(fetch).not.toHaveBeenCalled();
});

const resourceCalls = (fetch: ReturnType<typeof mockFetch>) =>
  fetch.mock.calls.filter(([url]) => !url.pathname.startsWith('/api/views/'));

it.each([
  ["O'Fixture", '%O%F%I%X%T%U%R%E%'],
  ['St. Fixture', '%S%T%F%I%X%T%U%R%E%'],
  ['Fixtüré', '%F%I%X%T%U%R%E%'],
  ['Fix\\_%ture', '%F%I%X%T%U%R%E%'],
])(
  'tests the letters of %s in order before folding the surname column (#49)',
  async (last_name, pattern) => {
    const fetch = mockFetch((url) =>
      url.pathname.startsWith('/api/views/')
        ? new Response(null, { status: 404 })
        : [{ matches: '0' }],
    );
    const result = await runToolContract(searchRecordsTool, { source: 'ct_marriages', last_name });
    expectParity(result);
    const where = resourceCalls(fetch)[0]?.[0].searchParams.get('$where') ?? '';
    for (const column of ['bride_surname', 'groom_surname'])
      expect(where).toContain(
        `(unaccent(upper(trim(${column}))) like '${pattern}' AND replace(replace(`,
      );
  },
);

it('compares the literal given-name term and trims padded index name fields', async () => {
  const fetch = mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    const where = url.searchParams.get('$where');
    const literalPrefix = "substring(upper(trim(decedent_fn)),1,length('A_%'' ')) = 'A_%'' '";
    const paddedNameMatches =
      where?.includes(literalPrefix) &&
      where.includes('unaccent(upper(trim(decedent_ln)))') &&
      where.includes("'FIXTURE'");
    if (!url.searchParams.has('$offset')) return [{ matches: paddedNameMatches ? '1' : '0' }];
    return paddedNameMatches
      ? [{ decedent_fn: "A_%' E.   ", decedent_ln: 'FIXTURE   ', data_year: '1963' }]
      : [];
  });
  const result = await runToolContract(searchRecordsTool, {
    source: 'ny_deaths',
    first_name: "a_%'",
    last_name: 'fixture',
    year_from: 1963,
    year_to: 1963,
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    total: 1,
    records: [{ persons: [{ name: "A_%' E. FIXTURE" }] }],
  });
  const calls = resourceCalls(fetch);
  expect(calls.map(([url]) => url.searchParams.get('$where'))).toEqual([
    expect.any(String),
    calls[0]?.[0].searchParams.get('$where'),
  ]);
});

it('matches a VA state name and preserves the same-named city across pages', async () => {
  const fetch = mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
    const where = url.searchParams.get('$where');
    const cityMatches = where?.includes("upper(city) = 'WASHINGTON'");
    const stateMatches = where?.includes("upper(state) = 'WA'");
    const rows = [
      ...(cityMatches ? [{ city: 'WASHINGTON', state: 'IN' }] : []),
      ...(stateMatches ? [{ city: 'SPOKANE', state: 'WA' }] : []),
    ];
    const offset = url.searchParams.get('$offset');
    return offset === null ? [{ matches: String(rows.length) }] : rows.slice(+offset, +offset + 1);
  });
  const args = { source: 'va_gravesites', last_name: 'Fixture', place: ' washington ', limit: 1 };
  const first = await runToolContract(searchRecordsTool, args);
  expectParity(first);
  expect(first.structuredContent).toMatchObject({
    total: 2,
    next_offset: 1,
    records: [{ event_place: 'WASHINGTON, IN' }],
  });
  const second = await runToolContract(searchRecordsTool, { ...args, offset: 1 });
  expectParity(second);
  expect(second.structuredContent).toMatchObject({
    total: 2,
    has_more: false,
    records: [{ event_place: 'SPOKANE, WA' }],
  });
  const past = await runToolContract(searchRecordsTool, { ...args, offset: 2 });
  expectParity(past);
  expect(resultText(past)).toContain('Restart at offset 0');
  expect(resultText(past)).not.toContain('Place matched against');
  const calls = resourceCalls(fetch);
  expect(calls.map(([url]) => url.searchParams.get('$where'))).toEqual(
    Array.from({ length: 6 }, () => calls[0]?.[0].searchParams.get('$where')),
  );
});

it.each([
  ['District of Columbia', 'DC'],
  ['Puerto Rico', 'PR'],
  ['Guam', 'GU'],
  ['Virgin Islands', 'VI'],
  ['U.S. Virgin Islands', 'VI'],
  ['American Samoa', 'AS'],
  ['Northern Mariana Islands', 'MP'],
])(
  'matches VA cemetery state for %s and %s without changing the city comparison',
  async (name, code) => {
    const fetch = mockFetch((url) => {
      const where = url.searchParams.get('$where');
      const rows = [
        ...(where?.includes(`upper(city) = '${name.toUpperCase()}'`)
          ? [{ city: name, state: 'CA' }]
          : []),
        ...(where?.includes(`upper(state) = '${code}'`) ? [{ city: 'Fixture', state: code }] : []),
      ];
      return url.searchParams.has('$offset') ? rows : [{ matches: String(rows.length) }];
    });
    const input = { source: 'va_gravesites', last_name: 'Fixture' };
    const byCode = await runToolContract(searchRecordsTool, { ...input, place: code });
    const byName = await runToolContract(searchRecordsTool, {
      ...input,
      place: name.toLowerCase(),
    });
    expectParity(byCode);
    expectParity(byName);
    expect(byCode.structuredContent).toMatchObject({
      total: 1,
      records: [{ event_place: `Fixture, ${code}` }],
    });
    expect(byName.structuredContent).toMatchObject({
      total: 2,
      records: [{ event_place: `${name}, CA` }, { event_place: `Fixture, ${code}` }],
    });
    const predicates = fetch.mock.calls.map(([url]) => url.searchParams.get('$where'));
    expect(predicates[0]).toBe(predicates[1]);
    expect(predicates[2]).toBe(predicates[3]);
  },
);

it('names the VA place fields when a filtered search returns no matches', async () => {
  mockFetch((url) =>
    url.pathname.startsWith('/api/views/')
      ? new Response(null, { status: 404 })
      : url.searchParams.has('$offset')
        ? []
        : [{ matches: '0' }],
  );
  const result = await runToolContract(searchRecordsTool, {
    source: 'va_gravesites',
    last_name: 'Fixture',
    place: 'Fixture',
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    total: 0,
    notices: expect.arrayContaining([
      'Place matched against cemetery city, state/district/territory (name or USPS code), or city, state.',
    ]),
  });
});

it.each(cases)(
  'maps the %s layout, page and published reference',
  async (source, endpoint, kind, first, last, date, raw, place, role, cap) => {
    const [host, dataset] = endpoint.split('/');
    const placeValue = place === 'county' ? 'Kings' : 'Fixture County';
    const fetch = mockFetch((url) => {
      if (url.pathname === `/api/views/${dataset}.json`) return { rowsUpdatedAt: 1700000000 };
      expect(url.href.split('?')[0]).toBe(`https://${host}/resource/${dataset}.json`);
      const where = url.searchParams.get('$where');
      const surname = endpoint.startsWith('data.cityofnewyork.us/') ? last : `trim(${last})`;
      expect(where).toContain(
        `(upper(trim(${first})) = 'ADA' OR substring(upper(trim(${first})),1,length('ADA ')) = 'ADA ')`,
      );
      expect(where).toContain(`unaccent(upper(${surname}))`);
      expect(where).toContain("'OFIXTURE'");
      if (place) expect(where).toContain(`upper(${place}) = '${placeValue.toUpperCase()}'`);
      if (source === 'ct_marriages') {
        expect(where).toContain(
          "substring(upper(trim(groom_first_name)),1,length('ADA ')) = 'ADA ')",
        );
        expect(where).toContain('unaccent(upper(trim(groom_surname)))');
      }
      if (source === 'ct_divorces') {
        expect(where).toContain(
          "substring(upper(trim(husb_first_name_s)),1,length('ADA ')) = 'ADA ')",
        );
        expect(where).toContain('unaccent(upper(trim(husband_surname)))');
      }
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
    const calls = resourceCalls(fetch);
    expect(calls.map(([url]) => url.searchParams.get('$where'))).toEqual([
      expect.any(String),
      calls[0]?.[0].searchParams.get('$where'),
    ]);
  },
);

it('counts only unambiguous terminal divorce years across upstream pages', async () => {
  const fetch = mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    expect(url.pathname).toBe('/resource/nec2-j5qx.json');
    expect(url.searchParams.get('$where')).toContain("between '1880' and '1920'");
    expect(url.searchParams.get('$limit')).toBe('5000');
    const valid = { wife_former_name: 'Fixture', date_of_divorce: ' 03/04/1900 ' };
    if (url.searchParams.get('$offset') === '0')
      return [
        valid,
        ...Array.from({ length: 4999 }, () => ({ ...valid, date_of_divorce: '1899 or 1900' })),
      ];
    expect(url.searchParams.get('$offset')).toBe('5000');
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
  expect(resourceCalls(fetch)).toHaveLength(2);
});

it('filters protected event years and distinguishes empty matches from an offset past the end', async () => {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'http');
  const cutoff = new Date().getUTCFullYear() - 101;
  const fetch = mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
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
  expect(resourceCalls(fetch)).toHaveLength(4);
});

it('keeps the exact year and borough in direct record searches', async () => {
  const fetch = mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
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
  expect(resourceCalls(fetch)).toHaveLength(2);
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
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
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
  expect(resourceCalls(fetch)).toHaveLength(2);
});

it('rejects impossible venue and year scopes before any provider request', async () => {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'http');
  vi.spyOn(Date.prototype, 'getUTCFullYear').mockReturnValue(2026);
  const fetch = mockFetch((url) =>
    url.pathname.startsWith('/api/views/')
      ? new Response(null, { status: 404 })
      : url.searchParams.has('$offset')
        ? []
        : [{ matches: '0' }],
  );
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
      place: 'Albany',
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
  expect(resourceCalls(fetch)).toHaveLength(2);
});

it('finds both marriage rows by certificate and normalizes Brooklyn for count and page', async () => {
  const fetch = mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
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
  expect(resourceCalls(fetch)).toHaveLength(4);
});

it('combines a given name and Soundex and requires scope for a nameless certificate request', async () => {
  const fetch = mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    const where = url.searchParams.get('$where');
    expect(where).toContain("upper(trim(first_name)) = 'ADA'");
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
  expect(resourceCalls(fetch)).toHaveLength(2);
});

it('stops the page read when the count read fails the search', async () => {
  let pageSignal: AbortSignal | undefined;
  let pageStarted = () => {};
  const started = new Promise<void>((resolve) => {
    pageStarted = resolve;
  });
  vi.stubGlobal('fetch', (url: URL, options: RequestInit) => {
    if (url.pathname.startsWith('/api/views/'))
      return Promise.resolve(new Response(null, { status: 404 }));
    if (!url.searchParams.has('$offset'))
      return started.then(() => new Response('Rejected', { status: 400 }));
    pageSignal = options.signal ?? undefined;
    pageStarted();
    return new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
        once: true,
      });
    });
  });
  const result = await runToolContract(searchRecordsTool, {
    source: 'ct_deaths',
    last_name: 'Fixture',
  });
  expect(result).toMatchObject({
    isError: true,
    structuredContent: { error: { data: { reason: 'upstream_rejected' } } },
  });
  expect(pageSignal?.aborted).toBe(true);
});

it('folds Socrata surname punctuation, accents, spaces, and trailing suffixes while keeping negative controls strict', async () => {
  const wheres: string[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    if (!url.searchParams.has('$offset')) {
      wheres.push(url.searchParams.get('$where') ?? '');
      return [{ matches: '0' }];
    }
    return [];
  });
  for (const variant of ["O'Brien", 'O’Brien', 'OBrien', 'O Brien', 'O-Brien']) {
    const res = await runToolContract(searchRecordsTool, {
      source: 'nyc_deaths',
      last_name: variant,
    });
    expectParity(res);
  }
  expect(new Set(wheres).size).toBe(1);
  expect(wheres[0]).toContain(
    "in ('OBRIEN', 'OBRIENJR', 'OBRIENSR', 'OBRIENII', 'OBRIENIII', 'OBRIENIV')",
  );
  expect(wheres[0]).toContain("upper(last_name) like '% JR'");
  expect(wheres[0]).toContain("upper(last_name) like '% II'");
  // Negative control: Pal requires either exact fold 'PAL' or a space-separated suffix, never matching PALII.
  wheres.length = 0;
  await runToolContract(searchRecordsTool, { source: 'nyc_deaths', last_name: 'Pal' });
  expect(wheres[0]).toContain("= 'PAL' OR upper(last_name) like '% JR'");
  // Accented surnames fold and also keep an exact uppercase fallback for unaccented-vs-accented parity.
  wheres.length = 0;
  await runToolContract(searchRecordsTool, { source: 'ct_deaths', last_name: 'Blasé' });
  expect(wheres[0]).toContain("'BLASE'");
  expect(wheres[0]).toContain("OR upper(trim(lastname)) = 'BLASÉ'");
  // Given-name accent and curly-quote folding keeps an exact fallback when folding changed the term.
  wheres.length = 0;
  await runToolContract(searchRecordsTool, {
    source: 'nyc_deaths',
    first_name: 'José',
    last_name: 'García',
  });
  expect(wheres[0]).toContain("upper(trim(first_name)) = 'JOSE'");
  expect(wheres[0]).toContain("upper(trim(first_name)) = 'JOSÉ'");
  expect(wheres[0]).toContain("'GARCIA'");
  expect(wheres[0]).toContain("OR upper(last_name) = 'GARCÍA'");
});

it('handles US city-and-state places across VA, Connecticut, and NYC indexes', async () => {
  const wheres: string[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    if (!url.searchParams.has('$offset')) {
      wheres.push(url.searchParams.get('$where') ?? '');
      return [{ matches: '0' }];
    }
    return [];
  });
  // VA: City, State matches city AND state alongside the full string.
  for (const [place, city, state] of [
    ['CALVERTON, NY', 'CALVERTON', 'NY'],
    ['Calverton, New York', 'CALVERTON', 'NY'],
    ['AYR, SCOTLAND', 'AYR', 'SCOTLAND'],
    ['ACHILL, CO MAYO, IE', 'ACHILL, CO MAYO', 'IE'],
  ] as const) {
    wheres.length = 0;
    const res = await runToolContract(searchRecordsTool, {
      source: 'va_gravesites',
      last_name: 'Fixture',
      place,
    });
    expectParity(res);
    expect(wheres[0]).toContain(`(upper(city) = '${city}' AND upper(state) = '${state}')`);
  }
  // CT: strips trailing CT or Connecticut, preserves village-comma-town and out-of-state places.
  for (const [place, expected] of [
    ['Hartford, CT', 'HARTFORD'],
    ['Hartford, Connecticut', 'HARTFORD'],
    ['HIGHWOOD, HAMDEN', 'HIGHWOOD, HAMDEN'],
    ['Providence, RI', 'PROVIDENCE, RI'],
  ] as const) {
    wheres.length = 0;
    const res = await runToolContract(searchRecordsTool, {
      source: 'ct_deaths',
      last_name: 'Fixture',
      place,
    });
    expectParity(res);
    expect(wheres[0]).toContain(`upper(city) = '${expected}'`);
  }
  // NYC: resolves Brooklyn, NY / The Bronx / Manhattan, NYC; all-boroughs for New York / New York City / NYC.
  for (const [place, county] of [
    ['Brooklyn, NY', 'KINGS'],
    ['Brooklyn, New York', 'KINGS'],
    ['The Bronx', 'BRONX'],
    ['The Bronx, NY', 'BRONX'],
    ['Manhattan, NYC', 'MANHATTAN'],
  ] as const) {
    wheres.length = 0;
    const res = await runToolContract(searchRecordsTool, {
      source: 'nyc_deaths',
      last_name: 'Fixture',
      place,
    });
    expectParity(res);
    expect(wheres[0]).toContain(`upper(county) = '${county}'`);
  }
  for (const allBoroughs of ['New York', 'New York City', 'NYC']) {
    wheres.length = 0;
    const res = await runToolContract(searchRecordsTool, {
      source: 'nyc_deaths',
      last_name: 'Fixture',
      place: allBoroughs,
    });
    expectParity(res);
    expect(wheres[0]).not.toContain('county');
    expect(res.structuredContent).toMatchObject({
      notices: expect.arrayContaining([
        'New York City covers all five boroughs, so the search ran without a borough filter.',
      ]),
    });
  }
  // Certificate lookup without names still requires a specific borough (all-boroughs is rejected).
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'nyc_marriages',
      certificate_number: '39A',
      place: 'New York',
      year_from: 1866,
      year_to: 1866,
    }),
    'requires a borough',
    'certificate_scope_required',
  );
});

it('filters VA gravesites by birth_year_from and birth_year_to across all stored date formats', async () => {
  const wheres: string[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    if (!url.searchParams.has('$offset')) {
      wheres.push(url.searchParams.get('$where') ?? '');
      return [{ matches: '0' }];
    }
    return [];
  });
  const res = await runToolContract(searchRecordsTool, {
    source: 'va_gravesites',
    last_name: 'Fixture',
    birth_year_from: 1898,
    birth_year_to: 1902,
  });
  expectParity(res);
  expect(wheres[0]).toContain(
    "length(trim(d_birth_date)) = 10 AND (substring(trim(d_birth_date),7,4) between '1898' and '1902'",
  );
  expect(wheres[0]).toContain(
    "length(trim(d_birth_date)) = 7 AND (substring(trim(d_birth_date),4,4) between '1898' and '1902'",
  );
  expect(wheres[0]).toContain(
    "length(trim(d_birth_date)) = 4 AND (trim(d_birth_date) between '1898' and '1902'",
  );
  expect(res.structuredContent).toMatchObject({
    notices: expect.arrayContaining([
      'Birth-year filtering excludes index rows without a recorded birth year.',
    ]),
  });
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'va_gravesites',
      last_name: 'Fixture',
      birth_year_from: 1910,
      birth_year_to: 1900,
    }),
    'birth_year_from',
    'reversed_years',
  );
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'nyc_deaths',
      last_name: 'Fixture',
      birth_year_from: 1900,
    }),
    'birth_year_from',
    'unsupported_filter',
  );
});

it('caches live Socrata rowsUpdatedAt for 24h, coalesces reads, and degrades cleanly without caching failures', async () => {
  vi.resetModules();
  const { searchRecordsTool: isolatedTool } = await import(
    '../../src/mcp-server/tools/definitions/search-records.tool.js'
  );
  const realNow = Date.now;
  let offsetMs = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offsetMs);
  let metaCalls = 0;
  let metaReply: () => unknown = () => new Response(null, { status: 503 });
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) {
      metaCalls++;
      return metaReply();
    }
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  // Cold failure omits as_of and does not cache the failure.
  const coldFail = await runToolContract(isolatedTool, {
    source: 'nyc_deaths',
    last_name: 'Fixture',
  });
  expectParity(coldFail);
  expect(coldFail.structuredContent).not.toHaveProperty('as_of');
  expect(metaCalls).toBe(1);

  // Subsequent success populates as_of and caches for 24h.
  metaReply = () => ({ rowsUpdatedAt: Date.UTC(2026, 11, 22) / 1000 });
  const populated = await runToolContract(isolatedTool, {
    source: 'nyc_deaths',
    last_name: 'Fixture',
  });
  expectParity(populated);
  expect(populated.structuredContent).toMatchObject({ as_of: '2026-12-22' });
  expect(metaCalls).toBe(2);

  // Within 24h, metadata is served from cache without another fetch.
  const cached = await runToolContract(isolatedTool, {
    source: 'nyc_deaths',
    last_name: 'Fixture',
  });
  expectParity(cached);
  expect(cached.structuredContent).toMatchObject({ as_of: '2026-12-22' });
  expect(metaCalls).toBe(2);

  // After 24h expiry, a failure falls back to the last cached as_of.
  offsetMs = 86_401_000;
  metaReply = () => new Response(null, { status: 500 });
  const stale = await runToolContract(isolatedTool, {
    source: 'nyc_deaths',
    last_name: 'Fixture',
  });
  expectParity(stale);
  expect(stale.structuredContent).toMatchObject({ as_of: '2026-12-22' });
  expect(metaCalls).toBe(3);

  // Concurrent callers coalesce onto one in-flight metadata fetch and detach from a single caller's abort.
  let resolveMeta = (_res: Response) => {};
  let metaFetchCount = 0;
  vi.stubGlobal('fetch', (url: URL, options: RequestInit) => {
    if (url.pathname.startsWith('/api/views/')) {
      metaFetchCount++;
      return new Promise<Response>((resolve) => {
        resolveMeta = resolve;
      });
    }
    if (options.signal?.aborted) return Promise.reject(options.signal.reason);
    return Promise.resolve(
      Response.json(url.searchParams.has('$offset') ? [] : [{ matches: '0' }]),
    );
  });
  const callerA = new AbortController();
  const pendingA = runToolContract(
    isolatedTool,
    { source: 'ct_deaths', last_name: 'Fixture' },
    { context: { signal: callerA.signal } },
  );
  const pendingB = runToolContract(isolatedTool, { source: 'ct_deaths', last_name: 'Fixture' });
  await Promise.resolve();
  callerA.abort();
  resolveMeta(Response.json({ rowsUpdatedAt: Date.UTC(2026, 5, 1) / 1000 }));
  const [resA, resB] = await Promise.all([pendingA, pendingB]);
  expect(metaFetchCount).toBe(1);
  expect(resA).toMatchObject({ isError: true });
  expectParity(resB);
  expect(resB.structuredContent).toMatchObject({ as_of: '2026-06-01' });
});

it('assigns distinct reasons to cross-field validation errors and marks retry deadline exceeded retryable', async () => {
  expectInvalid(
    await runToolContract(searchRecordsTool, { source: 'nyc_deaths' }),
    'Supply a name',
    'name_required',
  );
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'openarchieven',
      query: 'Ada',
      last_name: 'Fixture',
    }),
    'either a query or name',
    'conflicting_filters',
  );
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'nyc_deaths',
      last_name: 'Fixture',
      year_from: 1920,
      year_to: 1910,
    }),
    'no later',
    'reversed_years',
  );
  // Advancing the clock past the 35s retry deadline after a 503 surfaces retry_deadline_exceeded with recovery hint.
  const realNow = Date.now;
  let clockOffsetMs = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffsetMs);
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    clockOffsetMs = 40_000;
    return new Response(null, { status: 503 });
  });
  const deadline = await runToolContract(searchRecordsTool, {
    source: 'ct_deaths',
    last_name: 'Fixture',
  });
  expect(deadline).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        data: {
          reason: 'retry_deadline_exceeded',
          retryable: true,
          recovery: { hint: 'The source did not answer. Retry in a minute.' },
        },
      },
    },
  });
});

it('keeps the surname of a person called Null', async () => {
  mockFetch((url) =>
    url.searchParams.get('$select')?.startsWith('count(')
      ? [{ matches: '1' }]
      : url.pathname.startsWith('/resource/')
        ? [
            {
              d_first_name: 'Delano',
              d_mid_name: '-',
              d_last_name: 'Null',
              relationship: 'Veteran (Self)',
              v_last_name: 'Null',
              rank: 'N/A',
            },
          ]
        : { rowsUpdatedAt: 1_700_000_000 },
  );
  const { records } = await search({ source: 'va_gravesites', last_name: 'Null' });
  expect(records[0]?.persons).toEqual([{ name: 'Delano Null', role: 'decedent' }]);
  expect(records[0]?.details).toMatchObject({ v_last_name: 'Null' });
  expect(records[0]?.details).not.toHaveProperty('rank');
});
