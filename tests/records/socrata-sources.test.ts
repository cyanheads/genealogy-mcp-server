/** @fileoverview The Canadian, Australian, Catalan and US county indexes, through the tool and the fetch boundary. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { matchesWholeName } from '../../src/services/genealogy/name-folding.js';
import { yearsOfAge } from '../../src/services/socrata/county-indexes.js';
import { expectInvalid, expectParity, mockFetch, resultText } from './fixtures.js';

const cutoff = new Date().getUTCFullYear() - 101;
const marriageCutoff = new Date().getUTCFullYear() - 85;

beforeEach(() => {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type Row = Record<string, unknown>;

/** Answer one dataset with rows, honoring the page window, and collect each query. */
function serve(rows: Row[], total = rows.length) {
  const queries: { path: string; where: string; select: string; limit: number }[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    const query = url.searchParams;
    queries.push({
      path: `${url.host}${url.pathname}`,
      where: query.get('$where') ?? '',
      select: query.get('$select') ?? '',
      limit: Number(query.get('$limit')),
    });
    if (!query.has('$offset')) return [{ matches: String(total) }];
    const offset = Number(query.get('$offset'));
    return rows.slice(offset, offset + Number(query.get('$limit')));
  });
  return queries;
}

async function search(input: Row & { source: string }) {
  const result = await runToolContract(searchRecordsTool, input);
  expectParity(result);
  return { page: searchRecordsTool.output.parse(result.structuredContent), result };
}

it('returns a Nova Scotia birth with its parents, register and usable date parts', async () => {
  const queries = serve([
    {
      lastname: 'Crosby',
      firstname: 'Marion Ruth',
      year: '1910',
      month: '9',
      day: '15',
      place: 'Gardners Mill',
      county: 'Yarmouth',
      regyear: '1910',
      regpage: '36901307',
      note_: '',
      father_first_name: 'Judson William',
      father_last_name: 'Crosby',
      occupation_father: 'Milling',
      mother_first_name: 'Caroline Minola',
      mother_maiden_name: 'Eldridge',
      occupation_mother: '?',
    },
    // Month and day are swapped in a few rows, and a few years are typing errors.
    { lastname: 'Crosby', year: '1912', month: '19', day: '5' },
    { lastname: 'Crosby', year: '2018', month: '6' },
  ]);
  const { page, result } = await search({ source: 'ns_births', last_name: 'Crosby' });
  expect(queries.map(({ path }) => path)).toEqual(
    Array.from({ length: 2 }, () => 'data.novascotia.ca/resource/hr8e-zhmr.json'),
  );
  expect(page.records[0]).toEqual({
    record_type: 'birth',
    persons: [
      { name: 'Marion Ruth Crosby', role: 'child' },
      { name: 'Judson William Crosby', role: 'father' },
      { name: 'Caroline Minola Eldridge', role: 'mother' },
    ],
    event_date: { raw: '1910 9 15', year: 1910, month: 9, day: 15 },
    event_place: 'Gardners Mill, Yarmouth',
    details: {
      publisher: 'Nova Scotia Archives',
      dataset: 'hr8e-zhmr',
      metadata_url: 'https://data.novascotia.ca/api/views/hr8e-zhmr.json',
      register_year: '1910',
      register_page: '36901307',
      father_occupation: 'Milling',
    },
    url: 'https://data.novascotia.ca/d/hr8e-zhmr',
  });
  expect(page.records[1]?.event_date).toEqual({ raw: '1912 19 5', year: 1912 });
  expect(page.records[2]?.event_date).toEqual({ raw: '2018 6' });
  expect(resultText(result)).toContain('Caroline Minola Eldridge');
});

