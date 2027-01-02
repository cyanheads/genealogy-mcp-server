/** @fileoverview Contract checks for VPRS 30, ACT marriages and Acadian parish registers. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { trialReader } from '../../src/services/prov/trial-brief.js';
import { expectInvalid, expectParity, mockFetch, search } from './fixtures.js';

beforeEach(() => vi.stubEnv('MCP_TRANSPORT_TYPE', 'http'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const trials = 'vic_criminal_trials';
const parish = 'ns_acadian_parish';
const marriage = 'act_marriages';
const year = new Date().getUTCFullYear();
const smith = {
  series_id: '30',
  citation: 'VPRS 30/P0019, Smith, James and Leggatt, Kate',
  date_range: ['1882'],
  'description.a1_description_1': 'Smith, James and Leggatt, Kate',
};
const stanley = {
  series_id: '30',
  citation: 'VPRS 30/P0029, 1-14-13A',
  date_range: ['1842-08-16T00:00:00Z'],
  'description.a1_description_1': '1-14-13A',
  'description.a1_description_2': 'JOHN SMITH, ALIAS JOHN STANLEY',
  'description.a1_description_3': 'Horse stealing',
};
const ambiguous = {
  series_id: '30',
  date_range: ['[1842-05-11 TO 1842-05-15]'],
  'description.a1_description_1': 'NCR 165',
  'description.a1_description_2': 'JONATHAN SMITH JAMES SMITH MARY SMITH',
};

it('searches both PROV trial layouts and keeps name pairs, aliases and raw transcriptions distinct', async () => {
  const requests: string[] = [];
  mockFetch((url) => {
    requests.push(url.searchParams.get('q') ?? '');
    return { response: { numFound: 3, docs: [smith, stanley, ambiguous] } };
  });
  const query = { source: trials, last_name: 'Smith' };
  const result = await search({ ...query, year_from: 1842, year_to: 1882, limit: 3000 });
  expect(result.total).toBe(3);
  expect(result.limit).toBe(2000);
  expect(result.records[0]).toMatchObject({
    persons: [
      { name: 'James Smith', role: 'accused' },
      { name: 'Kate Leggatt', role: 'accused' },
    ],
    details: { a1_description_1: 'Smith, James and Leggatt, Kate' },
    url: 'https://prov.vic.gov.au/archive/VPRS30',
  });
  expect(result.records[1]).toMatchObject({
    persons: [
      { name: 'JOHN SMITH', role: 'accused' },
      { name: 'JOHN STANLEY', role: 'alias' },
    ],
    event_date: { raw: '1842-08-16' },
    details: { case_number: '1-14-13A', a1_description_3: 'Horse stealing' },
  });
  expect(result.records[2]).toMatchObject({
    persons: [],
    event_date: { raw: '1842-05-11 to 1842-05-15' },
    details: { case_number: 'NCR 165', a1_description_2: 'JONATHAN SMITH JAMES SMITH MARY SMITH' },
  });
  expect(result.notices?.join(' ')).toContain('without separators');
  expect(requests[0]).toContain('series_id:(30) AND category:Item');
  expect(requests[0]).toContain('description.a1_description_1:("SMITH")');
  expect(requests[0]).toContain('description.a1_description_2:("SMITH")');
  expect(requests[0]).toContain(
    `date_range:[1842 TO 1882] AND NOT start_dt:1753 AND end_dt:[* TO ${year - 101}]`,
  );
  expect((await search({ ...query, first_name: 'Kate' })).total).toBe(0);
  expect((await search({ ...query, first_name: 'Kate', last_name: 'Leggatt' })).total).toBe(1);
  expect((await search({ ...query, first_name: 'John', last_name: 'Stanley' })).total).toBe(1);
  expectInvalid(
    await runToolContract(searchRecordsTool, { ...query, year_from: year - 100 }),
    'Historical privacy',
    'years_outside_privacy',
  );
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
  await search({ ...query, year_from: year - 100 });
  expect(requests.at(-1)).not.toContain('end_dt:');
});

it('counts matching files across upstream pages and applies offsets after local filtering', async () => {
  const starts: string[] = [];
  mockFetch((url) => {
    const start = url.searchParams.get('start') ?? '';
    starts.push(start);
    return {
      response: {
        numFound: 3,
        docs: start === '0' ? [smith] : start === '1' ? [stanley] : [ambiguous],
      },
    };
  });
  const query = { source: trials, last_name: 'Smith', first_name: 'James', limit: 1 };
  expect(await search({ ...query, offset: 1 })).toMatchObject({
    total: 2,
    has_more: false,
    records: [{ details: { case_number: 'NCR 165' } }],
  });
  expect(starts).toEqual(['0', '1', '2']);
  expect((await search({ ...query, offset: 2 })).records).toEqual([]);
});

it('preserves bracketed accused, real month-named accused, and dated case numbers in VPRS 30', async () => {
  const realAccusedDocs = [
    {
      series_id: '30',
      citation: 'VPRS 30/P0000, 436',
      date_range: ['1893'],
      'description.a1_description_1': '436',
      'description.a1_description_2': '[William Bodger]',
      'description.a1_description_3': 'SET FOUR',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0000, 346',
      date_range: ['1896'],
      'description.a1_description_1': '346',
      'description.a1_description_2': "[Blake O'Neil & George Whitaker]",
      'description.a1_description_3': 'SET FOUR',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 1-9A-3',
      date_range: ['[1845-02-17 TO 1845-02-22]'],
      'description.a1_description_1': '1-9A-3',
      'description.a1_description_2': 'WILLIAM MAY',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 1-101-8',
      date_range: ['1851-03-17T00:00:00Z'],
      'description.a1_description_1': '1-101-8',
      'description.a1_description_2': 'GEORGE MAY SMITH',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 2-57-12',
      date_range: ['1854-10-19T00:00:00Z'],
      'description.a1_description_1': '2-57-12',
      'description.a1_description_2': 'WILLIAM WILLIAMS JOHN MAY',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 3-217-8',
      date_range: ['[1859-07-15 TO 1859-07-20]'],
      'description.a1_description_1': '3-217-8',
      'description.a1_description_2': 'WILLIAM VAUGHAN MAY COOK',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, NCR 1036',
      date_range: ['1853-07-14T00:00:00Z'],
      'description.a1_description_1': 'NCR 1036',
      'description.a1_description_2': 'EDWARD AMER MAY AMER',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 3-272-16 3-272-17 3-272-18',
      date_range: ['1859-12-16T00:00:00Z'],
      'description.a1_description_1': '3-272-16 3-272-17 3-272-18',
      'description.a1_description_2': 'AUGUST SCHMIDT',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 3-293-26',
      date_range: ['1860-03-01T00:00:00Z'],
      'description.a1_description_1': '3-293-26',
      'description.a1_description_2': 'AH JUNE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, NCR 765 1-159-33 Aug 1852',
      date_range: ['1852-11-09T00:00:00Z'],
      'description.a1_description_1': 'NCR 765 1-159-33 Aug 1852',
      'description.a1_description_2': 'JOSEPH BARKER',
    },
  ];
  mockFetch((url) => {
    if (url.hostname !== 'api.prov.vic.gov.au') throw new Error(`Unexpected host ${url.hostname}`);
    return { response: { numFound: realAccusedDocs.length, docs: realAccusedDocs } };
  });

  const bodger = await search({ source: trials, last_name: 'Bodger' });
  expect(bodger.total).toBe(1);
  expect(bodger.records[0]?.persons).toEqual([{ name: 'William Bodger', role: 'accused' }]);

  const whitaker = await search({ source: trials, last_name: 'Whitaker' });
  expect(whitaker.total).toBe(1);
  expect(whitaker.records[0]?.persons).toEqual([
    { name: "Blake O'Neil", role: 'accused' },
    { name: 'George Whitaker', role: 'accused' },
  ]);

  const barker = await search({ source: trials, last_name: 'Barker' });
  expect(barker.total).toBe(1);
  expect(barker.records[0]).toMatchObject({
    persons: [{ name: 'JOSEPH BARKER', role: 'accused' }],
    details: { case_number: 'NCR 765 1-159-33 Aug 1852' },
  });

  const may = await search({ source: trials, last_name: 'May' });
  expect(may.total).toBe(5);
  expect(may.records.map((r) => r.details.a1_description_2)).toEqual([
    'WILLIAM MAY',
    'GEORGE MAY SMITH',
    'WILLIAM WILLIAMS JOHN MAY',
    'WILLIAM VAUGHAN MAY COOK',
    'EDWARD AMER MAY AMER',
  ]);
  expect(may.notices?.join(' ')).toContain('without separators');

  const smithMay = await search({ source: trials, first_name: 'George May', last_name: 'Smith' });
  expect(smithMay.total).toBe(1);
  expect(smithMay.records[0]?.persons).toEqual([{ name: 'GEORGE MAY SMITH', role: 'accused' }]);

  const august = await search({ source: trials, first_name: 'August' });
  expect(august.total).toBe(1);
  expect(august.records[0]?.persons).toEqual([{ name: 'AUGUST SCHMIDT', role: 'accused' }]);

  const june = await search({ source: trials, last_name: 'June' });
  expect(june.total).toBe(1);
  expect(june.records[0]?.persons).toEqual([{ name: 'AH JUNE', role: 'accused' }]);
});

it('rejects VPRS 30 sitting dates, digit-bearing archival notes, and unavailable boilerplate without falling back to court headings', async () => {
  const unavailableBoilerplate =
    'Online description unavailable. Use the record date range (if one exists) or the consignment date range to determine if this record may be of interest or contact PROV to see if a paper listing is available.';
  const corpus = [
    ...[
      'January 1859',
      'February 1859',
      'April 1859',
      'July 1859',
      'September 1859',
      'October 1859',
      'November 1859',
    ].map((monthYear, index) => ({
      series_id: '30',
      citation: `VPRS 30/P0029, ${index + 30} Melbourne Criminal Court`,
      date_range: ['1859'],
      'description.a1_description_1': `${index + 30} Melbourne Criminal Court`,
      'description.a1_description_2': monthYear,
      'description.a1_description_3': 'SET THREE',
    })),
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 21 Melbourne Criminal Court',
      date_range: ['1859'],
      'description.a1_description_1': '21 Melbourne Criminal Court',
      'description.a1_description_2': 'March 1859',
      'description.a1_description_3': 'SET THREE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, Q v William Jones Melbourne',
      date_range: ['1869'],
      'description.a1_description_1': 'Q v William Jones Melbourne',
      'description.a1_description_2': 'March 1869',
      'description.a1_description_3': 'SET THREE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 1 Melbourne Criminal Court',
      date_range: ['1875'],
      'description.a1_description_1': '1 Melbourne Criminal Court',
      'description.a1_description_2': 'December 1875',
      'description.a1_description_3': 'SET THREE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 2 Melbourne Criminal Court',
      date_range: ['1875'],
      'description.a1_description_1': '2 Melbourne Criminal Court',
      'description.a1_description_2': '6 December 1875',
      'description.a1_description_3': 'SET THREE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 3 Melbourne Criminal Court',
      date_range: ['1975'],
      'description.a1_description_1': '3 Melbourne Criminal Court',
      'description.a1_description_2': '23 December 1975',
      'description.a1_description_3': 'SET THREE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 10 Melbourne Criminal Court',
      date_range: ['1854'],
      'description.a1_description_1': '10 Melbourne Criminal Court',
      'description.a1_description_2': 'May 1854',
      'description.a1_description_3': 'SET THREE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 11 Melbourne Criminal Court',
      date_range: ['1875'],
      'description.a1_description_1': '11 Melbourne Criminal Court',
      'description.a1_description_2': 'August 1875',
      'description.a1_description_3': 'SET THREE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 12 Melbourne Criminal Court',
      date_range: ['1875'],
      'description.a1_description_1': '12 Melbourne Criminal Court',
      'description.a1_description_2': '5 August 1875',
      'description.a1_description_3': 'SET THREE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 13 Melbourne Criminal Court',
      date_range: ['1875'],
      'description.a1_description_1': '13 Melbourne Criminal Court',
      'description.a1_description_2': '25 August 1875',
      'description.a1_description_3': 'SET THREE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 14 Melbourne Criminal Court',
      date_range: ['1860'],
      'description.a1_description_1': '14 Melbourne Criminal Court',
      'description.a1_description_2': 'June 1860',
      'description.a1_description_3': 'SET THREE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 18 Melbourne Criminal Court',
      date_range: ['1888'],
      'description.a1_description_1': '18 Melbourne Criminal Court',
      'description.a1_description_2': '1888',
      'description.a1_description_3': 'SET THREE',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0000, 361',
      date_range: ['1910'],
      'description.a1_description_1': '361',
      'description.a1_description_2': '[Inc: Aug 1910 Newspapers]',
      'description.a1_description_3': 'SET FOUR',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0000, Unknown',
      date_range: ['1906'],
      'description.a1_description_1': 'Unknown',
      'description.a1_description_2':
        '[Witness List: Hamilton Supreme Court Court-Jury Panel 27 Apr 1906]',
      'description.a1_description_3': 'SET FOUR',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0000, 323',
      date_range: ['1912'],
      'description.a1_description_1': '323',
      'description.a1_description_2': '[Maps relating to unknown case+T33145',
      'description.a1_description_3': 'SET FOUR',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0000, 361',
      date_range: ['1937'],
      'description.a1_description_1': '361',
      'description.a1_description_2': 'REFER TO FILE 5/1938',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0000, 424',
      date_range: ['1946'],
      'description.a1_description_1': '424',
      'description.a1_description_2': 'part 1',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 5-100-39',
      date_range: ['[1753 TO 3000]'],
      'description.a1_description_1': '5-100-39',
      'description.a1_description_2': '0',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0000, Not described',
      date_range: ['[1753 TO 3000]'],
      'description.a1_description_1': unavailableBoilerplate,
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 1-9A-3',
      date_range: ['[1845-02-17 TO 1845-02-22]'],
      'description.a1_description_1': '1-9A-3',
      'description.a1_description_2': 'WILLIAM MAY',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 1-101-8',
      date_range: ['1851-03-17T00:00:00Z'],
      'description.a1_description_1': '1-101-8',
      'description.a1_description_2': 'GEORGE MAY SMITH',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 2-57-12',
      date_range: ['1854-10-19T00:00:00Z'],
      'description.a1_description_1': '2-57-12',
      'description.a1_description_2': 'WILLIAM WILLIAMS JOHN MAY',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 4-105-3',
      date_range: ['1861-06-15T00:00:00Z'],
      'description.a1_description_1': '4-105-3',
      'description.a1_description_2': 'THOMAS MAYS',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 3-272-16 3-272-17 3-272-18',
      date_range: ['1859-12-16T00:00:00Z'],
      'description.a1_description_1': '3-272-16 3-272-17 3-272-18',
      'description.a1_description_2': 'AUGUST SCHMIDT',
    },
    {
      series_id: '30',
      citation: 'VPRS 30/P0029, 3-293-26',
      date_range: ['1860-03-01T00:00:00Z'],
      'description.a1_description_1': '3-293-26',
      'description.a1_description_2': 'AH JUNE',
    },
  ];

  // Serve the corpus across 2 Solr pages to exercise multi-page counting and offset slicing.
  const pageSize = 12;
  mockFetch((url) => {
    if (url.hostname !== 'api.prov.vic.gov.au') throw new Error(`Unexpected host ${url.hostname}`);
    const start = Number(url.searchParams.get('start') ?? '0');
    return {
      response: {
        numFound: corpus.length,
        docs: corpus.slice(start, start + pageSize),
      },
    };
  });

  for (const name of [
    'January',
    'February',
    'March',
    'April',
    'July',
    'September',
    'October',
    'November',
    'December',
    'Newspapers',
    'Panel',
    'Maps',
    'File',
    'Part',
    'Melbourne',
    'Court',
    'Jones',
    'Unknown',
  ]) {
    const miss = await search({ source: trials, last_name: name });
    expect(miss, name).toMatchObject({ total: 0, records: [], has_more: false });
    expect(miss.notices?.join(' '), name).not.toContain('without separators');
  }

  const may = await search({ source: trials, last_name: 'May', limit: 2, offset: 0 });
  expect(may).toMatchObject({ total: 3, has_more: true, next_offset: 2 });
  expect(may.records.map((r) => r.details.a1_description_2)).toEqual([
    'WILLIAM MAY',
    'GEORGE MAY SMITH',
  ]);
  expect(may.notices?.join(' ')).not.toContain('without separators');

  const mayPage2 = await search({ source: trials, last_name: 'May', limit: 2, offset: 2 });
  expect(mayPage2).toMatchObject({ total: 3, has_more: false });
  expect(mayPage2.next_offset).toBeUndefined();
  expect(mayPage2.records.map((r) => r.details.a1_description_2)).toEqual([
    'WILLIAM WILLIAMS JOHN MAY',
  ]);
  expect(mayPage2.notices?.join(' ')).toContain('without separators');

  const august = await search({ source: trials, first_name: 'August' });
  expect(august).toMatchObject({ total: 1, has_more: false });
  expect(august.records[0]?.persons).toEqual([{ name: 'AUGUST SCHMIDT', role: 'accused' }]);
  expect(august.notices?.join(' ')).not.toContain('without separators');

  const june = await search({ source: trials, last_name: 'June' });
  expect(june).toMatchObject({ total: 1, has_more: false });
  expect(june.records[0]?.persons).toEqual([{ name: 'AH JUNE', role: 'accused' }]);
  expect(june.notices?.join(' ')).not.toContain('without separators');

  // Unprotected stdio mode must also reject Online description unavailable boilerplate.
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
  const unprotectedMay = await search({ source: trials, last_name: 'May' });
  expect(unprotectedMay.total).toBe(3);
  const unprotectedPaper = await search({ source: trials, last_name: 'Paper' });
  expect(unprotectedPaper).toMatchObject({ total: 0, records: [], has_more: false });
});

function threadCpuSync(run: () => void) {
  const start = process.threadCpuUsage();
  run();
  const end = process.threadCpuUsage();
  return end.user - start.user + (end.system - start.system);
}

const trialGuardShapes = {
  leading_spaces_boilerplate: (n: number) =>
    `${' '.repeat(Math.max(0, n - 30))}Online description unavailable`,
  near_prefix_line_breaks: (n: number) => `${'Online description \n'.repeat(n / 20)}May`,
  trailing_digit: (n: number) => `${'a'.repeat(Math.max(0, n - 1))}1`,
  breaks_with_month: (n: number) => `${'March \r\n'.repeat(n / 8)}1859`,
};

it.each(Object.entries(trialGuardShapes))(
  'guards VPRS 30 non-person text in linear time for %s',
  (_shape, make) => {
    const read = trialReader({ source: trials, last_name: 'May', limit: 10, offset: 0 });
    for (let n = 10_000; n <= 320_000; n *= 2) {
      const small = make(5_000);
      const large = make(n);
      let base = Infinity;
      let cpu = Infinity;
      for (let pair = 0; pair < 3; pair++) {
        base = Math.min(
          base,
          threadCpuSync(() => {
            read('1-1', small, {});
          }),
        );
        cpu = Math.min(
          cpu,
          threadCpuSync(() => {
            read('1-1', large, {});
          }),
        );
      }
      expect(cpu, `${n} characters`).toBeLessThan(20_000 + 2 * n);
      expect(cpu / Math.max(1, base), `${n} characters`).toBeLessThan((4 * n) / 5_000);
    }
  },
  0,
);

const actRow = {
  registration_number: '80051180',
  party_1_surname: 'KUSKIE',
  party_1_given_names: 'BERNARD',
  party_2_surname: 'FORBES',
  party_2_given_names: 'NANCY VIOLET',
  date_of_marriage: '1942-12-19T00:00:00.000',
};

it('combines ACT name fields per spouse and limits both reads to the protected marriage years', async () => {
  const filters: string[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1750000000 };
    filters.push(url.searchParams.get('$where') ?? '');
    return url.searchParams.has('$offset') ? [actRow] : [{ matches: '1' }];
  });
  const query = { source: marriage, first_name: 'Nancy', last_name: 'Forbes' };
  const result = await search({ ...query, limit: 2500 });
  expect(result).toMatchObject({
    limit: 2000,
    records: [
      {
        event_date: { raw: '1942-12-19', year: 1942 },
        persons: [
          { name: 'BERNARD KUSKIE', role: 'spouse' },
          { name: 'NANCY VIOLET FORBES', role: 'spouse' },
        ],
        details: { registration_number: '80051180' },
      },
    ],
  });
  expect(filters).toHaveLength(2);
  expect(filters[0]).toBe(filters[1]);
  expect(filters[0]).toContain(`date_extract_y(date_of_marriage) between 1930 and ${year - 85}`);
  expect(filters[0]).toMatch(
    /party_1_given_names.*party_1_surname.* OR .*party_2_given_names.*party_2_surname/u,
  );
  expectInvalid(
    await runToolContract(searchRecordsTool, { ...query, year_from: year - 84 }),
    'Historical privacy',
    'years_outside_privacy',
  );
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
  await search(query);
  expect(filters.at(-1)).not.toContain('date_extract_y');
});

const acadian = [
  {
    id: '1',
    acevent: 'Baptism',
    acregbook: '26',
    acregpage: '1',
    acregdate: '1 May 1702',
    acdate: '22 April 1702',
    acname: 'Marie Joseph Prijan',
    acbaptism: 'Marie Joseph Prijan',
    acfather: 'Jean Prijan',
    acmother: 'Andrée Savoye',
    acname1: 'Clement La Pierre',
    acname2: 'Marie Dégre',
  },
  {
    id: '998',
    acevent: 'Marriage',
    acregdate: '30 January 1725',
    acname: 'Charles Pellerin',
    acgroom: 'Charles Pellerin',
    acbride: 'Magdelaine Robichaux',
    acbfather: 'Prudent Robichaux',
    acbmother: 'Henriette Petitpas',
    acfather: 'Etienne Pellerin',
    acnote1: 'brother',
    acname1: 'Baptiste Pellerin',
    acname6: 'Jean Duon',
  },
  {
    id: '2664',
    acevent: 'Baptism',
    acregdate: '12',
    acname: 'François Commo',
    acbaptism: 'François Commo',
  },
  {
    id: '1526',
    acevent: 'Burial',
    acregdate: '9 November 1717',
    acburial: 'François Brossard',
    acname: 'François Brossard',
  },
];
it('uses the parish register date, keeps related dates and witnesses, and searches the same party once', async () => {
  mockFetch((url) =>
    url.pathname.startsWith('/api/views/') ? { rowsUpdatedAt: 1750000000 } : acadian,
  );
  const query = { source: parish };
  const page = await search({ ...query, last_name: 'Prijan', limit: 2500 });
  expect(page).toMatchObject({
    total: 1,
    limit: 1200,
    records: [
      {
        record_type: 'baptism',
        event_date: { day: 1, month: 5, year: 1702 },
        details: { acdate: '22 April 1702', acregbook: '26', acregpage: '1' },
      },
    ],
  });
  expect(page.records[0]?.persons).toContainEqual({ name: 'Clement La Pierre', role: 'godparent' });
  const bride = await search({ ...query, last_name: 'Robichaux', first_name: 'Magdelaine' });
  expect(bride.records[0]?.persons).toEqual(
    expect.arrayContaining([
      { name: 'Magdelaine Robichaux', role: 'bride' },
      { name: 'Prudent Robichaux', role: 'father of bride' },
      { name: 'Etienne Pellerin', role: 'father of groom' },
      { name: 'Jean Duon', role: 'witness' },
    ]),
  );
  expect((await search({ ...query, last_name: 'Robichaux', first_name: 'Prudent' })).total).toBe(1);
  expect((await search({ ...query, last_name: 'Pellerin', first_name: 'Magdelaine' })).total).toBe(
    0,
  );
  expect((await search({ ...query, last_name: 'Pellerin', first_name: 'Baptiste' })).total).toBe(0);
  const partial = { ...query, first_name: 'Francois' };
  expect((await search(partial)).records[0]?.event_date).toEqual({ raw: '12' });
  const dated = await search({ ...partial, year_from: 1702 });
  expect(dated).toMatchObject({
    total: 1,
    records: [
      { record_type: 'burial', persons: [{ name: 'François Brossard', role: 'decedent' }] },
    ],
  });
  expect(dated.notices?.join(' ')).toContain('no readable date');
  expect((await search({ ...partial, offset: 2 })).records).toEqual([]);
});

it('includes all three sources in a scoped discovery call', async () => {
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1750000000 };
    if (url.hostname === 'api.prov.vic.gov.au') return { response: { numFound: 1, docs: [smith] } };
    if (url.hostname === 'data.novascotia.ca') return acadian;
    return url.searchParams.has('$offset') ? [actRow] : [{ matches: '1' }];
  });
  for (const [source, last_name] of [
    [trials, 'Smith'],
    [marriage, 'Kuskie'],
    [parish, 'Prijan'],
  ] as const) {
    const result = await runToolContract(findPersonTool, { sources: [source], last_name });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      records: [{ source, status: 'ok', total: 1 }],
    });
  }
});
