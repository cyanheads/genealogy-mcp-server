/** @fileoverview The Queensland State Archives name indexes, through the tool and the fetch boundary. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { searchTables } from '../../src/services/queensland/search-tables.js';
import { tableGroups } from '../../src/services/queensland/tables.js';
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
  const urls: string[] = [];
  mockFetch((url) => {
    if (
      url.origin !== 'https://www.data.qld.gov.au' ||
      url.pathname !== '/api/3/action/datastore_search_sql'
    )
      return new Response(null, { status: 404 });
    urls.push(url.href);
    const sql = url.searchParams.get('sql') ?? '';
    queries.push(sql);
    const records = sql.startsWith('SELECT count(*)')
      ? [{ n: total }]
      : rows.map(([t, row]) => ({ t, _id: 1, o: true, r: JSON.stringify(row), n: total }));
    return { success: true, result: { records } };
  });
  return Object.assign(queries, { urls });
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
  const folded = (column: string) => `translate(${column},'ÄÅÉÖØÜ\`''’','AAEOOU')`;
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
    String.raw`coalesce(CASE WHEN "End Date"::text ~ '\d{4}' THEN regexp_replace("End Date"::text,'^.*?(\d{4}).*$','\1') END,CASE WHEN "Start Date"::text ~ '\d{4}' THEN regexp_replace("Start Date"::text,'^.*?(\d{4}).*$','\1') END) z`,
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

it('characterizes existing inquest, naturalization, hospital death, cap, empty and validation paths', async () => {
  const inquestQueries = serve([
    [
      0,
      {
        'Last name': 'UNKNOWN',
        'Given name/s': '',
        Notes: 'found in river',
        Year: 1874,
        'File no': '74/12',
        'QSA Ref': 'JUS/N40',
        'Item ID': 'ITM348001',
        'Series ID': 'S6224',
        'Index name': 'Inquests 1859-1905',
        Description: 'Coroners inquests',
        'Item ID Source': `${archive}/items/ITM348001`,
      },
    ],
  ]);
  const inquest = await search({ source: 'qld_inquests', last_name: 'Unknown' });
  expect(inquestQueries.urls[0]).toMatch(
    /^https:\/\/www\.data\.qld\.gov\.au\/api\/3\/action\/datastore_search_sql\?/u,
  );
  expect(inquest.records).toEqual([
    {
      record_type: 'inquest',
      persons: [{ name: 'UNKNOWN', role: 'deceased' }],
      event_date: { raw: '1874', year: 1874 },
      details: {
        publisher: 'Queensland State Archives',
        notes: 'found in river',
        file_number: '74/12',
        archive_reference: 'JUS/N40',
        series: 'S6224',
        index: 'Inquests 1859-1905',
      },
      url: `${archive}/items/ITM348001`,
    },
  ]);

  const givenQueries = serve([
    [
      0,
      {
        'Last name': 'MULLER',
        'Given names': 'Heinrich',
        Notes: 'Germany',
        Year: 1882,
        'QSA Ref': 'SCT/CF10',
        'Item ID': 'ITM12345',
        'Digital Image ID Source': '',
        'Series ID': 'S5410',
        'Index name': 'Naturalisations 1851-1908',
        Description: 'Naturalisations',
        'Item ID Source': `${archive}/items/ITM12345`,
      },
    ],
  ]);
  const nat = await search({ source: 'qld_naturalizations', first_name: 'Heinrich', limit: 2000 });
  expect(givenQueries[0]).toContain('true o FROM');
  expect(nat.limit).toBe(1400);
  expect(nat.notices).toContain('The qld_naturalizations source returns up to 1400 rows per page.');
  expect(nat.records[0]).toMatchObject({
    record_type: 'naturalization',
    persons: [{ name: 'Heinrich MULLER', role: 'person naturalized' }],
    event_date: { raw: '1882', year: 1882 },
    url: `${archive}/items/ITM12345`,
  });

  serve([
    [
      0,
      {
        'Last name': 'JONES',
        'Given names': 'Mary',
        Notes: '',
        Age: '42',
        'Date of death': '1935/04/11',
        Year: 1935,
        'QSA Ref': 'HOS1/10',
        'Item ID': 'ITM2901',
        'Series ID': 'S164',
        'Index name': 'Brisbane Hospital deaths',
        Description: 'Hospital deaths',
        Source: `${archive}/items/ITM2901`,
      },
    ],
  ]);
  const hospitalDeath = await search({ source: 'qld_deaths', last_name: 'Jones' });
  expect(hospitalDeath.records[0]).toMatchObject({
    record_type: 'death',
    event_place: 'Brisbane Hospital, Queensland',
    details: { estimated_birth_year: '1892–1893' },
  });

  serve([]);
  const empty = await search({ source: 'qld_naturalizations', last_name: 'NoSuchName' });
  expect(empty.total).toBe(0);
  expect(empty.has_more).toBe(false);
  expect(empty.notices).toEqual([
    'No matching entries in this index. Try a wider year range or fewer name or place filters.',
  ]);

  expectInvalid(await run({ source: 'qld_wills' }), 'Supply a name', 'name_required');
  expectInvalid(
    await run({ source: 'qld_wills', last_name: 'Smith', ship: 'Theresa' }),
    'unsupported',
    'unsupported_filter',
  );
  expectInvalid(
    await run({ source: 'qld_wills', last_name: '---' }),
    'letter or digit',
    'empty_term',
  );
  expectInvalid(
    await run({ source: 'qld_wills', last_name: 'Smith', year_from: 1900, year_to: 1890 }),
    'no later than',
    'reversed_years',
  );
});

/** Evaluate the emitted span `y`/`z` expressions and `WHERE` bounds with Postgres string/NULL rules. */
function evaluateSpanFilter(sql: string, start: string | null, end: string | null) {
  const evalYearExpr = (expr: string): string | null => {
    const colValue = (rawExpr: string): string | null => {
      const m = /"([^"]+)"::text/u.exec(rawExpr);
      if (!m) return null;
      return m[1]?.startsWith('Start') ? start : end;
    };
    const evalSingle = (part: string): string | null => {
      const val = colValue(part);
      if (val === null) return null;
      if (part.startsWith('CASE WHEN')) {
        const hit = /(\d{4})/u.exec(val);
        return hit ? hit[1]! : null;
      }
      return val.replace(/^.*?(\d{4}).*$/u, '$1');
    };
    if (expr.startsWith('coalesce(')) {
      const inner = expr.slice('coalesce('.length, -1);
      const splitAt = inner.indexOf('END,');
      const a = inner.slice(0, splitAt + 3);
      const b = inner.slice(splitAt + 4);
      return evalSingle(a) ?? evalSingle(b);
    }
    return evalSingle(expr);
  };

  const selectMatch = /"Notes"::text m,(.+?) y,(.+?) z,row_to_json/u.exec(sql);
  if (!selectMatch) throw new Error(`Could not locate span projections in SQL: ${sql}`);
  const y = evalYearExpr(selectMatch[1]!);
  const z = evalYearExpr(selectMatch[2]!);
  const where = /WHERE (.+?) ORDER BY/u.exec(sql)?.[1] ?? '';
  const checks = [...where.matchAll(/\b([yz])(<=|>=)'(\d{4})'/gu)];
  if (!checks.length) return true;
  return checks.every(([, col, op, bound]) => {
    const val = col === 'y' ? y : z;
    if (val === null) return false;
    return op === '<=' ? val <= bound! : val >= bound!;
  });
}

