/** @fileoverview The Walloon birth, death, marriage and burial tables, through the tool and the fetch boundary. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { readFrenchDate } from '../../src/services/odwb/french-date.js';
import { splitSpouse } from '../../src/services/odwb/tables.js';
import { expectInvalid, mockFetch, search } from './fixtures.js';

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

/** Answer a table's export with rows and collect each query. Metadata reads fail unless given a date. */
function serve(rows: Row[], processed?: string) {
  const queries: { path: string; where: string; order: string; limit: string }[] = [];
  mockFetch((url) => {
    if (!url.pathname.endsWith('/exports/json'))
      return processed
        ? { metas: { default: { data_processed: processed } } }
        : new Response(null, { status: 503 });
    const query = url.searchParams;
    queries.push({
      path: `${url.host}${url.pathname}`,
      where: query.get('where') ?? '',
      order: query.get('order_by') ?? '',
      limit: query.get('limit') ?? '',
    });
    return rows;
  });
  return queries;
}

const birth = (nom: string, prenom: string, date: string | null, lieu = 'Feluy') => ({
  references: null,
  nom,
  prenom,
  date,
  lieu,
});

it.each([
  ['1848', { year: 1848 }, [1848, 1848]],
  ['12.10.1708', { year: 1708, month: 10, day: 12 }, [1708, 1708]],
  ['05/03/2023', { year: 2023, month: 3, day: 5 }, [2023, 2023]],
  ['23041849', { year: 1849, month: 4, day: 23 }, [1849, 1849]],
  ['Vers 1848', { year: 1848, status: 'approximate' }, [1848, 1848]],
  ['Avant 1903', { status: 'before 1903' }, [1903, 1903]],
  ['av.05.1913', { status: 'before 1913' }, [1913, 1913]],
  ['AV. 1563', { status: 'before 1563' }, [1563, 1563]],
  ['185.', { status: 'between 1850 and 1859' }, [1850, 1859]],
  ['169?', { status: 'between 1690 and 1699' }, [1690, 1699]],
  ['17??', { status: 'between 1700 and 1799' }, [1700, 1799]],
  ['AN 12', { status: 'between 1803 and 1804' }, [1803, 1804]],
])('reads the French date %s', (raw, date, years) => {
  expect(readFrenchDate(raw, [1350, 2026])).toEqual({ date: { raw, ...date }, years });
});

it.each(['ap. 1905', 'ap, 1905', 'ap.1905', 'après 1905', 'apèes 1905', 'Après 1905'])(
  'marks %s as open ended',
  (raw) => {
    expect(readFrenchDate(raw, [1350, 2026])).toEqual({
      date: { raw, status: 'after 1905' },
      years: [1905, 1905],
      openEnded: true,
    });
  },
);

it.each([
  ['8191', {}],
  ['en bas âge', {}],
  ['178', {}],
  ['av.04.11.169', { status: 'before' }],
  ['Vers 1170', { status: 'approximate' }],
])('keeps the unusable date %s as text only', (raw, date) => {
  expect(readFrenchDate(raw, [1350, 2026])).toEqual({ date: { raw, ...date } });
});

it.each([
  ['Angeline DELATTRE', 'Angeline', 'DELATTRE'],
  ['Martin de LEAU', 'Martin', 'de LEAU'],
  ['Maximilien DUBOIS d’ENGHIEN', 'Maximilien', 'DUBOIS d’ENGHIEN'],
  ['Pierre Joseph François G BOISSEAUX', 'Pierre Joseph François G', 'BOISSEAUX'],
  ['Joséphine Hainaut', 'Joséphine', 'Hainaut'],
  ['ROLAND', undefined, 'ROLAND'],
])('splits the spouse %s', (name, given, surname) => {
  expect(splitSpouse(name)).toEqual({ given, surname });
});

it('returns a birth with its place, reference and update date', async () => {
  const queries = serve(
    [
      {
        references: '2184509',
        nom: 'LAURENT',
        prenom: 'Adolphe Eugène',
        date: '1845',
        lieu: 'Feluy',
      },
    ],
    '2025-11-12T09:21:57.234000+00:00',
  );
  const page = await search({
    source: 'be_seneffe_births',
    last_name: 'Laurent',
    first_name: 'adolphe eugene',
    place: 'Feluy, Hainaut, Belgium',
  });
  expect(queries).toEqual([
    {
      path: 'www.odwb.be/api/explore/v2.1/catalog/datasets/genealogie-naissances-seneffe/exports/json',
      where:
        '(((nom like "LAURENT" or nom like "AURENT" or nom like "URENT") and prenom like "ADOLPHE EUGENE")) and (lieu like "FELUY")',
      order: 'nom,prenom',
      limit: '-1',
    },
  ]);
  expect(page).toEqual({
    source: 'be_seneffe_births',
    total: 1,
    offset: 0,
    limit: 10,
    has_more: false,
    as_of: '2025-11-12',
    records: [
      {
        record_type: 'birth',
        persons: [{ name: 'Adolphe Eugène LAURENT', role: 'child' }],
        event_date: { raw: '1845', year: 1845 },
        event_place: 'Feluy',
        details: {
          publisher: 'Commune de Seneffe, from the Cercle de Généalogie de Seneffe',
          dataset: 'genealogie-naissances-seneffe',
          reference: '2184509',
        },
        url: 'https://www.odwb.be/explore/dataset/genealogie-naissances-seneffe/',
      },
    ],
    notices: [],
  });
});