it('withholds Nova Scotia births at 100 years and marriages at 85 years, impossible years included', async () => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  const queries = serve([]);
  const births = await search({ source: 'ns_births', last_name: 'Smith' });
  expect(births.page.notices).toContain(
    `Historical privacy filtering includes known event years through ${cutoff}.`,
  );
  const marriages = await search({ source: 'ns_marriages', last_name: 'Smith' });
  expect(marriages.page.notices).toContain(
    `Historical privacy filtering includes known event years through ${marriageCutoff}.`,
  );
  await search({ source: 'ns_deaths', last_name: 'Smith' });
  const [birth, , marriage, , death] = queries.map(({ where }) => where);
  expect(birth).toContain(`year between 1818 and ${cutoff}`);
  // A marriage entered under the year 47 states no usable year, so the lower bound drops it.
  expect(marriage).toContain(`year between 1763 and ${marriageCutoff}`);
  expect(death).not.toContain('year between');

  // 1926 (cutoff + 1) is allowed for ns_marriages, while marriageCutoff + 1 is rejected.
  await search({
    source: 'ns_marriages',
    last_name: 'Smith',
    year_from: cutoff + 1,
    year_to: marriageCutoff,
  });
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'ns_marriages',
      last_name: 'Smith',
      year_from: marriageCutoff + 1,
    }),
    `through ${marriageCutoff}`,
    'years_outside_privacy',
  );
});

it.each(['true', 'false'])(
  'keeps a year typed as 47 out of a search from year 1 (withholding %s)',
  async (withhold) => {
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', withhold);
    const queries = serve([]);
    await search({ source: 'ns_marriages', last_name: 'Smith', year_from: 1, year_to: 1900 });
    expect(queries[0]?.where).toContain('year between 1763 and 1900');
    await search({ source: 'ns_marriages', last_name: 'Smith', year_from: 1890, year_to: 1900 });
    expect(queries[2]?.where).toContain('year between 1890 and 1900');
  },
);

it('searches both marriage parties and shows parents and witnesses without searching them', async () => {
  const queries = serve([
    {
      groomlastname: 'Richardson',
      groomfirstname: 'Burton Edwin',
      bridelastname: 'Bremner',
      bridefirstname: 'Stella Catherine',
      groom_mother_first_name: 'Clara Alice',
      groom_mother_last_name: 'Gates',
      bride_father_first_name: '',
      witness_1: 'Donald Richardson',
      year: '1912',
      county: 'Halifax',
      groom_age: '23',
      bride_race: 'English',
    },
  ]);
  const { page } = await search({
    source: 'ns_marriages',
    first_name: 'Stella',
    last_name: 'Bremner',
  });
  expect(queries[0]?.where).toContain('groomlastname');
  expect(queries[0]?.where).toContain('bridelastname');
  expect(queries[0]?.where).not.toContain('mother');
  expect(page.records[0]).toMatchObject({
    persons: [
      { name: 'Burton Edwin Richardson', role: 'groom' },
      { name: 'Stella Catherine Bremner', role: 'bride' },
      { name: 'Clara Alice Gates', role: 'groom’s mother' },
      { name: 'Donald Richardson', role: 'witness' },
    ],
    details: { groom_age: '23', bride_origin: 'English' },
  });
});

it('matches each part of a place as whole words and escapes caller punctuation', async () => {
  const queries = serve([]);
  const where = async (place: string) => {
    queries.length = 0;
    await search({ source: 'ns_deaths', last_name: 'Smith', place });
    return queries[0]?.where ?? '';
  };
  const both = await where('New Glasgow, Pictou County, Nova Scotia');
  expect(both).toContain("like '% NEW GLASGOW %'");
  expect(both).toContain("like '% PICTOU COUNTY %'");
  expect(both).toContain("like '% PICTOU %'");
  expect(both).not.toContain('NOVA');
  expect(await where("St. Mary's")).toContain("like '% ST MARYS %'");
  // Wildcards and quotes never reach the pattern.
  expect(await where("100%_'; Bay")).toContain("like '% 100 BAY %'");
  const invalid = await runToolContract(searchRecordsTool, {
    source: 'ns_deaths',
    last_name: 'Smith',
    place: '%_',
  });
  expectInvalid(invalid, 'at least one letter or digit', 'empty_term');
});