it('emits a single side or undefined from fileDate() for half-sparse and blank spans', async () => {
  serve([
    [0, { ...will, 'Start Date': '', 'End Date': '1921' }],
    [0, { ...will, 'Start Date': '1901', 'End Date': '' }],
    [0, { ...will, 'Start Date': '', 'End Date': '' }],
  ]);
  const page = await search({ source: 'qld_wills', last_name: 'Archibald' });
  expect(page.records.map((r) => r.event_date)).toEqual([
    { raw: '1921', year: 1921 },
    { raw: '1901', year: 1901 },
    undefined,
  ]);
});

it('coalesces half-sparse spans and withholds spans crossing or past the privacy cutoff', async () => {
  const cutoffQueries = serve([]);
  await searchTables(
    { source: 'qld_wills', last_name: 'Smith', limit: 10, offset: 0 },
    AbortSignal.timeout(5_000),
    1925,
  );
  const cutoffSql = cutoffQueries[0] ?? '';
  expect(evaluateSpanFilter(cutoffSql, '', '1926')).toBe(false);
  expect(evaluateSpanFilter(cutoffSql, null, '1926')).toBe(false);
  expect(evaluateSpanFilter(cutoffSql, '', '1918')).toBe(true);
  expect(evaluateSpanFilter(cutoffSql, '1905', '')).toBe(true);
  expect(evaluateSpanFilter(cutoffSql, '1926', '')).toBe(false);
  expect(evaluateSpanFilter(cutoffSql, '', '')).toBe(false);
  expect(evaluateSpanFilter(cutoffSql, '1920', '1936')).toBe(false);
  expect(evaluateSpanFilter(cutoffSql, '1900', '1925')).toBe(true);
  expect(evaluateSpanFilter(cutoffSql, '1934', '1936')).toBe(false);

  const rangeQueries = serve([]);
  await searchTables(
    {
      source: 'qld_wills',
      last_name: 'Smith',
      year_from: 1860,
      year_to: 1870,
      limit: 10,
      offset: 0,
    },
    AbortSignal.timeout(5_000),
    1925,
  );
  const rangeSql = rangeQueries[0] ?? '';
  expect(evaluateSpanFilter(rangeSql, '', '1918')).toBe(false);
  expect(evaluateSpanFilter(rangeSql, '', '1865')).toBe(true);
  expect(evaluateSpanFilter(rangeSql, '1865', '')).toBe(true);
  expect(evaluateSpanFilter(rangeSql, '1865', '1930')).toBe(false);
});

