/** @fileoverview The Public Record Office Victoria name indexes, through the tool and the fetch boundary. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { surnameSpacings } from '../../src/services/genealogy/name-folding.js';
import { expectInvalid, mockFetch, search } from './fixtures.js';

const cutoff = new Date().getUTCFullYear() - 101;

beforeEach(() => {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type Row = Record<string, unknown>;

/** Answer every search with the same documents and collect each request. */
function serve(docs: Row[], numFound = docs.length) {
  const requests: { url: URL; q: string }[] = [];
  mockFetch((url) => {
    requests.push({ url, q: url.searchParams.get('q') ?? '' });
    return { response: { numFound, docs } };
  });
  return requests;
}

const probate = {
  series_id: '28',
  family_name: ['Murphy', 'Murphy'],
  given_name: ['Agnes Mary', 'Agnes Mary'],
  citation: 'VPRS 28/P0004, 654/488',
  date_range: ['1967-05-01T00:00:00Z', '1966-09-23T00:00:00Z'],
  'date_range.date_of_grant': ['1967-05-01T00:00:00Z'],
  'date_range.date_of_death': ['1966-09-23T00:00:00Z'],
  'description.family_name': ['Murphy'],
  'description.given_name': ['Agnes Mary'],
  'description.alternate_name': ['Sarah Agnes Murphy And Agnes Sarah Murphy'],
  'description.residence': ['Albert Park'],
  'description.occupation': ['Widow'],
  'description.nature_of_grant': ['A'],
  'description.to_whom_committed': ['Emma Reynolds'],
  'description.aggregate': 'Given name : Agnes Mary; Family name : Murphy',
  'is_part_of_series.title': ['Probate and Administration Files'],
  'iiif-thumbnail': 'https://images.prov.vic.gov.au/loris/D0%2F5A.jp2/full/!200,200/0/default.jpg',
  'iiif-manifest': 'https://images.prov.vic.gov.au/manifests/D0/5A/images/manifest.json',
};

it('returns a probate file with its grant, death, grantee and digital copy', async () => {
  const requests = serve([probate]);
  const page = await search({
    source: 'vic_probate',
    last_name: 'Murphy',
    first_name: 'Agnes Mary',
    place: 'Albert Park, Victoria',
  });
  expect(page).toEqual({
    source: 'vic_probate',
    total: 1,
    offset: 0,
    limit: 10,
    has_more: false,
    records: [
      {
        record_type: 'probate',
        persons: [
          { name: 'Agnes Mary Murphy', role: 'deceased' },
          { name: 'Emma Reynolds', role: 'granted administration' },
        ],
        event_date: { raw: '1967-05-01', year: 1967, month: 5, day: 1 },
        details: {
          publisher: 'Public Record Office Victoria',
          citation: 'VPRS 28/P0004, 654/488',
          series: 'Probate and Administration Files',
          date_of_grant: '1967-05-01',
          date_of_death: '1966-09-23',
          alternate_name: 'Sarah Agnes Murphy And Agnes Sarah Murphy',
          residence: 'Albert Park',
          occupation: 'Widow',
          nature_of_grant: 'A',
          page_image:
            'https://images.prov.vic.gov.au/loris/D0%2F5A.jp2/full/!1600,1600/0/default.jpg',
          digital_copy:
            'https://cart.cp.prov.vic.gov.au/showdigitalcopy.php?manifest=https://images.prov.vic.gov.au/manifests/D0/5A/images/manifest.json',
        },
        url: 'https://prov.vic.gov.au/archive/VPRS28',
      },
    ],
    notices: [],
  });
  const [request] = requests;
  expect(`${request?.url.host}${request?.url.pathname}`).toBe('api.prov.vic.gov.au/search/query');
  expect(request?.q).toBe(
    'series_id:(28 OR 7591 OR 17379 OR 7592 OR 7933) AND ((family_name:("MURPHY") AND given_name:("AGNES MARY")) OR (description.alternate_name:("MURPHY") AND description.alternate_name:("AGNES MARY")) OR (description.a1_description_2:("MURPHY") AND description.a1_description_3:("AGNES MARY") AND description.a1_description_3:*)) AND (description.residence:("ALBERT PARK") OR description.a1_description_4:("ALBERT PARK"))',
  );
  expect(Object.fromEntries(request?.url.searchParams ?? [])).toMatchObject({
    start: '0',
    rows: '10',
    sort: 'citation_sort asc,_id asc',
  });
});