it('estimates a birth year from the age at death and filters on both possible years', async () => {
  const queries = serve([{ lastname: 'Riley', firstname: 'Earl', year: '1970', age_years: '68' }]);
  const { page } = await search({
    source: 'ns_deaths',
    last_name: 'Riley',
    birth_year_from: 1900,
    birth_year_to: 1901,
  });
  // Someone aged 68 in 1970 was born in 1901 or 1902, so an upper bound of 1901 still includes them.
  expect(queries[0]?.where).toContain('year - age_years >= 1900');
  expect(queries[0]?.where).toContain('year - age_years <= 1902');
  expect(page.records[0]?.details).toMatchObject({
    age_years: '68',
    estimated_birth_year: '1901–1902',
  });
  expect(page.notices).toContain(
    'Birth years are estimated from the age in each entry, which leaves two possible years. Entries without an age are left out.',
  );
});

it('reads Calgary years that run into the month and lists the others in the plot', async () => {
  serve([
    {
      cemetery_name: 'QUEENS_PARK',
      first_name: 'SUEY',
      middle_name: 'LEEN',
      last_name: 'WONG',
      interment_year: '2004',
      month: 'MAR',
      date_of_burial: '2004-MAR',
      deceased_age: '99',
      section: 'CA',
      block: 'N',
      lot: '57',
      interments_plot: 'FRANK WONG<br>MAY WONG<br>',
    },
    {
      last_name: 'WONG',
      interment_year: '195003',
      month: 'MAR',
      date_of_burial: '1950032115',
      deceased_age: 'STILLBORN',
      interments_plot: '1939  OTHERS FOR THIS PLOT',
    },
    { last_name: 'WONG', interment_year: '2915', month: 'APR', date_of_burial: '2915-APR' },
  ]);
  const { page } = await search({ source: 'calgary_burials', last_name: 'Wong' });
  expect(page.records[0]).toMatchObject({
    record_type: 'burial',
    event_date: { raw: '2004-MAR', year: 2004, month: 3 },
    details: {
      cemetery: 'QUEENS_PARK',
      section: 'CA',
      block: 'N',
      lot: '57',
      age: '99',
      estimated_birth_year: '1904–1905',
      others_in_plot: ['FRANK WONG', 'MAY WONG'],
    },
  });
  expect(page.records[1]).toMatchObject({
    event_date: { raw: '1950032115', year: 1950, month: 3 },
    details: { age: 'STILLBORN', others_in_plot: '1939  OTHERS FOR THIS PLOT' },
  });
  expect(page.records[1]?.details).not.toHaveProperty('estimated_birth_year');
  expect(page.records[2]?.event_date).toEqual({ raw: '2915-APR' });
});

it('matches a bracketed second surname and a cemetery name in the burial registers', async () => {
  const queries = serve([]);
  await search({ source: 'winnipeg_burials', last_name: 'Schmidt', place: 'Brookside' });
  // `Smith (Schmidt)` is one surname field, so the name also matches as a whole word.
  expect(queries[0]?.where).toContain("like '% SCHMIDT %'");
  expect(queries[0]?.where).toContain("like '% BROOKSIDE %'");
});

it('falls back to the date of death for a burial without its own date and drops impossible ages', async () => {
  serve([
    {
      last_name: 'Smith',
      first_name: 'Ada',
      date_of_death: '1939-03-12T00:00:00.000',
      age: '-1',
      cemetery: 'Brookside Cemetery',
      section_lot_grave: '22-1586-0',
    },
    { last_name: 'Smith', date_of_burial: '0193-06-16T00:00:00.000', age: '60' },
  ]);
  const { page } = await search({ source: 'winnipeg_burials', last_name: 'Smith' });
  expect(page.records[0]?.event_date).toEqual({
    raw: '1939-03-12',
    year: 1939,
    month: 3,
    day: 12,
    status: 'date of death, no burial date recorded',
  });
  expect(page.records[0]?.details).toMatchObject({
    date_of_death: '1939-03-12',
    plot: '22-1586-0',
  });
  expect(page.records[0]?.details).not.toHaveProperty('age');
  // The year 193 is a typing error, so it dates neither the burial nor the birth.
  expect(page.records[1]?.event_date).toEqual({ raw: '0193-06-16' });
  expect(page.records[1]?.details).not.toHaveProperty('estimated_birth_year');
});