it('folds curly apostrophes in plain() across surname, given name, notes and ship', async () => {
  const queries = serve([]);
  await search({
    source: 'qld_immigration',
    first_name: "D'Arcy",
    last_name: 'MBride',
    ship: "King's Own",
  });
  const sql = queries[0] ?? '';
  for (const col of ['l', 'g', 'm', 's']) {
    expect(sql).toContain(`translate(${col},'ÄÅÉÖØÜ\`''’','AAEOOU')`);
  }
});

it('strips space-separated midnight timestamps and falls back to Item ID when the link is blank', async () => {
  serve([
    [
      0,
      {
        ...assisted,
        Date: '1901-09-17 00:00:00',
        Year: 1901,
        'Item ID': 'ITM2944',
        'Item ID Source': null,
      },
    ],
  ]);
  const page = await search({ source: 'qld_immigration', last_name: 'Affleck' });
  expect(page.records[0]?.event_date).toEqual({
    raw: '1901-09-17',
    year: 1901,
    month: 9,
    day: 17,
  });
  expect(page.records[0]?.url).toBe(`${archive}/items/ITM2944`);
});

it('registers all 14 Queensland sources with expected groups, caps, privacy flags and 55 tables', () => {
  const summary = tableGroups.map(({ source, tables }) => ({
    id: source.descriptor.id,
    group: source.group,
    historical: Boolean(source.historical),
    pageLimit: source.pageLimit,
    tables: tables.length,
  }));
  expect(summary).toEqual([
    { id: 'qld_immigration', group: 'migration', historical: true, pageLimit: 1300, tables: 25 },
    { id: 'qld_deaths', group: 'death', historical: false, pageLimit: 1300, tables: 3 },
    { id: 'qld_wills', group: 'probate', historical: false, pageLimit: 1500, tables: 2 },
    { id: 'qld_inquests', group: 'death', historical: false, pageLimit: 1600, tables: 2 },
    {
      id: 'qld_naturalizations',
      group: 'migration',
      historical: false,
      pageLimit: 1400,
      tables: 1,
    },
    { id: 'qld_convicts', group: 'court', historical: false, pageLimit: 1100, tables: 1 },
    { id: 'qld_prisoners', group: 'court', historical: true, pageLimit: 1200, tables: 4 },
    { id: 'qld_orphanages', group: 'other', historical: true, pageLimit: 1100, tables: 3 },
    { id: 'qld_hospitals_relief', group: 'other', historical: true, pageLimit: 1200, tables: 6 },
    {
      id: 'qld_south_sea_islanders',
      group: 'migration',
      historical: true,
      pageLimit: 1100,
      tables: 1,
    },
    { id: 'qld_seamen', group: 'other', historical: false, pageLimit: 1300, tables: 1 },
    { id: 'qld_teachers', group: 'other', historical: false, pageLimit: 1200, tables: 1 },
    { id: 'qld_land', group: 'other', historical: true, pageLimit: 1100, tables: 3 },
    { id: 'qld_boer_war', group: 'military', historical: false, pageLimit: 1200, tables: 2 },
  ]);
  expect(summary.reduce((sum, item) => sum + item.tables, 0)).toBe(55);
});

it('retains the conviction year on a Moreton Bay entry without a full date', async () => {
  const requests = serve([
    [
      0,
      {
        'LAST Name': 'ALEXANDER',
        'Given Names': 'Daniel',
        Year: 1839,
        'Date of Conviction': null,
        Age: null,
        Ship: null,
        'Item ID Source': null,
        'Digital Image ID Source': null,
      },
    ],
  ]);
  const page = await search({ source: 'qld_convicts', last_name: 'Alexander', year_from: 1839 });
  expect(page.records[0]?.event_date).toEqual({
    raw: '1839',
    year: 1839,
    status: 'date of conviction',
  });
  expect(page.notices).toContainEqual(expect.stringContaining('undated'));
  expect(requests[0]).toContain("y BETWEEN '1839'");
});

