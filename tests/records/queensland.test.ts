/** @fileoverview The Queensland State Archives name indexes, through the tool and the fetch boundary. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { expectInvalid, mockFetch, resultText, search } from './fixtures.js';

const cutoff = new Date().getUTCFullYear() - 101;

beforeEach(() => {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type Row = Record<string, string | number | null>;

/** Answer the search with rows, each paired with its table's position, and collect every query sent. */
function serve(rows: [table: number, row: Row][], total = rows.length) {
  const queries: string[] = [];
  mockFetch((url) => {
    expect(url.origin + url.pathname).toBe(
      'https://www.data.qld.gov.au/api/3/action/datastore_search_sql',
    );
    const sql = url.searchParams.get('sql') ?? '';
    queries.push(sql);
    const records = sql.startsWith('SELECT count(*)')
      ? [{ n: total }]
      : rows.map(([t, row]) => ({ t, _id: 1, o: true, r: JSON.stringify(row), n: total }));
    return { success: true, result: { records } };
  });
  return queries;
}

type Query = Record<string, unknown> & { source: string };
const run = (input: Query) => runToolContract(searchRecordsTool, input);

const archive = 'https://www.archivessearch.qld.gov.au';

const assisted: Row = {
  _id: 1001,
  _full_text: null,
  'Last name': 'AFFLECK',
  'Given names': 'Jane',
  Notes: null,
  Age: '50',
  Ship: 'Theresa',
  Date: '1862/05/10',
  Year: 1862,
  Page: '164',
  'Item ID': 'ITM18476',
  'Digital Image ID': 'DR39406',
  'Digital Image ID Source': `${archive}/api/download_file/DR39406`,
  'Microfilm 1': 'Z1957',
  'Microfilm 2': 'M1696',
  'Series ID': 'S13086',
  'Index name': 'Assisted immigration 1848-1912',
  Description: 'Passenger lists of immigrant ships',
  'Item ID Source': 'http://www.archivessearch.qld.gov.au/Search/ItemDetails.aspx?ItemId=18474',
};

const nominated: Row = {
  'Last name': 'ALLEN',
  'Given names': 'Alberta Florence',
  Notes: 'Source card Emily Florence ALLEN',
  Age: null,
  Type: 'Nominator',
  Year: 1918,
  Ship: null,
  Drawer: 209,
  'QSA Ref': 'IMM/318',
  'Item ID': 'ITM868945',
  'Mfilm No': 'Z7720',
  'Series ID': 'S5611',
  'Index name': 'Nominated immigrants and Nominators 1905-1928',
  Description: 'Information regarding people who enquired about immigration',
  'Item ID Source': `${archive}/items/ITM868945`,
};

const will: Row = {
  'Last name': 'ARCHIBALD',
  'Given names': 'Thomas',
  Notes: null,
  'Will no': '640',
  Year: 1857,
  'Start Date': '1857-01-01',
  'End Date': '31/12/1900',
  District: 'Southern',
  'QSA Ref': 'SCT/P2183',
  'Item ID': 'ITM2839620',
  'Item ID Source': `${archive}/items/ITM2839620`,
};

it('returns arrivals from several indexes with the ship, age, image and archive item', async () => {
  const queries = serve(
    [
      [0, assisted],
      [1, nominated],
    ],
    37,
  );
  const page = await search({ source: 'qld_immigration', last_name: 'Affleck', limit: 2 });
  expect(queries).toHaveLength(1);
  expect(page).toEqual({
    source: 'qld_immigration',
    total: 37,
    offset: 0,
    limit: 2,
    has_more: true,
    next_offset: 2,
    records: [
      {
        record_type: 'passenger arrival',
        persons: [{ name: 'Jane AFFLECK', role: 'immigrant' }],
        event_date: { raw: '1862/05/10', year: 1862, month: 5, day: 10 },
        details: {
          publisher: 'Queensland State Archives',
          age: '50',
          ship: 'Theresa',
          page: '164',
          microfilm_1: 'Z1957',
          microfilm_2: 'M1696',
          series: 'S13086',
          index: 'Assisted immigration 1848-1912',
          estimated_birth_year: '1811–1812',
          page_image: `${archive}/api/download_file/DR39406`,
        },
        // The item number comes from the link, as the Item ID column names another volume.
        url: `${archive}/items/ITM18474`,
      },
      {
        record_type: 'passenger arrival',
        persons: [{ name: 'Alberta Florence ALLEN', role: 'nominator' }],
        event_date: { raw: '1918', year: 1918 },
        details: {
          publisher: 'Queensland State Archives',
          notes: 'Source card Emily Florence ALLEN',
          drawer: '209',
          archive_reference: 'IMM/318',
          microfilm: 'Z7720',
          series: 'S5611',
          index: 'Nominated immigrants and Nominators 1905-1928',
        },
        url: `${archive}/items/ITM868945`,
      },
    ],
    notices: [],
  });
});