it('reads the probate batches that hold the name in numbered fields', async () => {
  serve([
    {
      series_id: '28',
      citation: 'VPRS 28/P0023, 1074/802',
      date_range: ['[1993-06-01 TO 1993-09-27]'],
      'date_range.not_described': ['[1993-06-01 TO 1993-09-27]'],
      'description.a1_description_1': '1074/802',
      'description.a1_description_2': 'MELLINGTON',
      'description.a1_description_3': 'WILLIAM ALOYSIUS',
      'description.a1_description_4': 'BALLARAT',
      'description.a1_description_5': 'RTD FARMER',
    },
  ]);
  const page = await search({ source: 'vic_probate', last_name: 'Mellington' });
  expect(page.records[0]).toMatchObject({
    persons: [{ name: 'WILLIAM ALOYSIUS MELLINGTON', role: 'deceased' }],
    event_date: { raw: '1993-06-01 to 1993-09-27', status: 'span of the file or volume' },
    details: { residence: 'BALLARAT', occupation: 'RTD FARMER' },
  });
  expect(page.records[0]?.details).not.toHaveProperty('a1_description_1');
});

it('dates a file by the death when no grant is recorded, and leaves an undated file undated', async () => {
  serve([
    {
      series_id: '17379',
      family_name: ['Hemming'],
      given_name: ['Lucy Narene'],
      date_range: ['2016-12-06T00:00:00Z', '2017-06-20T00:00:00Z'],
      'date_range.date_of_death': ['2016-12-06T00:00:00Z'],
      'date_range.date_of_finalisation': ['2017-06-20T00:00:00Z'],
    },
    { series_id: '7591', family_name: ['Hemming'], date_range: ['[1753 TO 3000]'] },
  ]);
  const page = await search({ source: 'vic_probate', last_name: 'Hemming' });
  expect(page.records[0]?.event_date).toEqual({
    raw: '2016-12-06',
    year: 2016,
    month: 12,
    day: 6,
    status: 'date of death, no grant date recorded',
  });
  expect(page.records[0]?.details).toMatchObject({ date_of_finalisation: '2017-06-20' });
  expect(page.records[1]?.event_date).toBeUndefined();
});

it.each([
  ["O'Brien", ['O BRIEN', 'OBRIEN']],
  ['McDonald', ['MCDONALD', 'MC DONALD']],
  ['de Lacy', ['DE LACY', 'DELACY', 'D ELACY', 'DEL ACY']],
  ['Vandenberg', ['VANDENBERG', 'VAN DENBERG', 'VAN DE NBERG', 'VAN DEN BERG']],
  ['Smith', ['SMITH']],
])('searches the spacings of %s', async (last_name, spacings) => {
  expect(surnameSpacings(last_name)).toEqual(spacings);
  const requests = serve([]);
  await search({ source: 'vic_inquests', last_name });
  expect(requests[0]?.q).toContain(
    `family_name:(${spacings.map((spacing) => `"${spacing}"`).join(' OR ')})`,
  );
});