it('leaves out parents the ACT index names only as unknown', async () => {
  serve([
    {
      reg_no: '20000006',
      surname: 'WILLIS',
      given_names: 'UNNAMED',
      date_of_death: '1930-03-12T00:00:00.000',
      father_surname: 'Unknown',
      father_given_names: 'Unknown',
      mother_surname: 'SMITH',
      mother_given_names: 'Mary',
    },
  ]);
  const { page } = await search({ source: 'act_deaths', last_name: 'Willis' });
  expect(page.records[0]).toMatchObject({
    persons: [
      { name: 'UNNAMED WILLIS', role: 'decedent' },
      { name: 'Mary SMITH', role: 'mother' },
    ],
    event_date: { raw: '1930-03-12', year: 1930, month: 3, day: 12 },
    details: { registration_number: '20000006' },
  });
});

it('names parents and spouses on a recent death only when they cannot be living', async () => {
  const death = {
    lastname: 'Riley',
    firstname: 'Earl',
    year: '1970',
    father_first_name: 'John',
    father_last_name: 'Riley',
    spouse: 'Ada Riley',
  };
  const kin = async () => {
    const { page } = await search({ source: 'ns_deaths', last_name: 'Riley' });
    return page.records.map(({ persons, details }) => [persons.length > 1, 'spouse' in details]);
  };
  // Aged 68 in 1970, so the father was born by 1890. A widow could have been born as late as 1958.
  const rows = [
    { ...death, age_years: '68' },
    { ...death, age_years: '3' },
    death,
    { ...death, year: '1920' },
  ];
  serve(rows);
  expect(await kin()).toEqual(rows.map(() => [true, true]));

  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  serve(rows);
  expect(await kin()).toEqual([
    [true, false],
    [false, false],
    [false, false],
    [true, true],
  ]);
  serve([
    {
      surname: 'WILLIS',
      given_names: 'ANN',
      date_of_death: '1996-03-12T00:00:00.000',
      mother_surname: 'SMITH',
      mother_given_names: 'Mary',
    },
  ]);
  const { page } = await search({ source: 'act_deaths', last_name: 'Willis' });
  expect(page.records[0]?.persons).toEqual([{ name: 'ANN WILLIS', role: 'decedent' }]);
  expect(page.notices).toContain(
    `Historical privacy filtering leaves out parents and spouses who may have been born after ${cutoff}.`,
  );
});

const trial = {
  codi: '135218',
  cognoms: 'ABAD ALFONSO',
  nom: 'Erundina',
  sexe: 'Dona',
  edat: '43',
  municipi_naixement: 'Alcoi',
  prov_ncia_naixement: 'Alacant',
  pedanies_agregats_residencia: '--',
  municipi_resid_ncia: 'Barcelona',
  tipus_procediment_1: 'Consells de guerra []',
  any_inicial: '1942',
  pena: 'Sobreseïment',
  ref_num_arxiu: '37729',
};

it('labels a Catalan trial in English and keeps its archive reference', async () => {
  const queries = serve([trial, { ...trial, edat: '9999' }]);
  const { page } = await search({ source: 'es_catalonia_trials', last_name: 'Alfonso' });
  // Either Spanish surname matches, as a whole word of the surname field.
  expect(queries[0]?.where).toContain("like '% ALFONSO %'");
  expect(page.records[0]).toMatchObject({
    record_type: 'court case',
    persons: [{ name: 'Erundina ABAD ALFONSO', role: 'defendant' }],
    event_date: { raw: '1942', year: 1942 },
    details: {
      record_code: '135218',
      sex: 'female',
      age: '43',
      birthplace_town: 'Alcoi',
      birthplace_province: 'Alacant',
      residence_town: 'Barcelona',
      proceeding: 'Consells de guerra',
      outcome: 'Sobreseïment',
      archive_reference: '37729',
      estimated_birth_year: '1898–1899',
    },
  });
  expect(page.records[0]?.event_place).toBeUndefined();
  expect(page.records[0]?.details).not.toHaveProperty('residence_village');
  // 9999 marks an unknown age.
  expect(page.records[1]?.details).not.toHaveProperty('age');
  expect(page.records[1]?.details).not.toHaveProperty('estimated_birth_year');
});