it.each([
  ['Desalle', ['de SALLE', 'DESALLE', 'de SALLE ou  DESALLE']],
  ['De Salle', ['de SALLE', 'DESALLE', 'de SALLE ou  DESALLE']],
  ['Salle', ['de SALLE', 'de SALLE ou  DESALLE']],
  ["D'Hondt", ["D'HONDT"]],
  ['dhondt', ["D'HONDT"]],
  ['Vandenbroeck', ['VANDEN-BROECK', 'VAN DEN BROECK']],
  ['restiaux', ['RESTIAU(X)']],
  ['Peterinck', ['PÉTERINCK']],
])('finds the surname %s in any spacing', async (last_name, expected) => {
  const surnames = [
    'de SALLE',
    'DESALLE',
    'de SALLE ou  DESALLE',
    'LASALLE',
    "D'HONDT",
    'HONDTS',
    'VANDEN-BROECK',
    'VAN DEN BROECK',
    'BROECKX',
    'RESTIAU(X)',
    'PÉTERINCK',
  ];
  serve(surnames.map((nom) => birth(nom, 'Marie', '1800')));
  const page = await search({ source: 'be_seneffe_births', last_name, limit: 50 });
  expect(page.records.map(({ persons }) => persons[0]?.name)).toEqual(
    expected.map((nom) => `Marie ${nom.replaceAll('  ', ' ')}`),
  );
});

it('asks the portal for the parts of a surname it indexes', async () => {
  const queries = serve([]);
  await search({ source: 'be_seneffe_births', last_name: "D'Hondt" });
  await search({ source: 'be_seneffe_births', last_name: 'Desalle' });
  expect(queries[0]?.where).toContain('nom like "HONDT"');
  expect(queries[1]?.where).toContain('nom like "SALLE"');
});