it('searches every immigration index in one query with all filters', async () => {
  const [sql = ''] = await (async () => {
    const queries = serve([]);
    await search({
      source: 'qld_immigration',
      first_name: 'Mary Ann',
      last_name: "O'Brien",
      ship: 'Duke of Argyll',
      year_from: 1880,
      year_to: 1890,
      birth_year_from: 1850,
      birth_year_to: 1860,
      limit: 5,
      offset: 0,
    });
    return queries;
  })();
  expect(sql.match(/ FROM "[0-9a-f-]{36}" x/gu)).toHaveLength(25);
  expect(sql).toContain(
    `SELECT 0 t,_id,"Last name"::text l,"Given names"::text g,"Notes"::text m,"Year"::text y,"Ship"::text s,"Age"::text a,row_to_json(x) r FROM "a0c77999-38b0-4306-b36b-ecf0b107aded" x`,
  );
  const folded = (column: string) => `translate(${column},'ÄÅÉÖØÜ\`''','AAEOOU')`;
  const surname = String.raw`\m(O\W*BRIEN|OBRIEN)\M`;
  const given = String.raw`\mMARY\W*ANN\M`;
  const alias = String.raw`\m(or|alias|see|nee)\M`;
  expect(sql).toContain(`${folded('l')} ~* '${surname}' o FROM`);
  expect(sql).toContain(
    String.raw`(${folded('g')} ~* '${given}' AND (o OR ${folded('m')} ~* '${alias}\W+${surname}') OR ${folded('m')} ~* '${alias}.*${given}.*${surname}')`,
  );
  expect(sql).toContain(`AND y BETWEEN '1880' AND '1890'`);
  expect(sql).toContain(String.raw`${folded('s')} ~* '\mDUKE\W*OF\W*ARGYLL\M'`);
  expect(sql).toContain('THEN y::int-a::int END BETWEEN 1850 AND 1861');
  expect(sql.endsWith('ORDER BY o DESC NULLS LAST,t,_id LIMIT 5 OFFSET 0')).toBe(true);
});

it('keeps the address under the portal limit with long names and every filter', async () => {
  const fetch = mockFetch(() => ({ result: { records: [] } }));
  await search({
    source: 'qld_immigration',
    first_name: 'Wilhelmina Alexandria Henrietta',
    last_name: 'van der Westhuizenbergersmithson',
    ship: 'Duke of Argyll',
    year_from: 1880,
    year_to: 1890,
    birth_year_from: 1850,
    birth_year_to: 1860,
  });
  expect(String(fetch.mock.calls[0]?.[0]).length).toBeLessThan(8192);
});

it('sends no character of a name that could change the query', async () => {
  const queries = serve([]);
  await search({
    source: 'qld_wills',
    last_name: `Smith'); DROP TABLE x; --`,
    first_name: `.*\\` + 'Al',
  });
  expect(queries[0]).toContain(String.raw`\m(SMITH\W*DROP\W*TABLE\W*X|`);
  expect(queries[0]).toContain(String.raw`~* '\mAL\M'`);
  expect(queries[0]).not.toMatch(/;|--/u);
});

it.each([
  ['10/02/1927', 1927, { raw: '10/02/1927', year: 1927, month: 2, day: 10 }],
  ['1939-05-28T00:00:00', 1939, { raw: '1939-05-28', year: 1939, month: 5, day: 28 }],
  ['1913/12/00', 1913, { raw: '1913/12/00', year: 1913, month: 12 }],
  ['1908/07/y16', 1908, { raw: '1908/07/y16', year: 1908, month: 7 }],
  ['1900/13/06', 1900, { raw: '1900/13/06', year: 1900 }],
  ['1887/04/06', 1888, { raw: '1887/04/06', year: 1888, status: 'indexed under 1888' }],
  ['18858-05-22T00:00:00', 1885, { raw: '18858-05-22', year: 1885, status: 'indexed under 1885' }],
  ['1875/01/18', null, { raw: '1875/01/18', year: 1875, month: 1, day: 18 }],
  [null, 1877, { raw: '1877', year: 1877 }],
  ['', '', undefined],
])('reads the arrival date %j indexed under %j', async (date, year, expected) => {
  serve([[0, { ...assisted, Date: date, Year: year }]]);
  const page = await search({ source: 'qld_immigration', last_name: 'Affleck' });
  expect(page.records[0]?.event_date).toEqual(expected);
});