it('returns dated and undated Moreton Bay convicts from qld_convicts', async () => {
  serve([
    [
      0,
      {
        'LAST Name': 'SMITH',
        'Given Names': 'Abel',
        Notes: '',
        Age: null,
        Ship: 'Prince Regent 4',
        'Date of Conviction': '1827-03-15T00:00:00',
        Year: 1827,
        Page: 31,
        'Dept No': 1498,
        'Native place': '',
        'QSA Ref': 'SRS5653/1/1',
        'Item ID': 'ITM1700778',
        'Mfilm no': 'Z7857',
        'Series ID': 'S5653',
        'Digital Image ID': 'DR23429',
        'Digital Image ID Source': `${archive}/api/download_file/DR23429`,
        'Archivist Notes': 'Part 1 Chronological Register',
        'Index name': 'Chronological Register of Convicts 1824-1839',
        Description: 'Crown prisoners at Moreton Bay',
        'Item ID Source': `${archive}/items/ITM1700778`,
      },
    ],
    [
      0,
      {
        'LAST Name': 'ABBOTT',
        'Given Names': 'Benj',
        Notes: '',
        Age: 23,
        Ship: '',
        'Date of Conviction': null,
        Year: null,
        'Native place': 'London',
        'QSA Ref': 'SRS5653/1/1',
        'Item ID': 'ITM1700771',
        'Digital Image ID Source': '',
        'Series ID': 'S5653',
        'Index name': 'Chronological Register of Convicts 1824-1839',
        'Item ID Source': `${archive}/items/ITM1700771`,
      },
    ],
  ]);
  const page = await search({ source: 'qld_convicts', last_name: 'Smith', ship: 'Prince Regent' });
  expect(page.records).toEqual([
    {
      record_type: 'convict record',
      persons: [{ name: 'Abel SMITH', role: 'convict' }],
      event_date: {
        raw: '1827-03-15',
        year: 1827,
        month: 3,
        day: 15,
        status: 'date of conviction',
      },
      event_place: 'Moreton Bay, Queensland',
      details: {
        publisher: 'Queensland State Archives',
        ship: 'Prince Regent 4',
        page: '31',
        dept_number: '1498',
        archive_reference: 'SRS5653/1/1',
        microfilm: 'Z7857',
        series: 'S5653',
        archivist_notes: 'Part 1 Chronological Register',
        index: 'Chronological Register of Convicts 1824-1839',
        page_image: `${archive}/api/download_file/DR23429`,
      },
      url: `${archive}/items/ITM1700778`,
    },
    {
      record_type: 'convict record',
      persons: [{ name: 'Benj ABBOTT', role: 'convict' }],
      event_place: 'Moreton Bay, Queensland',
      details: {
        publisher: 'Queensland State Archives',
        age: '23',
        native_place: 'London',
        archive_reference: 'SRS5653/1/1',
        series: 'S5653',
        index: 'Chronological Register of Convicts 1824-1839',
      },
      url: `${archive}/items/ITM1700771`,
    },
  ]);
});