it.each([
  ['El Vendrell', '% VENDRELL %'],
  ['L’Hospitalet de Llobregat', '% HOSPITALET DE LLOBREGAT %'],
  ['Hospitalet de Llobregat, l’', '% HOSPITALET DE LLOBREGAT %'],
  ['Lérida, Spain', '% LLEIDA %'],
  ['La Coruña', '% CORUNYA %'],
])('finds Catalan place %j under its published form', async (place, pattern) => {
  const queries = serve([]);
  await search({ source: 'es_catalonia_trials', last_name: 'Martínez', place });
  expect(queries[0]?.where).toContain(`like '${pattern}'`);
});

it('withholds trial defendants whose estimated birth is within 100 years or unknown', async () => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  const queries = serve([]);
  const { page } = await search({ source: 'es_catalonia_trials', last_name: 'Garcia' });
  expect(queries[0]?.where).toContain(
    `any_inicial - case(edat between 12 and 120, edat) <= ${cutoff}`,
  );
  expect(page.notices).toContain(
    `Historical privacy filtering includes people born by ${cutoff}, estimated from their age. Entries without an age are withheld.`,
  );
});

const collection = (description: string) => ({
  collection: { url: 'https://libguides.ctstatelibrary.org/hgindexes/x', description },
  surname: 'Smith',
  given_name: 'John',
});

it('filters the Connecticut library index by the years each free-text date can stand for', async () => {
  const queries = serve([
    { ...collection('Gov. Jonathan Trumbull Papers (1631-1784)'), date: '1777-80', loc: 'Vol. 8' },
    { ...collection('Gov. Jonathan Trumbull Papers (1631-1784)'), date: '1772, 1774' },
    { ...collection('Inquests into Deaths 1711-1892'), date: '1781' },
    // Pauper rows hold record numbers in the date column.
    { ...collection('Connecticut Paupers 1844 – 1907'), date: '1779' },
    { ...collection("WW1 Veterans' Questionnaires"), notes: 'Foreign service: No' },
    { ...collection('Conservators & Guardians, 1699-1900'), date: '1845' },
  ]);
  const { page } = await search({
    source: 'ct_library_index',
    last_name: 'Smith',
    year_from: 1779,
    year_to: 1781,
  });
  expect(queries).toHaveLength(1);
  expect(queries[0]?.where).toContain("collection.url not like '%DivorcesIndex'");
  expect(queries[0]?.where).toContain(
    "collection.description != 'Conservators & Guardians 1699-1900'",
  );
  expect(page.total).toBe(2);
  expect(page.records.map(({ event_date }) => event_date)).toEqual([
    { raw: '1777-80' },
    { raw: '1781', year: 1781 },
  ]);
  expect(page.records[0]?.details).toMatchObject({
    collection: { description: 'Gov. Jonathan Trumbull Papers (1631-1784)' },
    citation: 'Vol. 8',
  });
  expect(page.notices).toEqual([
    '2 more matching entries have no readable date, so the year filter leaves them out. Search without years to see them.',
  ]);
});