it('sends caller text to the archive only as letters, digits and spaces', async () => {
  const requests = serve([]);
  await search({
    source: 'vic_probate',
    last_name: 'Smith") OR series_id:(1',
    place: 'Kew&rows=99999#x*',
  });
  const request = requests[0];
  const quoted = [...(request?.q.matchAll(/"([^"]*)"/gu) ?? [])].map((match) => match[1]);
  expect(quoted).toContain('SMITH OR SERIES ID 1');
  expect(quoted.every((term) => /^[A-Z0-9 ]+$/u.test(term ?? ''))).toBe(true);
  expect(request?.url.searchParams.getAll('rows')).toEqual(['10']);
  expect(request?.url.hash).toBe('');
  expectInvalid(
    await runToolContract(searchRecordsTool, { source: 'vic_probate', last_name: '***' }),
    'at least one letter or digit',
    'empty_term',
  );
});

const passenger = {
  series_id: '947',
  family_name: ['MENZIES', 'MENZIES'],
  given_name: ['WALTER', 'WALTER'],
  citation: 'VPRS 947/P0000, Jan - Mar 1887',
  date_range: ['1887'],
  'sams.description.date_of_arrival': ['1887-01-01'],
  'sams.description.arrival_year': ['1887'],
  'sams.description.arrival_month': ['JAN'],
  'sams.description.age': ['11'],
  'sams.description.ship_name': ['STANMORE'],
  'sams.description.native_place': ['-'],
};

it('returns a passenger with the month of arrival and an estimated birth year', async () => {
  const requests = serve([
    passenger,
    { ...passenger, given_name: ['---- MRS'], 'sams.description.age': ['I'] },
  ]);
  const page = await search({ source: 'vic_arrivals', last_name: 'Menzies', ship: 'Stanmore' });
  expect(requests[0]?.q).toContain('sams.description.ship_name:("STANMORE")');
  expect(page.records[0]).toMatchObject({
    record_type: 'passenger arrival',
    persons: [{ name: 'WALTER MENZIES', role: 'passenger' }],
    event_date: { raw: '1887-01', year: 1887, month: 1 },
  });
  expect(page.records[0]?.details).toEqual({
    publisher: 'Public Record Office Victoria',
    citation: 'VPRS 947/P0000, Jan - Mar 1887',
    age: '11',
    ship_name: 'STANMORE',
    estimated_birth_year: '1875–1876',
  });
  expect(page.records[1]?.persons[0]?.name).toBe('MRS MENZIES');
  expect(page.records[1]?.details).not.toHaveProperty('estimated_birth_year');
});

/** Whether a passenger of an age and year satisfies the age clause, evaluated as the archive does. */
function agePasses(q: string, age: string, year: number) {
  const years = String.raw`sams\.description\.arrival_year:(?:\[(\d+) TO (\d+)\]|(\d+))`;
  const inYears = (from?: string, to?: string, only?: string) =>
    year >= Number(from ?? only) && year <= Number(to ?? only);
  const young = new RegExp(String.raw`sams\.description\.age:(\(0 I\)|\d) AND ${years}`, 'gu');
  for (const [, ages = '', from, to, only] of q.matchAll(young))
    if (ages.replace(/[()]/gu, '').split(' ').includes(age) && inYears(from, to, only)) return true;
  const older = new RegExp(
    String.raw`${years} AND sams\.description\.age:\[(\d+) TO (\d+)\]`,
    'gu',
  );
  if (age.length !== 2 || !q.includes('sams.description.age:??')) return false;
  for (const [, from, to, only, youngest = '', oldest = ''] of q.matchAll(older))
    if (inYears(from, to, only) && age >= youngest && age <= oldest) return true;
  return false;
}

it('filters passengers by the birth years their age allows', async () => {
  const requests = serve([]);
  const page = await search({
    source: 'vic_arrivals',
    last_name: 'Menzies',
    birth_year_from: 1858,
    birth_year_to: 1862,
  });
  const q = requests[0]?.q ?? '';
  // Aged 49 in 1912 was born 1862 or 1863, and aged 54 was born 1857 or 1858.
  expect(['48', '49', '54', '55'].map((age) => agePasses(q, age, 1912))).toEqual([
    false,
    true,
    true,
    false,
  ]);
  // As text, `5` sorts between `49` and `54`.
  expect(agePasses(q, '5', 1912)).toBe(false);
  expect(agePasses(q, '221', 1882)).toBe(false);
  expect([agePasses(q, '5', 1865), agePasses(q, '5', 1869)]).toEqual([true, false]);
  expect([agePasses(q, 'I', 1860), agePasses(q, 'I', 1864)]).toEqual([true, false]);
  expect(page.notices).toContain(
    'Birth years are estimated from the age in each entry, which leaves two possible years. Entries without an age are left out.',
  );
});

it.each([
  [1752, 1950],
  [1840, 1845],
  [1830, 1860],
  [1800, 1900],
])('keeps a birth range of %i–%i inside the archive’s address limit', async (from, to) => {
  const requests = serve([]);
  await search({
    source: 'vic_departures',
    last_name: 'Vandenberghe',
    first_name: 'Johannes Cornelis Maria',
    ship: 'City of Melbourne',
    birth_year_from: from,
    birth_year_to: to,
  });
  expect(requests[0]?.url.href.length).toBeLessThan(7000);
});

it('matches nobody when no year of travel fits the birth range', async () => {
  const requests = serve([]);
  await search({ source: 'vic_arrivals', last_name: 'Smith', birth_year_from: 1950 });
  expect(requests[0]?.q).toContain('sams.description.age:none');
});

it('filters years on the text date, then on the span of the volume', async () => {
  const requests = serve([
    {
      series_id: '515',
      family_name: ['Ellison'],
      given_name: ['George'],
      date_range: ['[1853 TO 1854]'],
      citation: 'VPRS 515/P0000, 518 - 1316',
      'sams.description.alternate_name': ['George Allan; Lay'],
      'sams.description.notes': ['See page 81@@@@ Layton@@@@ Edward'],
    },
  ]);
  const page = await search({
    source: 'vic_prisoners',
    last_name: 'Ellison',
    year_from: 1853,
    year_to: 1855,
  });
  expect(requests[0]?.q).toContain(
    '(sams.description.date_of_first_conviction:[1853 TO 1855-99] OR (date_range:[1853 TO 1855] AND NOT start_dt:1753 AND NOT sams.description.date_of_first_conviction:*))',
  );
  expect(page.records[0]).toMatchObject({
    event_date: { raw: '1853 to 1854', status: 'span of the file or volume' },
    details: { alternate_name: 'George Allan; Lay', notes: 'See page 81, Layton, Edward' },
  });
});

it.each(['vic_prisoners', 'vic_wards', 'vic_teachers'])(
  'limits %s to people registered over 100 years ago under the historical policy',
  async (source) => {
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
    const requests = serve([]);
    const page = await search({ source, last_name: 'Smith' });
    expect(requests[0]?.q).toMatch(
      new RegExp(
        `\\(sams\\.description\\.date_of_\\w+:\\[0 TO ${cutoff}-99\\] OR \\(date_range:\\[\\* TO ${cutoff}\\] AND NOT start_dt:1753 AND end_dt:\\[\\* TO ${cutoff}\\]`,
        'u',
      ),
    );
    expect(page.notices).toContain(
      `Historical privacy filtering includes known event years through ${cutoff}.`,
    );
  },
);

it.each(['vic_probate', 'vic_inquests', 'vic_arrivals', 'vic_departures'])(
  'applies no year limit to %s under the historical policy',
  async (source) => {
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
    const requests = serve([]);
    await search({ source, last_name: 'Smith' });
    expect(requests[0]?.q).not.toContain('date_range:');
  },
);

it('says when the archive matched another surname with the same stem', async () => {
  serve([passenger, { ...passenger, family_name: ['MENZIE'] }]);
  const page = await search({ source: 'vic_arrivals', last_name: 'Menzies' });
  expect(page.notices).toEqual([
    'The archive also matches surnames with the same word stem, such as William for Williams. Check the surname of each record.',
  ]);
});

it('pages with the archive’s own offsets', async () => {
  const requests = serve([passenger], 3109);
  const page = await search({
    source: 'vic_arrivals',
    last_name: 'Menzies',
    limit: 1,
    offset: 20,
  });
  expect(requests[0]?.url.searchParams.get('start')).toBe('20');
  expect(page).toMatchObject({ total: 3109, has_more: true, next_offset: 21 });
});