it('reads all four qld_prisoners layouts, hiding Index Description, normalizing M/film no and falling back to Item ID', async () => {
  const queries = serve([
    [
      0,
      {
        'Last name': 'ABADIN',
        'Given names': 'Gabriel',
        Notes: null,
        'Dept No': 105,
        Date: null,
        Year: 1883,
        'PDF page': '105',
        'QSA Ref': 'PRI1/4',
        'Item ID': 'ITM2944',
        'Digital Image ID Source': `${archive}/api/download_file/DR91745`,
        'Mfilm No': 'not filmed',
        'Series ID': 'S10835',
        'Index name': 'Brisbane Gaol Prisoners 1850-1901',
        'Index Description': 'Registers of male and female prisoners admitted to HM Gaol Brisbane',
        'Item ID Source': null,
      },
    ],
    [
      1,
      {
        'Last name': 'BAKER',
        'Given names': 'George',
        Notes: 'or George Patrick O’BRIEN or Henry A’BECKETT',
        Date: '24/08/1924',
        Year: '1924',
        Microfilm: 'Z1493',
        'Series ID': 'S1231',
        'Digital Image ID Source': '',
        'Index name': 'Index to Prisoners 1875-1936',
        'Item ID Source': `${archive}/items/ITM610806`,
      },
    ],
    [
      2,
      {
        'Last name': 'ABBOTT',
        'Given name/s': 'Henry',
        Notes: '',
        'Prison no': '2223',
        'Start Year': '1863',
        'End Year': '1867',
        Page: 135,
        'QSA Ref': 'PRI2/9',
        'Item ID': 'ITM92280',
        'Digital Image ID Source': `${archive}/api/download_file/DR56517`,
        'Series ID': 'S15398',
        'M/film no': 'Z2040',
        'Index name': 'St Helena prisoners 1863-1936',
        Source: 'http://www.archivessearch.qld.gov.au/Search/ItemDetails.aspx?ItemId=92280',
      },
    ],
    [
      3,
      {
        'Last name': 'ABEL',
        'Given names': 'George',
        Notes: '',
        Date: '1873/06/07',
        Year: '1873',
        Locality: 'Stanthorpe',
        'Dept No': '1',
        'Pdf page': 37,
        'QSA Ref': 'PRI4/1',
        'Digital Image ID Source': `${archive}/api/download_file/DR61946`,
        'Series ID': 'S16291',
        'Index name': 'Toowoomba Prisoners 1864-1906',
        Source: `${archive}/items/ITM104859`,
      },
    ],
  ]);
  const page = await search({ source: 'qld_prisoners', last_name: 'ABeckett' });
  expect(queries[0]?.match(/ FROM "[0-9a-f-]{36}" x/gu)).toHaveLength(4);
  expect(page.records[0]).toMatchObject({
    record_type: 'prison register',
    persons: [{ name: 'Gabriel ABADIN', role: 'prisoner' }],
    event_date: { raw: '1883', year: 1883 },
    event_place: 'Brisbane Gaol, Queensland',
    url: `${archive}/items/ITM2944`,
  });
  expect(page.records[0]?.details).not.toHaveProperty('index_description');
  expect(page.records[1]).toMatchObject({
    persons: [{ name: 'George BAKER', role: 'prisoner' }],
    event_date: { raw: '24/08/1924', year: 1924, month: 8, day: 24 },
    details: { microfilm: 'Z1493', notes: 'or George Patrick O’BRIEN or Henry A’BECKETT' },
  });
  expect(page.records[1]?.event_place).toBeUndefined();
  expect(page.records[2]).toEqual({
    record_type: 'prison register',
    persons: [{ name: 'Henry ABBOTT', role: 'prisoner' }],
    event_date: { raw: '1863 to 1867', status: 'span of the file or volume' },
    event_place: 'St Helena Penal Establishment, Queensland',
    details: {
      publisher: 'Queensland State Archives',
      prison_number: '2223',
      page: '135',
      archive_reference: 'PRI2/9',
      series: 'S15398',
      microfilm: 'Z2040',
      index: 'St Helena prisoners 1863-1936',
      page_image: `${archive}/api/download_file/DR56517`,
    },
    url: `${archive}/items/ITM92280`,
  });
  expect(page.records[3]).toMatchObject({
    event_place: 'Toowoomba Gaol, Queensland',
    details: { locality: 'Stanthorpe' },
    url: `${archive}/items/ITM104859`,
  });
});

it('reads all three qld_orphanages layouts, keeping Locality and reformatory Type in details', async () => {
  serve([
    [
      0,
      {
        'LAST Name': 'SMITH',
        'Given Names': 'Allen Herbert',
        Age: 0,
        Notes: 'infant aged 9 months',
        Date: '1916/01/14',
        Year: 1916,
        Locality: 'Rockhampton',
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM313130`,
      },
    ],
    [
      1,
      {
        'Last name': 'ADAMS',
        'Given names': 'David',
        Notes: '',
        Age: 2,
        No: '163',
        Date: '1886-08-23T00:00:00',
        Year: 1886,
        Locality: 'Chillagoe',
        'QSA Item ID': 'ITM823075',
        'Digital Image ID Source': `${archive}/api/download_file/DR106606`,
        Index: 'Townsville Orphanage records 1879-1918',
        'Item ID Source': `${archive}/items/ITM823075`,
      },
    ],
    [
      2,
      {
        'Last name': 'ABSALON',
        'Given name/s': 'Arthur',
        Notes: '',
        Type: 'Admission',
        Age: 10,
        Date: '1885/07/21',
        Year: 1885,
        'Dept No': 332,
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM532416`,
      },
    ],
  ]);
  const page = await search({ source: 'qld_orphanages', last_name: 'Smith' });
  expect(page.records[0]).toMatchObject({
    record_type: 'orphanage register',
    persons: [{ name: 'Allen Herbert SMITH', role: 'child' }],
    details: { age: '0', locality: 'Rockhampton', estimated_birth_year: '1915–1916' },
  });
  expect(page.records[0]?.event_place).toBeUndefined();
  expect(page.records[1]).toMatchObject({
    record_type: 'orphanage register',
    event_place: 'Townsville Orphanage, Queensland',
    details: { number: '163', locality: 'Chillagoe', estimated_birth_year: '1883–1884' },
  });
  expect(page.records[1]?.details).not.toHaveProperty('qsa_item_id');
  expect(page.records[2]).toMatchObject({
    record_type: 'reformatory register',
    persons: [{ name: 'Arthur ABSALON', role: 'child' }],
    details: { type: 'Admission', age: '10', estimated_birth_year: '1874–1875' },
  });
});