it('counts and pages free-text years across upstream pages', async () => {
  const rows = Array.from({ length: 5003 }, (_, i) => ({
    ...collection('Inquests into Deaths 1711-1892'),
    date: i % 2 ? '1800' : '1850',
    notes: `row ${i}`,
  }));
  const queries = serve(rows);
  const input = { source: 'ct_library_index', last_name: 'Smith', year_from: 1850, limit: 2 };
  const { page } = await search({ ...input, offset: 2500 });
  expect(queries).toHaveLength(2);
  // Rows 0, 2, … 5002 are from 1850.
  expect(page).toMatchObject({ total: 2502, has_more: false });
  expect(page.records.map(({ details }) => details.notes)).toEqual(['row 5000', 'row 5002']);
  const first = await search(input);
  expect(first.page).toMatchObject({ total: 2502, has_more: true, next_offset: 2 });
  const past = await search({ ...input, offset: 2502 });
  expect(past.page).toMatchObject({ total: 2502, records: [], has_more: false });
  expect(past.page.notices).toContain(
    'Offset is past the last visible match. Restart at offset 0.',
  );
});

it('leaves out military portraits only where living people are withheld', async () => {
  serve([
    { ...collection('Military Service Personnel Photograph Collection Index, c.1938-1953') },
    { ...collection('Connecticut Nurses Census 1917'), date: '1917' },
  ]);
  const input = { source: 'ct_library_index', last_name: 'Smith' };
  expect((await search(input)).page.total).toBe(2);
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  const { page } = await search(input);
  expect(page).toMatchObject({ total: 1, records: [{ event_date: { year: 1917 } }] });
  expect(page.notices).toContain(
    'Historical privacy filtering leaves out entries that may name a living person.',
  );
});

it('withholds later probate cases that name a ward and keeps the rest', async () => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  const entry = { last: 'Example', first: 'Ada' };
  serve([
    { ...entry, probate_date: '15 May 1954', comments: 'Guardianship of minor by uncle' },
    { ...entry, probate_date: 'N/A', comments: 'minor, child of A. Example, ages 16 and 14' },
    { ...entry, probate_date: 'N/A', comments: 'Checks relating to her affairs dated 1965-1966' },
    // Visible: a death on record, a year before the cutoff, and a file that names no ward.
    { ...entry, probate_date: '14 Aug 1959', death_date: '24 Jul 1959', comments: 'kept 1' },
    { ...entry, probate_date: '22 May 1895', comments: 'Guardianship of a minor, kept 2' },
    { ...entry, probate_date: 'N/A', comments: 'minor, vouchers dated Apr 1897 to 1904, kept 3' },
    { ...entry, probate_date: 'N/A', comments: 'transferred to box # 64, kept 4' },
  ]);
  const { page } = await search({ source: 'santa_clara_probate', last_name: 'Example' });
  expect(page.total).toBe(4);
  expect(page.records.map(({ details }) => String(details.comments).slice(-6))).toEqual([
    'kept 1',
    'kept 2',
    'kept 3',
    'kept 4',
  ]);
});

it('reads two-digit years in the county wills as 1900s', async () => {
  serve([
    { surname: 'Abell', given_name: 'Charles S.', date: '21-Oct-31', notes: 'handwritten' },
    { surname: 'Abell', given_name: 'Charles S.', date: '4/4/1957', notes: 'N/A' },
  ]);
  const { page } = await search({
    source: 'santa_clara_wills',
    last_name: 'Abell',
    year_from: 1930,
    year_to: 1932,
  });
  expect(page.total).toBe(1);
  expect(page.records[0]).toMatchObject({
    record_type: 'will',
    persons: [{ name: 'Charles S. Abell', role: 'testator' }],
    event_date: { raw: '21-Oct-31', year: 1931, month: 10, day: 21 },
    details: { notes: 'handwritten' },
  });
});

it('filters inquests by birthplace and by the birth years their ages allow', async () => {
  const queries = serve([
    { last_name: 'Rogers', first_name: 'A', date_of_death: '3/5/1906', age: '39' },
    { last_name: 'Rogers', first_name: 'B', date_of_death: 'Aug11th1944', age: '62yr 5mo' },
    { last_name: 'Rogers', first_name: 'C', date_of_death: '3/5/1906', age: '&nbsp;' },
  ]);
  const { page } = await search({
    source: 'santa_clara_inquests',
    last_name: 'Rogers',
    birth_place: 'San Jose, California',
    birth_year_from: 1880,
    birth_year_to: 1890,
  });
  expect(queries[0]?.where).toContain("like '% SAN JOSE %'");
  expect(queries[0]?.where).toContain("like '% CALIFORNIA %'");
  expect(page.records.map(({ persons }) => persons[0]?.name)).toEqual(['B Rogers']);
  expect(page.records[0]?.details).toMatchObject({ estimated_birth_year: '1881–1882' });
});

