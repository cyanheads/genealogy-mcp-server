/**
 * @fileoverview Vital index identity, age and place evidence across search and matching.
 * @module tests/records/matching-vitals.test
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import type { GenealogyRecord } from '../../src/services/genealogy/records.js';
import { mirrorProvider } from '../../src/services/mirror/mirror-provider.js';
import { expectInvalid, expectParity, mockFetch, search } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const john = { first_name: 'John', last_name: 'Smith' };
const death = { ...john, county: 'kings', year: '1910', day: '15', month: 'JAN' };

async function matches(sources: string[], person: Record<string, unknown>) {
  const result = await runToolContract(matchRecordsTool, { sources, person });
  expectParity(result);
  return matchRecordsTool.output.parse(result.structuredContent).matches ?? [];
}

function portal(rows: Record<string, string>[]) {
  return mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
    if (!url.searchParams.has('$offset')) return [{ matches: String(rows.length) }];
    return rows;
  });
}

function mirror(records: Record<string, GenealogyRecord[]>) {
  vi.spyOn(mirrorProvider, 'search').mockImplementation(async ({ source, limit, offset }) => {
    const rows = records[source] ?? [];
    return { source, limit, offset, records: rows, total: rows.length, has_more: false };
  });
}

const decedent = {
  record_type: 'death',
  persons: [{ role: 'decedent', name: 'John Smith' }],
  event_date: { raw: '1910-01-15', year: 1910, month: 1, day: 15 },
  event_place: 'kings',
};

it('keeps certificate text ahead of a register position and ignores entry numbers', async () => {
  mirror({
    ny_deaths_pre1957: [
      { ...decedent, details: { certificate_number: '00039A', register_number: '12' } },
      { ...decedent, details: { entry_number: '17' } },
    ],
  });
  const rows = await matches(['ny_deaths_pre1957'], john);
  expect(rows.map((r) => r.document_number)).toEqual(['00039A', undefined]);
});

it('rejects citywide and unknown places for unnamed certificate retrieval', async () => {
  const fetch = portal([]);
  for (const place of ['New York, New York', 'Albany, New York', 'Brooklyn, Queens, NY']) {
    const result = await runToolContract(searchRecordsTool, {
      source: 'nyc_deaths',
      certificate_number: '7',
      year_from: 1910,
      year_to: 1910,
      place,
    });
    expectInvalid(result, 'borough and a single year', 'certificate_scope_required');
  }
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['Canarsie, Brooklyn, New York City, New York, United States', 'kings', 'agrees'],
  ['Staten Island, NYC, NY', 'richmond', 'agrees'],
  ['Manhattan, Kansas', 'manhattan', 'conflicts'],
  ['Manhattan, Brooklyn, NY', 'manhattan', 'conflicts'],
])('checks the full jurisdiction for %s', async (place, county, status) => {
  const fetch = portal([{ ...death, county }]);
  const [row] = await matches(['nyc_deaths'], { ...john, death_place: place });
  expect(row?.comparison.find((c) => c.field === 'death_place')?.status).toBe(status);
  if (status === 'agrees') {
    await search({ ...john, source: 'nyc_deaths', place });
    expect(fetch.mock.calls.at(-1)?.[0].searchParams.get('$where')).toContain(
      `upper(county) = '${county.toUpperCase()}'`,
    );
  }
});

it('compares NYC ages without losing unknown candidates or certificate suffixes', async () => {
  portal(
    ['18 m', '62 y', '1da y', '130 y', '4 1/2', '999 y'].map((age, i) => ({
      ...death,
      age,
      number: `00${i}A`,
    })),
  );
  const rows = await matches(['nyc_deaths'], { ...john, birth_date: '1909' });
  expect(
    rows.map((r) => [
      r.document_number,
      r.comparison.find((c) => c.field === 'birth_date')?.status,
    ]),
  ).toEqual([
    ['000A', 'agrees'],
    ['002A', 'not_recorded'],
    ['003A', 'not_recorded'],
    ['004A', 'not_recorded'],
    ['005A', 'not_recorded'],
    ['001A', 'conflicts'],
  ]);
});

it('keeps both possible ages when the birthday and event share a month of uncertain order', async () => {
  portal([{ ...death, age: '39 y' }]);
  for (const birth_date of ['1870-01', '1871-01']) {
    const [row] = await matches(['nyc_deaths'], { ...john, birth_date });
    expect(row?.comparison).toContainEqual(
      expect.objectContaining({
        field: 'birth_date',
        status: 'agrees',
        note: expect.stringContaining('fits'),
      }),
    );
  }
  const [row] = await matches(['nyc_deaths'], { ...john, birth_date: '1870-01-14' });
  expect(row?.comparison).toContainEqual(
    expect.objectContaining({
      field: 'birth_date',
      status: 'agrees',
      note: expect.stringContaining('40'),
    }),
  );
});

it('uses a damaged inquest age consistently for birth filters and comparisons', async () => {
  portal(
    [
      '38yr -mo -days',
      '45yrs5mos27fays',
      '62yrd',
      '1da y',
      '4 1/2',
      '45-50',
      '38yr or 39yr',
      '3yr 1/2',
      '999yr -mo',
    ].map((age, i) => ({ ...john, age, date_of_death: '1/15/1910', volume_and_page: String(i) })),
  );
  const source = 'santa_clara_inquests';
  const page = await search({ ...john, source, birth_year_from: 1847, birth_year_to: 1872 });
  expect(page.records.map((r) => r.details.estimated_birth_year)).toEqual([
    '1871–1872',
    '1864–1865',
    '1847–1848',
  ]);
  const rows = await matches([source], { ...john, birth_date: '1871' });
  expect(rows[0]?.comparison).toContainEqual(
    expect.objectContaining({ field: 'birth_date', record: '1871–1872', status: 'agrees' }),
  );
});

it('counts completed smaller units before a damaged inquest ending and rejects impossible totals', async () => {
  const ages = [
    '28yr 12mo',
    '28yr 12mo -days',
    '28yrs24mos7fays',
    '28yr 54wk -days',
    '120yr 12mo -days',
    '120yr 12mo',
    '28yr 365d -hours',
    '28yr 12mo or 29yr',
  ];
  portal(
    ages.map((age, i) => ({
      ...john,
      age,
      date_of_death: '1/15/1910',
      volume_and_page: String(i),
    })),
  );
  const page = await search({ ...john, source: 'santa_clara_inquests' });
  expect(page.records.map((r) => r.details.estimated_birth_year)).toEqual([
    '1880–1881',
    '1880–1881',
    '1879–1880',
    '1880–1881',
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  portal(ages.slice(0, 2).map((age) => ({ ...death, age })));
  expect(
    (await search({ source: 'nyc_deaths', ...john })).records.map(
      (r) => r.details.estimated_birth_year,
    ),
  ).toEqual(['1880–1881', undefined]);
});

it('uses completed months and padded state units for New York State', async () => {
  portal(
    [
      ['16', 'Mon'],
      ['52', ' Yrs '],
      ['99', 'Unk'],
    ].map(([age, unit], i) => ({
      decedent_fn: 'John',
      decedent_ln: 'Smith',
      dateof_death: '1966-01-20',
      data_year: '1966',
      decedent_age: age ?? '',
      age_units: unit ?? '',
      stfileno: `0${i}`,
    })),
  );
  const rows = await matches(['ny_deaths'], { ...john, birth_date: '1964' });
  expect(rows.map((r) => r.document_number)).toEqual(['00', '02', '01']);
  expect(rows[0]?.comparison).toContainEqual(
    expect.objectContaining({ field: 'birth_date', status: 'agrees' }),
  );
  expect(rows[0]?.adds).toContainEqual({ field: 'age', value: '16 Mon' });
  expect(rows[2]?.conflicts_count).toBe(1);
});

it.each(['nyc_deaths', 'ny_deaths'])(
  'applies both birth bounds before paging %s',
  async (source) => {
    const city = source === 'nyc_deaths';
    const rows = ['18', '52', '16', '99'].map((value, index) =>
      city
        ? { ...death, age: index === 3 ? '1da y' : `${value} m` }
        : {
            decedent_fn: 'John',
            decedent_ln: 'Smith',
            dateof_death: '1966-01-20',
            data_year: '1966',
            decedent_age: value,
            age_units: index === 3 ? 'Unk' : 'Mon',
          },
    );
    if (city) portal(rows);
    else
      mockFetch((url) => {
        if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
        const where = url.searchParams.get('$where');
        expect(where).toContain("trim(age_units)='Mon'");
        expect(where).toContain('floor(decedent_age/12)');
        expect(where).toContain('>= 1964');
        expect(where).toContain('<= 1965');
        if (!url.searchParams.has('$offset')) return [{ matches: '2' }];
        const offset = Number(url.searchParams.get('$offset'));
        return [rows[0], rows[2]].slice(offset, offset + 1);
      });
    const year = city ? 1908 : 1964;
    const args = { source, ...john, birth_year_from: year, birth_year_to: year, limit: 1 };
    const page = await search(args);
    expect(page).toMatchObject({ total: 2, has_more: true, next_offset: 1 });
    expect(page.records[0]?.details.estimated_birth_year).toBe(`${year}–${year + 1}`);
    expect(page.notices?.join(' ')).toContain('estimated');
    expect(await search({ ...args, offset: 1 })).toMatchObject({ total: 2, has_more: false });
    expect(await search({ ...args, offset: 2 })).toMatchObject({ total: 2, records: [] });
    expectInvalid(
      await runToolContract(searchRecordsTool, { ...args, birth_year_to: year - 1 }),
      'birth_year_from',
      'reversed_years',
    );
  },
);

it('uses an inquest birth estimate without inventing a precise birthday', async () => {
  portal([{ ...john, age: '80yr 1mo 15days', date_of_death: '12/25/1938' }]);
  const [row] = await matches(['santa_clara_inquests'], { ...john, birth_date: '1858' });
  expect(row?.comparison).toContainEqual(
    expect.objectContaining({
      field: 'birth_date',
      status: 'agrees',
      record: expect.stringContaining('1857–1858'),
    }),
  );
});

it.each([
  ['se_deaths', '38 years 5 months', 'decedent', 'agrees'],
  ['se_deaths', '38 years 5 months', 'father', 'not_recorded'],
  ['se_deaths', '38 years 5 months', 'relative', 'not_recorded'],
  ['ro_war_dead', '38 de ani', 'soldier', 'agrees'],
  ['ro_war_dead', '38 ani', 'soldier', 'agrees'],
])('uses %s %s only for the principal (%s)', async (source, age, role, status) => {
  mirror({
    [source]: [{ ...decedent, persons: [{ role, name: 'John Smith' }], details: { age } }],
  });
  const [row] = await matches([source], { ...john, birth_date: '1871' });
  expect(row?.comparison.find((c) => c.field === 'birth_date')?.status).toBe(status);
  if (status === 'not_recorded') expect(row?.adds).toBeUndefined();
});

it('keeps the original document number on each cross-archive copy', async () => {
  mirror({
    mn_deaths: [{ ...decedent, details: {} }],
    ne_deaths: [{ ...decedent, details: { state_file_number: '0023A' } }],
    nj_deaths: [{ ...decedent, details: { state_file_number: '0024' } }],
  });
  const rows = await matches(['mn_deaths', 'ne_deaths', 'nj_deaths'], john);
  expect(rows).toHaveLength(2);
  expect(rows[0]).not.toHaveProperty('document_number');
  expect(rows[0]?.duplicate_records).toMatchObject([
    { source: 'mn_deaths' },
    { source: 'nj_deaths', document_number: '0024' },
  ]);
  expect(rows[1]?.document_number).toBe('0023A');
});

const marriage = { ...john, county: 'KINGS', year: '1910', month: 'JAN', day: '2', number: '39A' };
const partner = { ...marriage, first_name: 'Mary', last_name: 'Jones' };

it('compares the second party as spouse without matching the subject to that party', async () => {
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
    if (!url.searchParams.has('$offset')) return [{ matches: '1' }];
    return url.searchParams.get('$where')?.includes('unaccent')
      ? [marriage]
      : [partner, marriage, partner];
  });
  const [row] = await matches(['nyc_marriages'], { ...john, spouses: ['Mary Jones'] });
  expect(row?.comparison).toContainEqual(
    expect.objectContaining({ field: 'spouse', status: 'agrees', record: 'Mary Jones' }),
  );
  const [unknown] = await matches(['nyc_marriages'], john);
  expect(unknown?.adds).toContainEqual({ field: 'spouse', value: 'Mary Jones' });
});

it.each(['none', 'Not Known', 'not recorded', 'Unk', 'Unknown'])(
  'withholds spouse evidence for a certificate with a name entered as %s',
  async (placeholder) => {
    let primary = marriage;
    mockFetch((url) => {
      if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
      if (!url.searchParams.has('$offset')) return [{ matches: '1' }];
      if (url.searchParams.get('$where')?.includes('unaccent')) return [primary];
      return [marriage, { ...partner, first_name: placeholder }];
    });
    const page = await search({ ...john, source: 'nyc_marriages' });
    expect(page.records[0]?.persons[1]).toEqual({
      name: `${placeholder} Jones`,
      role: 'shares certificate number',
    });
    primary = { ...partner, first_name: placeholder };
    const [row] = await matches(['nyc_marriages'], { last_name: 'Jones', spouses: ['John Smith'] });
    expect(row?.comparison).toContainEqual(
      expect.objectContaining({ field: 'spouse', status: 'not_recorded' }),
    );
  },
);

it('keeps contradictions even on a duplicate spouse name and ignores other boroughs', async () => {
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
    if (!url.searchParams.has('$offset')) return [{ matches: '1' }];
    if (url.searchParams.get('$where')?.includes('unaccent')) return [marriage];
    return [
      marriage,
      partner,
      { ...partner, day: '6' },
      { ...partner, county: 'BRONX', last_name: 'Other' },
    ];
  });
  const page = await search({ ...john, source: 'nyc_marriages', soundex: 'S530' });
  expect(page.records[0]?.persons).toEqual([
    { name: 'John Smith', role: 'registered person' },
    { name: 'Mary Jones', role: 'shares certificate number' },
  ]);
  const [row] = await matches(['nyc_marriages'], { ...john, spouses: ['Mary Jones'] });
  expect(row?.comparison).toContainEqual(
    expect.objectContaining({ field: 'spouse', status: 'not_recorded' }),
  );
  expect(row?.adds?.map((f) => f.field) ?? []).not.toContain('spouse');
});

it('abandons an incomplete certificate page, preserving the base row and notice', async () => {
  const fetch = mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
    if (!url.searchParams.has('$offset')) return [{ matches: '1' }];
    if (url.searchParams.get('$where')?.includes('unaccent')) return [marriage];
    if (url.searchParams.get('$offset') === '0')
      return [marriage, ...Array.from({ length: 4999 }, () => partner)];
    return new Response(null, { status: 400 });
  });
  const page = await search({ ...john, source: 'nyc_marriages' });
  expect(page.records[0]?.persons).toEqual([{ name: 'John Smith', role: 'registered person' }]);
  expect(page.notices?.join(' ')).toContain('incomplete');
  expect(fetch.mock.calls.at(-1)?.[0].searchParams.get('$offset')).toBe('5000');
});

it('batches the largest marriage page with the apostrophe escaped and cutoff intact', async () => {
  const rows = Array.from({ length: 1600 }, (_, i) => ({
    ...marriage,
    number: `0'${i}`,
    year: String(1900 + (i % 30)),
  }));
  const requests: string[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
    if (!url.searchParams.has('$offset')) return [{ matches: '1600' }];
    const where = url.searchParams.get('$where') ?? '';
    if (where.includes('unaccent')) return rows;
    requests.push(url.href);
    return rows
      .filter((row) => where.includes(`'0''${row.number.slice(2)}'`))
      .flatMap((row) => [row, { ...row, first_name: 'Mary' }]);
  });
  const page = await search({ ...john, source: 'nyc_marriages', limit: 1600 });
  expect(page.records).toHaveLength(1600);
  expect(page.records.every((r) => r.persons[1]?.role === 'other party on certificate')).toBe(true);
  expect(requests.length).toBeGreaterThan(1);
  expect(requests.length).toBeLessThan(20);
  for (const url of requests) {
    expect(url.length).toBeLessThanOrEqual(6000);
    expect(new URL(url).searchParams.get('$where')).toContain("county='KINGS' AND year='");
  }
});

it('preserves a recorded birth and ignores age on an undated event', async () => {
  mirror({
    se_deaths: [
      { ...decedent, details: { birth_date: '1870-01-01', age: '38 years 5 months' } },
      { ...decedent, event_date: undefined, details: { age: '38 years 5 months' } },
    ],
  });
  const rows = await matches(['se_deaths'], { ...john, birth_date: '1870' });
  expect(rows[0]?.comparison).toContainEqual(
    expect.objectContaining({ field: 'birth_date', status: 'agrees', record: '1870-01-01' }),
  );
  expect(rows[1]?.comparison).toContainEqual(
    expect.objectContaining({ field: 'birth_date', status: 'not_recorded' }),
  );
});

it('retains the complete spouse lookup when an alternate query repeats the base row', async () => {
  let parties = 0;
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
    if (!url.searchParams.has('$offset')) return [{ matches: '1' }];
    if (url.searchParams.get('$where')?.includes('unaccent')) return [marriage];
    return ++parties === 1 ? new Response(null, { status: 400 }) : [marriage, partner];
  });
  const rows = await matches(['nyc_marriages'], { ...john, middle_name: 'Howard' });
  expect(parties).toBe(2);
  expect(rows).toHaveLength(1);
  expect(rows[0]?.adds).toContainEqual({ field: 'spouse', value: 'Mary Jones' });
});

it('propagates cancellation during optional marriage retrieval', async () => {
  const caller = new AbortController();
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
    if (!url.searchParams.has('$offset')) return [{ matches: '1' }];
    if (url.searchParams.get('$where')?.includes('unaccent')) return [marriage];
    caller.abort(new DOMException('Caller cancelled', 'AbortError'));
    return new Response(null, { status: 400 });
  });
  const result = await runToolContract(
    searchRecordsTool,
    { source: 'nyc_marriages', ...john },
    { context: { signal: caller.signal } },
  );
  expect(result.isError).toBe(true);
  expect(result.content[0]).toMatchObject({ type: 'text', text: expect.stringMatching(/cancel/i) });
});

it('keeps raw compound ages, fractional ages and single-letter units distinct', async () => {
  const ages = [
    '1y3m12 d',
    '14  y',
    '6 w',
    '2 h',
    '14 d',
    '4 1/2 y',
    '1da y',
    '10 min',
    '24 m',
    '0',
    '54 w',
  ];
  portal(ages.map((age) => ({ ...death, age })));
  const page = await search({ source: 'nyc_deaths', ...john });
  expect(page.records.map((r) => r.details.age)).toEqual(ages);
  expect(page.records.map((r) => r.details.estimated_birth_year)).toEqual([
    '1908–1909',
    '1895–1896',
    '1909–1910',
    '1909–1910',
    '1909–1910',
    undefined,
    undefined,
    '1909–1910',
    '1907–1908',
    '1909–1910',
    '1908–1909',
  ]);
});