it('reads all six qld_hospitals_relief layouts including half-sparse spans, yearFrom and double-spaced Dept No', async () => {
  const queries = serve([
    [
      0,
      {
        'LAST Name': 'SMITH',
        'Given Names': 'Agnes Mrs',
        Notes: 'located after No 26 of 1887',
        Age: '50',
        Date: null,
        'Start Year': '',
        'End Date': '1887/03/09',
        'End Year': '1887',
        Locality: 'Scotland',
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM9524`,
      },
    ],
    [
      1,
      {
        'LAST Name': 'AARON',
        'Given Names': 'Nicholas John',
        Age: '52',
        Event: 'Admission',
        Page: '1078',
        Vol: 52,
        Reference: 'QGG Jan-Apr 1891',
        Notes: '',
        'Related QSA Series': 'S12552-S12555',
        'Index Name': 'Dunwich 1885-1907',
        Source: 'http://www.textqueensland.com.au/gazette',
        'Digital Source': 'State Library of Queensland Record Number 21132242250002061',
      },
    ],
    [
      2,
      {
        'Last name': 'ABADULLAH',
        'Given names': 'Jane',
        Notes: '',
        Age: '26',
        'Date of admission': '10/02/1906',
        Year: '1906',
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM1001210`,
      },
    ],
    [
      3,
      {
        'LAST Name': 'ADAMS',
        'Given names': 'Andrew',
        Notes: '',
        Date: '1887-09-03T00:00:00',
        Year: 1887,
        'Page No': 428,
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM435497`,
      },
    ],
    [
      4,
      {
        'LAST Name': 'ABEL',
        'Given Names': 'Florence',
        Notes: 'child of Philip ABEL',
        Age: '',
        Date: '8/07/1912',
        Year: '1912',
        District: 'A',
        MFilm: 'not filmed',
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM18298`,
      },
    ],
    [
      5,
      {
        'Last name': 'ABDULLAH',
        'Given names': 'Dan',
        Notes: '',
        Age: '65',
        Date: '1924/09/24',
        Year: '1924',
        Locality: 'Singapore Malay States',
        'Dept  No': '1806',
        'PDF Page No': 70,
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM18092`,
      },
    ],
  ]);
  const page = await search({
    source: 'qld_hospitals_relief',
    last_name: 'Smith',
    birth_year_from: 1835,
    birth_year_to: 1840,
  });
  expect(queries[0]?.match(/ FROM "[0-9a-f-]{36}" x/gu)).toHaveLength(6);
  expect(queries[0]).toContain(
    String.raw`CASE WHEN "Reference"::text ~ '\d{4}' THEN regexp_replace("Reference"::text,'^.*?(\d{4}).*$','\1') END y`,
  );
  expect(page.records[0]).toMatchObject({
    record_type: 'asylum register',
    event_date: { raw: '1887', year: 1887 },
    event_place: 'Dunwich Benevolent Asylum, Queensland',
    details: { locality: 'Scotland', estimated_birth_year: '1836–1837' },
  });
  expect(page.records[1]).toEqual({
    record_type: 'asylum register',
    persons: [{ name: 'Nicholas John AARON', role: 'person' }],
    event_date: { raw: '1891', year: 1891 },
    event_place: 'Dunwich Benevolent Asylum, Queensland',
    details: {
      publisher: 'Queensland State Archives',
      age: '52',
      event: 'Admission',
      page: '1078',
      vol: '52',
      reference: 'QGG Jan-Apr 1891',
      related_qsa_series: 'S12552-S12555',
      index: 'Dunwich 1885-1907',
      digital_source: 'State Library of Queensland Record Number 21132242250002061',
      estimated_birth_year: '1838–1839',
    },
    url: 'https://www.data.qld.gov.au/dataset/dunwich-benevolent-asylum-index-1859-1927',
  });
  expect(page.records[2]).toMatchObject({
    record_type: 'hospital admission',
    event_date: { raw: '10/02/1906', year: 1906, month: 2, day: 10 },
    event_place: 'Mackay Hospital, Queensland',
    details: { estimated_birth_year: '1879–1880' },
  });
  expect(page.records[3]).toMatchObject({
    record_type: 'hospital admission',
    event_date: { raw: '1887-09-03', year: 1887, month: 9, day: 3 },
    event_place: 'Brisbane Hospital, Queensland',
    details: { page_number: '428' },
  });
  expect(page.records[4]).toMatchObject({
    record_type: 'poor relief',
    event_date: { raw: '8/07/1912', year: 1912, month: 7, day: 8 },
    details: { district: 'A', microfilm: 'not filmed' },
  });
  expect(page.records[4]?.event_place).toBeUndefined();
  expect(page.records[5]).toMatchObject({
    record_type: 'indigence case',
    details: { dept_number: '1806', pdf_page_number: '70', locality: 'Singapore Malay States' },
  });
  expect(page.records[5]?.event_place).toBeUndefined();
});

it('reads qld_south_sea_islanders, year-only qld_seamen, qld_teachers, qld_land and qld_boer_war', async () => {
  serve([
    [
      0,
      {
        'Last name': 'BRISBANE TOM',
        'Given name/s': null,
        Notes: null,
        Locality: 'Mukura',
        Ship: 'Jessie Kelly',
        Date: 'ITM348672',
        Year: '1875',
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM18829`,
      },
    ],
  ]);
  const ssi = await search({ source: 'qld_south_sea_islanders', last_name: 'Tom', ship: 'Jessie' });
  expect(ssi.records[0]).toMatchObject({
    record_type: 'labour and immigration',
    persons: [{ name: 'BRISBANE TOM', role: 'person' }],
    event_date: { raw: 'ITM348672', year: 1875, status: 'indexed under 1875' },
    details: { locality: 'Mukura', ship: 'Jessie Kelly' },
  });
  expect(ssi.records[0]?.event_place).toBeUndefined();

  const seamenQueries = serve([
    [
      0,
      {
        'Last name': 'AANNAN',
        'Given name/s': 'A ',
        Year: 1897,
        Ship: 'Peri',
        Page: 236,
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM17909`,
      },
    ],
    [
      0,
      {
        'Last name': 'ARMSTRONG',
        'Given name/s': 'J',
        Year: null,
        Ship: 'Closeburn',
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM17909`,
      },
    ],
  ]);
  const seamen = await search({ source: 'qld_seamen', last_name: 'Aannan' });
  expect(seamenQueries[0]).toContain('NULL m,"Year"::text y');
  expect(seamen.records.map((r) => r.event_date)).toEqual([{ raw: '1897', year: 1897 }, undefined]);

  serve([
    [
      0,
      {
        'LAST Name': 'AARWOOD',
        'Given names': 'Samuel James   ',
        Notes: null,
        'Start Year': '1887',
        'End Year': '1890',
        Page: '121',
        Volume: 'VII',
        'Mfilm no': 'Z7588',
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM987864`,
      },
    ],
  ]);
  const teachers = await search({ source: 'qld_teachers', last_name: 'Aarwood' });
  expect(teachers.records[0]).toMatchObject({
    record_type: 'teacher record',
    persons: [{ name: 'Samuel James AARWOOD', role: 'teacher' }],
    event_date: { raw: '1887 to 1890', status: 'span of the file or volume' },
    details: { volume: 'VII', microfilm: 'Z7588' },
  });

  serve([
    [
      0,
      {
        'Last name/Company name': 'ARCHER and Co',
        'Given names': '',
        Notes: '',
        No: '506',
        Date: '1865-06-03T00:00:00',
        Year: 1865,
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM18772`,
      },
    ],
    [
      1,
      {
        'Last name or Company name': 'GLASS',
        'Given names': 'Daniel',
        Notes: null,
        Type: 'Cotton Premiums',
        Date: '1868-06-23T00:00:00',
        Year: 1868,
        'Item ID': 'ITM104885',
        'Digital Image ID Source': '',
        'Item ID Source': null,
      },
    ],
    [
      2,
      {
        'Last name': 'ABBERTON',
        'Given names': 'Helena Emily',
        Notes: 'wife of Patrick Francis ABBERTON',
        Selection: '2823',
        Date: '1910/01/31',
        Year: '1910',
        District: 'Roma',
        'Item ID Source': `${archive}/items/ITM294864`,
      },
    ],
  ]);
  const land = await search({ source: 'qld_land', last_name: 'Archer' });
  expect(land.records[0]).toMatchObject({
    record_type: 'land order',
    persons: [{ name: 'ARCHER and Co', role: 'holder' }],
    event_date: { raw: '1865-06-03', year: 1865, month: 6, day: 3 },
  });
  expect(land.records[1]).toMatchObject({
    record_type: 'redeemed land order',
    persons: [{ name: 'Daniel GLASS', role: 'holder' }],
    details: { type: 'Cotton Premiums' },
    url: `${archive}/items/ITM104885`,
  });
  expect(land.records[2]).toMatchObject({
    record_type: 'land selection',
    event_place: 'Roma',
    details: { selection: '2823', district: 'Roma' },
  });

  const boerQueries = serve([
    [
      0,
      {
        'Last name': 'ABELL',
        'Given Names': 'W ',
        Page: 178,
        'Start Year': 1899,
        'End Year': 1901,
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM18351`,
      },
    ],
    [
      1,
      {
        'Last name': 'ABELL',
        'Given Names': 'Wm',
        Rank: 'Pvte',
        Company: '',
        Contingent: '6th',
        Page: 245,
        'Start Year': 1899,
        'End Year': 1902,
        'Digital Image ID Source': '',
        'Item ID Source': `${archive}/items/ITM8873`,
      },
    ],
  ]);
  const boer = await search({ source: 'qld_boer_war', last_name: 'Abell' });
  expect(boerQueries[0]).toContain('NULL m,coalesce(');
  expect(boer.records[0]).toMatchObject({
    record_type: 'military service',
    persons: [{ name: 'W ABELL', role: 'soldier' }],
    event_date: { raw: '1899 to 1901', status: 'span of the file or volume' },
  });
  expect(boer.records[1]).toMatchObject({
    record_type: 'military service',
    persons: [{ name: 'Wm ABELL', role: 'soldier' }],
    event_date: { raw: '1899 to 1902', status: 'span of the file or volume' },
    details: { rank: 'Pvte', contingent: '6th' },
  });
});

it('enforces historical privacy cutoffs on the five protected new sources and omits cutoffs on the four pre-1920 sources', async () => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  for (const id of [
    'qld_prisoners',
    'qld_orphanages',
    'qld_hospitals_relief',
    'qld_south_sea_islanders',
    'qld_land',
  ]) {
    const queries = serve([]);
    const page = await search({ source: id, last_name: 'Smith' });
    const sql = queries[0] ?? '';
    const isSpan = id === 'qld_prisoners' || id === 'qld_hospitals_relief';
    expect(sql, id).toContain(
      isSpan
        ? `AND y<='${cutoff}' AND z>='0000' AND z<='${cutoff}'`
        : `AND y BETWEEN '0000' AND '${cutoff}'`,
    );
    expect(page.notices, id).toContain(
      `Historical privacy filtering includes known event years through ${cutoff}.`,
    );
    expectInvalid(
      await run({ source: id, last_name: 'Smith', year_from: cutoff + 1 }),
      String(cutoff),
      'years_outside_privacy',
    );
  }
  for (const id of ['qld_convicts', 'qld_seamen', 'qld_teachers', 'qld_boer_war']) {
    const queries = serve([]);
    const page = await search({ source: id, last_name: 'Smith' });
    expect(queries[0], id).not.toContain(`'${cutoff}'`);
    expect((page.notices ?? []).join(' '), id).not.toContain('Historical privacy filtering');
  }
});

it('keeps worst-case GET URLs under 8,192 characters for all 14 Queensland sources', async () => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  for (const { source } of tableGroups) {
    const { id, filters } = source.descriptor;
    const queries = serve([]);
    await search({
      source: id,
      first_name: 'Wilhelmina Alexandria Henrietta',
      last_name: 'van der Westhuizenbergersmithson',
      year_from: 1860,
      year_to: 1920,
      ...(filters.includes('ship') && { ship: 'Duke of Argyll' }),
      ...(filters.includes('birth_year_from') && { birth_year_from: 1820, birth_year_to: 1890 }),
    });
    expect(queries.urls[0]?.length ?? Infinity, id).toBeLessThan(8192);
  }
});

it('handles sparse upstream rows and pagination boundaries on new sources without fabricating fields', async () => {
  serve([
    [
      1,
      {
        'LAST Name': 'SPARSE',
        'Given Names': '',
        Age: '52',
        Reference: '',
        Notes: '',
        Source: '',
      },
    ],
  ]);
  const sparse = await search({ source: 'qld_hospitals_relief', last_name: 'Sparse', limit: 2000 });
  expect(sparse.limit).toBe(1200);
  expect(sparse.notices).toContain(
    'The qld_hospitals_relief source returns up to 1200 rows per page.',
  );
  expect(sparse.records).toEqual([
    {
      record_type: 'asylum register',
      persons: [{ name: 'SPARSE', role: 'person' }],
      event_place: 'Dunwich Benevolent Asylum, Queensland',
      details: { publisher: 'Queensland State Archives', age: '52' },
      url: 'https://www.data.qld.gov.au/dataset/dunwich-benevolent-asylum-index-1859-1927',
    },
  ]);

  const pastEndQueries = serve([], 14);
  const pastEnd = await search({ source: 'qld_land', last_name: 'Smith', offset: 50 });
  expect(pastEndQueries).toHaveLength(2);
  expect(pastEnd).toMatchObject({ total: 14, records: [], has_more: false });
  expect(pastEnd.notices).toEqual(['Offset is past the last visible match. Restart at offset 0.']);
});