it.each([
  ['62', 62],
  ['abt 60', 60],
  ['about 21yrs', 21],
  ['62yr 5mo 18days', 62],
  ['1mos11days', 0],
  ['18 months', 1],
  ['54 weeks', 1],
  ['1da y', undefined],
  ['4 1/2', undefined],
  ['4-5 yrs', undefined],
  ['0yr 1mo', 0],
  // Two ages, no age, and an impossible one.
  ['18 or 19', undefined],
  ['unknown', undefined],
  ['621', undefined],
])('reads an inquest age %j as %j whole years', (text, years) => {
  expect(yearsOfAge(text)).toBe(years);
});

it.each([
  ['SMITH, JOHN HENRY', { last_name: 'Smith' }, true],
  ['SMITH JOHN HENRY', { last_name: 'Smith', first_name: 'John' }, true],
  ['SMITHSON JOHN', { last_name: 'Smith' }, false],
  ['SMITH JR, JOHN', { last_name: 'Smith', first_name: 'John' }, true],
  ['SMITH JOHNSON', { last_name: 'Smith', first_name: 'John' }, false],
  ["O'BRIEN JOHN", { last_name: 'OBrien', first_name: 'john' }, true],
  ['VAN DYKE JOHN', { last_name: 'Van Dyke', first_name: 'John' }, true],
  // With a comma the surname is known, so part of it is not a match.
  ['VAN DYKE, JOHN', { last_name: 'Van' }, false],
  ['JOHN, SMITH', { last_name: 'Smith' }, false],
  ['ADAMS, MARY E', { first_name: 'Mary' }, true],
  ['MARY, ADAM', { first_name: 'Mary' }, false],
])('reads the whole name %j against %j', (text, names, expected) => {
  expect(matchesWholeName(text, names)).toBe(expected);
});

it('searches Macoupin names held in one column, for either marriage party', async () => {
  const queries = serve([
    { groom_name: 'SMITHSON JOHN', bride_name: 'TABOR MARY', date_of_marriage: 'Tue Jan 22 1839' },
    {
      groom_name: 'NELSON ALEXANDER',
      bride_name: 'SMITH RACHEL',
      date_of_marriage: 'Thu Nov 05 1829',
    },
    { groom_name: 'SMITH JOHN', bride_name: 'SHARP MOLLIE A', date_of_marriage: 'Thu Apr 14 1881' },
  ]);
  const { page } = await search({
    source: 'macoupin_marriages',
    last_name: 'Smith',
    year_to: 1850,
  });
  expect(queries[0]?.where).toContain("like 'SMITH%'");
  expect(page).toMatchObject({
    total: 1,
    records: [
      {
        persons: [
          { name: 'NELSON ALEXANDER', role: 'groom' },
          { name: 'SMITH RACHEL', role: 'bride' },
        ],
        event_date: { raw: 'Thu Nov 05 1829', year: 1829, month: 11, day: 5 },
      },
    ],
  });
});

it.each([
  ['calgary_burials', 'interment_year is not null'],
  ['winnipeg_burials', 'coalesce(date_of_burial,date_of_death) is not null'],
  ['canberra_burials', 'coalesce(date_of_burial,date_of_death) is not null'],
])(
  'leaves out %s plots without a date, which a living person can have reserved',
  async (source, dated) => {
    const queries = serve([]);
    await search({ source, last_name: 'Smith' });
    expect(queries).toHaveLength(2);
    for (const { where } of queries) expect(where).toContain(dated);
  },
);