it.each([
  ['1857-01-01', '31/12/1900', { raw: '1857 to 1900', status: 'span of the file or volume' }],
  ['1/01/1938', '31/12/1938', { raw: '1938', year: 1938 }],
  ['1918/01/01', '1918/01/01', { raw: '1918', year: 1918 }],
  ['1867-10-07', '1867-10-07', { raw: '1867-10-07', year: 1867, month: 10, day: 7 }],
  [
    '1862-11-21',
    '1862-11-29',
    { raw: '1862-11-21 to 1862-11-29', year: 1862, status: 'span of the file or volume' },
  ],
])('dates a will file running from %s to %s', async (start, end, expected) => {
  serve([[0, { ...will, 'Start Date': start, 'End Date': end }]]);
  const page = await search({ source: 'qld_wills', last_name: 'Archibald' });
  expect(page.records[0]).toMatchObject({
    record_type: 'will',
    persons: [{ name: 'Thomas ARCHIBALD', role: 'deceased' }],
    details: { will_number: '640', district: 'Southern', archive_reference: 'SCT/P2183' },
    url: `${archive}/items/ITM2839620`,
  });
  expect(page.records[0]?.event_date).toEqual(expected);
  expect(page.records[0]?.details).not.toHaveProperty('year');
});

it('filters wills by the whole span of their file', async () => {
  const queries = serve([]);
  await search({ source: 'qld_wills', last_name: 'Smith', year_from: 1890, year_to: 1895 });
  expect(queries[0]).toContain(`AND y<='1895' AND z>='1890'`);
  expect(queries[0]).toContain(
    String.raw`regexp_replace("End Date"::text,'^.*?(\d{4}).*$','\1') z`,
  );
});

it('returns a cemetery entry as a burial at its cemetery', async () => {
  serve([
    [
      2,
      {
        'LAST Name': 'EVERDELL',
        'Given Names': 'Violet Myrah',
        Notes: '',
        Age: 61,
        Date: '05/05/1901',
        Year: '1901',
        'Dept No': '127',
        Page: '',
        Locality: 'Beaudesert Lawn',
        'Series ID': 5953,
        'Item ID Source':
          'http://www.archivessearch.qld.gov.au/Search/ItemDetails.aspx?ItemId=896218',
      },
    ],
  ]);
  const page = await search({ source: 'qld_deaths', last_name: 'Everdell' });
  expect(page.records).toEqual([
    {
      record_type: 'burial',
      persons: [{ name: 'Violet Myrah EVERDELL', role: 'deceased' }],
      event_date: { raw: '05/05/1901', year: 1901, month: 5, day: 5 },
      event_place: 'Beaudesert Lawn',
      details: {
        publisher: 'Queensland State Archives',
        age: '61',
        dept_number: '127',
        locality: 'Beaudesert Lawn',
        series: 'S5953',
        estimated_birth_year: '1839–1840',
      },
      url: `${archive}/items/ITM896218`,
    },
  ]);
});

it('limits arrivals to the last 100 years on a server that withholds living people', async () => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  const queries = serve([[0, assisted]]);
  const page = await search({ source: 'qld_immigration', last_name: 'Affleck' });
  expect(queries[0]).toContain(`AND y BETWEEN '0000' AND '${cutoff}'`);
  expect(page.notices).toContain(
    `Historical privacy filtering includes known event years through ${cutoff}.`,
  );
  expectInvalid(
    await run({ source: 'qld_immigration', last_name: 'Affleck', year_from: cutoff + 1 }),
    String(cutoff),
    'years_outside_privacy',
  );
  const deaths = serve([]);
  await search({ source: 'qld_deaths', last_name: 'Affleck' });
  expect(deaths[0]).not.toContain('BETWEEN');
});

it('counts the matches when the offset is past the last one', async () => {
  const queries = serve([], 41);
  const page = await search({ source: 'qld_wills', last_name: 'Black', offset: 100 });
  expect(queries).toHaveLength(2);
  expect(page).toMatchObject({ total: 41, records: [], has_more: false });
  expect(page.notices).toEqual(['Offset is past the last visible match. Restart at offset 0.']);
});

it('fails when a table loses a column the search relies on', async () => {
  const { 'Item ID Source': _link, ...withoutLink } = assisted;
  serve([[0, withoutLink]]);
  const missing = await run({ source: 'qld_immigration', last_name: 'Affleck' });
  expect(missing.isError).toBe(true);
  expect(resultText(missing)).toContain('changed the layout');
  for (const status of [409, 404]) {
    mockFetch(() => Response.json({ success: false }, { status }));
    const refused = await run({ source: 'qld_immigration', last_name: 'Affleck' });
    expect(refused).toMatchObject({
      isError: true,
      structuredContent: { error: { data: { reason: 'invalid_response', retryable: false } } },
    });
    expect(resultText(refused)).toContain('changed the layout');
  }
});