it('sends caller text to the portal only as letters and digits', async () => {
  const queries = serve([]);
  await search({
    source: 'be_seneffe_births',
    last_name: 'Laurent" or nom like "*',
    place: 'Feluy") or (1=1',
  });
  const quoted = [...(queries[0]?.where.matchAll(/"([^"]*)"/gu) ?? [])].map((match) => match[1]);
  expect(quoted.every((term) => /^[A-Z0-9 ]+$/u.test(term ?? ''))).toBe(true);
  expect(queries[0]?.where.replace(/"[^"]*"/gu, '')).toMatch(/^[(). a-z_]*$/u);
});

it('refuses a name without letters or digits', async () => {
  serve([]);
  expectInvalid(
    await runToolContract(searchRecordsTool, { source: 'be_seneffe_births', last_name: '...' }),
    'at least one letter or digit',
    'empty_term',
  );
});

it('matches a given name from the start of the field and a town as whole words', async () => {
  serve([
    birth('DUBOIS', 'Marie Joseph', '1750', 'Fayt-lez-Seneffe'),
    birth('DUBOIS', 'Anne Marie', '1751', 'Seneffe'),
    birth('DUBOIS', 'Mariette', '1752', 'Seneffe'),
    birth('DUBOIS', 'Marie', '1753', 'Non cité'),
  ]);
  const page = await search({
    source: 'be_seneffe_births',
    last_name: 'Dubois',
    first_name: 'marie',
  });
  expect(page.records.map(({ event_date }) => event_date?.year)).toEqual([1750, 1753]);
  expect(page.records[1]?.event_place).toBeUndefined();
  const town = await search({
    source: 'be_seneffe_births',
    last_name: 'Dubois',
    place: 'Fayt lez Seneffe',
  });
  expect(town.records.map(({ event_date }) => event_date?.year)).toEqual([1750]);
});

it('filters years on the date each entry states and counts the undated ones', async () => {
  serve([
    birth('DUBOIS', 'Exact', '1848'),
    birth('DUBOIS', 'About', 'Vers 1849'),
    birth('DUBOIS', 'Before', 'Avant 1850'),
    birth('DUBOIS', 'Decade', '184.'),
    birth('DUBOIS', 'Later', '1851'),
    birth('DUBOIS', 'Zero', '0000'),
    birth('DUBOIS', 'Blank', null),
    birth('DUBOIS', 'Typo', '8191'),
  ]);
  const page = await search({
    source: 'be_seneffe_births',
    last_name: 'Dubois',
    year_from: 1848,
    year_to: 1850,
  });
  expect(page.records.map(({ persons }) => persons[0]?.name)).toEqual([
    'Exact DUBOIS',
    'About DUBOIS',
    'Before DUBOIS',
    'Decade DUBOIS',
  ]);
  expect(page.notices).toEqual([
    '3 more matching entries have no readable date, so the year filter leaves them out. Search without years to see them.',
  ]);
});

it('withholds births that are recent, undated or only known to be later than a year', async () => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  const rows = [
    birth('DUBOIS', 'Old', String(cutoff)),
    birth('DUBOIS', 'Before', `Avant ${cutoff}`),
    birth('DUBOIS', 'Recent', String(cutoff + 1)),
    birth('DUBOIS', 'After', 'ap. 1905'),
    birth('DUBOIS', 'Undated', '0000'),
  ];
  serve(rows);
  const page = await search({ source: 'be_seneffe_births', last_name: 'Dubois' });
  expect(page.total).toBe(2);
  expect(page.records.map(({ persons }) => persons[0]?.name)).toEqual([
    'Old DUBOIS',
    'Before DUBOIS',
  ]);
  expect(page.notices).toEqual([
    `Historical privacy filtering includes known event years through ${cutoff}.`,
  ]);
});

it('shows recent deaths under the same policy', async () => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  serve([
    { reference: 13857036, nom: 'LAURENT', prenoms: 'Abel', an: '2005', lieu_de_deces: 'Seneffe' },
  ]);
  const page = await search({ source: 'be_seneffe_deaths', last_name: 'Laurent' });
  expect(page.records).toMatchObject([
    { event_date: { raw: '2005', year: 2005 }, details: { reference: '13857036' } },
  ]);
});

const marriage = (nom: string, prenoms: string, spouse: string | null, more: Row = {}) => ({
  reference: null,
  an: '1844',
  lieu_du_mariage: 'Fayt-lez-Seneffe',
  nom,
  prenoms,
  nom_et_prenoms_du_conjoint: spouse,
  ...more,
});

it('returns a marriage listed under each spouse once, with the reference either row states', async () => {
  const queries = serve([
    marriage('DELATTRE', 'Angeline', 'Pierre François QUINTART'),
    marriage('QUINTART', 'Pierre François', 'Angeline DELATTRE', { reference: 6284401 }),
    marriage('DELATTRE', 'Angeline', 'Pierre François QUINTART', { an: '1845' }),
  ]);
  const page = await search({ source: 'be_seneffe_marriages', last_name: 'Delattre' });
  expect(queries[0]?.where).toContain('nom_et_prenoms_du_conjoint like "DELATTRE"');
  expect(page.total).toBe(2);
  expect(page.records[0]).toMatchObject({
    persons: [
      { name: 'Angeline DELATTRE', role: 'spouse' },
      { name: 'Pierre François QUINTART', role: 'spouse' },
    ],
    event_date: { raw: '1844', year: 1844 },
    details: { reference: '6284401' },
  });
});

it('withholds Seneffe marriages newer than 85 years while allowing 1926–1941 entries', async () => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  serve([
    marriage('DELATTRE', 'Angeline', 'Pierre QUINTART', { an: String(cutoff + 1) }),
    marriage('DELATTRE', 'Marie', 'Jean DUBOIS', { an: String(marriageCutoff) }),
    marriage('DELATTRE', 'Claire', 'Paul MARTIN', { an: String(marriageCutoff + 1) }),
    marriage('DELATTRE', 'Paula', null, { an: 'Couple' }),
  ]);
  const page = await search({ source: 'be_seneffe_marriages', last_name: 'Delattre' });
  expect(page.total).toBe(2);
  expect(page.records.map(({ event_date }) => event_date?.year)).toEqual([
    cutoff + 1,
    marriageCutoff,
  ]);
  expect(page.notices).toEqual([
    `Historical privacy filtering includes known event years through ${marriageCutoff}.`,
  ]);
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'be_seneffe_marriages',
      last_name: 'Delattre',
      year_from: marriageCutoff + 1,
    }),
    `through ${marriageCutoff}`,
    'years_outside_privacy',
  );
});

