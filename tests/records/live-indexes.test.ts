/** @fileoverview Contract checks for VPRS 30, ACT marriages and Acadian parish registers. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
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