it('matches both names of a marriage on one spouse and never a given name as a surname', async () => {
  serve([
    marriage('QUINTART', 'Pierre', 'Marie Joseph BARIGANT'),
    marriage('JOSEPH', 'Pierre', 'Marie DUBOIS'),
    marriage('RASPE', 'Paula', null, { an: 'Couple' }),
  ]);
  const names = async (input: Row) =>
    (await search({ source: 'be_seneffe_marriages', ...input })).records.map(
      ({ persons }) => persons[0]?.name,
    );
  expect(await names({ last_name: 'Joseph' })).toEqual(['Pierre JOSEPH']);
  expect(await names({ last_name: 'Barigant', first_name: 'Marie' })).toEqual(['Pierre QUINTART']);
  expect(await names({ last_name: 'Barigant', first_name: 'Pierre' })).toEqual([]);
  const couple = await search({ source: 'be_seneffe_marriages', last_name: 'Raspe' });
  expect(couple.records[0]).toMatchObject({
    persons: [{ name: 'Paula RASPE', role: 'spouse' }],
    details: { note: 'Listed as a couple, without a marriage date.' },
  });
  expect(couple.records[0]?.event_date).toBeUndefined();
});

const burial = (nom: string, more: Row = {}) => ({
  gid: '17044',
  nom,
  prenom: 'Jean',
  cimetiere: 'Flawinne ancien',
  emplacement: 'T423',
  d_naiss: 'Vide',
  lieu_naiss: null,
  d_deces: 'Vide',
  lieu_deces: null,
  d_inhume: 'Vide',
  geo_point_2d: null,
  ...more,
});

it('returns a burial with its plot, coordinates, birth and death', async () => {
  serve([
    burial('Vermeren', {
      d_naiss: '16/01/1933',
      lieu_naiss: 'Flawinne',
      d_deces: '25/12/1999',
      lieu_deces: 'Namur',
      d_inhume: '28/12/1999',
      geo_point_2d: { lon: 4.810369607350192, lat: 50.45669968260118 },
    }),
  ]);
  const page = await search({
    source: 'be_namur_burials',
    last_name: 'Vermeren',
    birth_year_from: 1933,
    birth_year_to: 1933,
    birth_place: 'Flawinne',
    place: 'Flawinne, Namur',
  });
  expect(page.records[0]).toMatchObject({
    event_date: { raw: '28/12/1999', year: 1999, month: 12, day: 28 },
    event_place: 'Flawinne ancien',
    details: {
      birth_date: '16/01/1933',
      birth_place: 'Flawinne',
      death_date: '25/12/1999',
      death_place: 'Namur',
      plot: 'T423',
      grave_location: { lat: 50.45669968260118, lon: 4.810369607350192 },
      gid: '17044',
    },
  });
});

it('leaves out plots without a death or burial date in every mode', async () => {
  serve([
    burial('Remy'),
    burial('Remy', { d_naiss: '16/01/1950' }),
    burial('Remy', { d_inhume: '00/00/0000' }),
    burial('Remy', { d_deces: '03/02/1950', gid: '9' }),
  ]);
  const page = await search({ source: 'be_namur_burials', last_name: 'Remy' });
  expect(page.total).toBe(1);
  expect(page.records[0]?.event_date).toEqual({
    raw: '03/02/1950',
    year: 1950,
    month: 2,
    day: 3,
    status: 'date of death, no burial date recorded',
  });
});

it('finds a moved grave by the year of death or of burial, and excludes unknown births', async () => {
  serve([burial('Remy', { d_deces: '03/02/1935', d_inhume: '01/06/1990' })]);
  const total = async (input: Row) =>
    (await search({ source: 'be_namur_burials', last_name: 'Remy', ...input })).total;
  expect(await total({ year_from: 1935, year_to: 1935 })).toBe(1);
  expect(await total({ year_from: 1990, year_to: 1990 })).toBe(1);
  expect(await total({ year_from: 1991 })).toBe(0);
  expect(await total({ birth_year_from: 1850, birth_year_to: 1950 })).toBe(0);
});

it('pages a filtered result and reports an offset past the end', async () => {
  serve(Array.from({ length: 5 }, (_, i) => birth('DUBOIS', `Child${i}`, String(1800 + i))));
  const query = { source: 'be_seneffe_births', last_name: 'Dubois', limit: 2 };
  const second = await search({ ...query, offset: 2 });
  expect(second).toMatchObject({ total: 5, has_more: true, next_offset: 4 });
  expect(second.records.map(({ event_date }) => event_date?.year)).toEqual([1802, 1803]);
  const past = await search({ ...query, offset: 9 });
  expect(past).toMatchObject({ total: 5, records: [], has_more: false });
  expect(past.notices).toEqual(['Offset is past the last visible match. Restart at offset 0.']);
});
