/** @fileoverview The Swedish birth and marriage registers, through the tools and the fetch boundary. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getRecordTool } from '../../src/mcp-server/tools/definitions/get-record.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { patronymStem, prefixTerm, terms } from '../../src/services/riksarkivet/name-terms.js';
import { expectInvalid, expectParity, mockFetch, search } from './fixtures.js';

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

type Metadata = Record<string, string>;
const item = (id: string, metadata: Metadata, image?: string) => ({
  type: 'Record',
  metadata,
  id,
  objectType: 'Register',
  _links: {
    self: `https://data.riksarkivet.se/register/${id}`,
    ...(image && { image: [image] }),
  },
});
type Item = ReturnType<typeof item>;

/** Answer each search from the list `pick` chooses, honoring offset and limit, and collect the requests. */
function serve(pick: (filters: Metadata) => Item[]) {
  const requests: { path: string; filters: Metadata }[] = [];
  mockFetch((url) => {
    if (url.origin !== 'https://data.riksarkivet.se')
      return new Response('unexpected origin', { status: 404 });
    const filters = Object.fromEntries(url.searchParams);
    requests.push({ path: `${url.host}${url.pathname}`, filters });
    const found = pick(filters);
    const offset = Number(filters.offset);
    const items = found.slice(offset, offset + Number(filters.limit));
    return { totalHits: found.length, hits: items.length, offset, items };
  });
  return requests;
}

async function readRecord(record_id: string) {
  const result = await runToolContract(getRecordTool, { record_id });
  expectParity(result);
  return getRecordTool.output.parse(result.structuredContent);
}

const childNotice = (read: string) =>
  `The register names a child without a surname, so last_name matched ${read}. For a child with no father named, search the mother with relation_type=mother.`;

it('finds a child by given name and patronymic', async () => {
  const requests = serve(() => [
    item(
      'HcyoTestA1',
      {
        date: '1818-01-05',
        childsName: 'Pehr',
        fathersName: 'Olofsson, Nils',
        mothersName: 'Andersdotter, Ingrid',
        parish: 'Bräcke',
      },
      'https://lbiiif.riksarkivet.se/arkis!C0073723/manifest',
    ),
  ]);
  const page = await search({
    source: 'se_births',
    first_name: 'Per',
    last_name: 'Nilsson',
    year_from: 1816,
    year_to: 1820,
    place: 'Bräcke, Jämtland, Sweden',
    offset: 0,
  });
  expect(requests).toEqual([
    {
      path: 'data.riksarkivet.se/api/records/birthrecords',
      filters: {
        first_name: 'per',
        fathers_name: 'nils*',
        place: 'Jämtlands län bräcke',
        year_min: '1816',
        year_max: '1820',
        limit: '10',
        offset: '0',
        sort: 'date',
      },
    },
  ]);
  expect(page).toEqual({
    source: 'se_births',
    total: 1,
    offset: 0,
    limit: 10,
    has_more: false,
    records: [
      {
        record_type: 'birth',
        persons: [
          { name: 'Pehr', role: 'child' },
          { name: 'Olofsson, Nils', role: 'father' },
          { name: 'Andersdotter, Ingrid', role: 'mother' },
        ],
        event_date: { raw: '1818-01-05', year: 1818, month: 1, day: 5 },
        event_place: 'Bräcke',
        details: {
          publisher: 'Swedish National Archives (Riksarkivet)',
          digitized_volume: 'https://sok.riksarkivet.se/bildvisning/C0073723',
        },
        url: 'https://data.riksarkivet.se/register/HcyoTestA1',
        record_id: 'riksarkivet:HcyoTestA1',
      },
    ],
    notices: [childNotice('fathers with a given name or surname that starts with Nils')],
  });
});

it.each([
  ['Nilson', 'nils*'],
  ['Nielsen', 'nils*'],
  ['Nielsson', 'nils*'],
  ['Nelson', 'nils*'],
  ['Nelsdotter', 'nils*'],
  ['NILSDOTTER', 'nils*'],
  ['Erickson', 'erik*'],
  ['Ericson', 'erik*'],
  ['Ericsson', 'erik*'],
  ['Carlsson', 'karl*'],
  ['Carlsdotter', 'karl*'],
  ['Christoffersson', 'kristoffer*'],
  ['Christopherson', 'kristoffer*'],
  ['Jacobsson', 'jakob*'],
  ['Hendriksson', 'henrik*'],
  ['Hendricksson', 'henrik*'],
  ['Henricksson', 'henrik*'],
  ['Fredricksson', 'fredrik*'],
  ['Svensson', 'sven*'],
  ['Johansson', 'johan*'],
  ['Olsson', 'olof*'],
  ['Pehrsson', 'per*'],
  // The index stores ö as oe, which a prefix has to spell out, and å as itself.
  ['Jönsson', 'joens*'],
  ['Åkesson', 'åke*'],
  ['Lindqvist', 'lindqvist'],
  ['Rosen', 'rosen'],
  ['Andersson Lindqvist', 'andersson lindqvist'],
])('reads the child’s surname %s as the father’s %s', async (last_name, fathers_name) => {
  const [request] = await (async () => {
    const requests = serve(() => []);
    await search({ source: 'se_births', last_name });
    return requests;
  })();
  expect(request?.filters.fathers_name).toBe(fathers_name);
});

it.each([
  ['father', 'fathers_name'],
  ['Mother', 'mothers_name'],
])('matches both names to one parent with relation_type=%s', async (relation_type, field) => {
  const requests = serve(() => []);
  const page = await search({
    source: 'se_births',
    first_name: 'Elna',
    last_name: 'Nilsdotter',
    relation_type,
  });
  expect(requests[0]?.filters).toEqual({
    [field]: 'elna nilsdotter',
    limit: '10',
    offset: '0',
    sort: 'date',
  });
  expect(page.notices?.join(' ')).not.toContain('without a surname');
});

it('rejects a role the birth register does not have', async () => {
  serve(() => []);
  expectInvalid(
    await runToolContract(searchRecordsTool, {
      source: 'se_births',
      last_name: 'Lindqvist',
      relation_type: 'Bruid',
    }),
    'child, father, mother',
    'unknown_reference_value',
  );
});

it('searches plain spellings in Swedish and says so', async () => {
  const requests = serve(() => []);
  const page = await search({
    source: 'se_births',
    first_name: 'Goran',
    last_name: 'Soderstrom',
    place: 'Malmo',
  });
  expect(requests[0]?.filters).toMatchObject({
    first_name: 'göran',
    fathers_name: 'söderström',
    place: 'malmö',
  });
  expect(page.notices).toContain(
    'The register keeps å, ä and ö, so the search read goran as göran, soderstrom as söderström, malmo as malmö.',
  );
});

it.each([
  ['Akerman', 'åkerman'],
  ['Astrom', 'åström'],
  ['Ostrom', 'öström'],
  ['Hakansson', 'håkan*'],
  ['Mansson', 'måns*'],
  ['Olofsson', 'olof*'],
  ['Jonsson', 'jon*'],
  ['Hansson', 'hans*'],
])('spells %s as %s', async (last_name, fathers_name) => {
  const requests = serve(() => []);
  await search({ source: 'se_births', last_name });
  expect(requests[0]?.filters.fathers_name).toBe(fathers_name);
});

it('preserves existing patronymic stems, diacritics, standalone names, and non-folding controls', () => {
  const patronymicCases: ReadonlyArray<readonly [string, string | undefined]> = [
    // Existing fullStems
    ['ersson', 'erik'],
    ['ersdotter', 'erik'],
    ['ohlsson', 'olof'],
    ['olson', 'olof'],
    ['olsen', 'olof'],
    ['olsdotter', 'olof'],
    ['pehrsson', 'per'],
    ['pehrsdotter', 'per'],
    // Existing namesInS (preserved verbatim when not in fullStems)
    ['andersson', 'anders'],
    ['larsson', 'lars'],
    ['claesson', 'claes'],
    ['claeson', 'claes'],
    ['claesdotter', 'claes'],
    ['classon', 'clas'],
    ['klasson', 'klas'],
    ['rasmusson', 'rasmus'],
    ['thomasson', 'thomas'],
    ['tobiasson', 'tobias'],
    ['trulsson', 'truls'],
    ['matsson', 'mats'],
    ['mattsson', 'matts'],
    ['hansson', 'hans'],
    ['månsson', 'måns'],
    ['jönsdotter', 'jöns'],
    ['nilsson', 'nils'],
    ['nilsdotter', 'nils'],
    // Non-folding controls and distinct names
    ['swensson', 'swen'],
    ['gustafsson', 'gustaf'],
    ['gustavsson', 'gustav'],
    ['jonsson', 'jon'],
    ['danielsson', 'daniel'],
    ['derrickson', 'derrick'],
    ['ulriksson', 'ulrik'],
    ['benson', 'ben'],
    ['pelson', 'pel'],
    // Non-patronymic or too-short words
    ['carl', undefined],
    ['erick', undefined],
    ['eric', undefined],
    ['niels', undefined],
    ['nels', undefined],
    ['jacob', undefined],
    ['christoffer', undefined],
    ['christopher', undefined],
    ['hendrik', undefined],
    ['fredrick', undefined],
    ['carlberg', undefined],
    ['jason', undefined],
    ['mason', undefined],
    ['rosen', undefined],
    ['son', undefined],
    ['sson', undefined],
    ['dotter', undefined],
  ];
  for (const [surname, expected] of patronymicCases) {
    expect(patronymStem(surname), surname).toBe(expected);
  }

  // Diacritics, NFD normalization, and prefixTerm ae/oe rules
  const termToPrefix: ReadonlyArray<readonly [string, string]> = [
    ['Akesson', 'åke*'],
    ['A\u030Akesson', 'åke*'],
    ['Jönsson', 'joens*'],
    ['Jo\u0308nsson', 'joens*'],
    ['Jonsdotter', 'joens*'],
    ['Borjesson', 'boerje*'],
    ['Börjesson', 'boerje*'],
    ['Goransson', 'goeran*'],
    ['Sorensson', 'soeren*'],
    ['Martensson', 'mårten*'],
    ['Palsson', 'pål*'],
    ['Mansdotter', 'måns*'],
    ['Håkansson', 'håkan*'],
  ];
  for (const [input, expected] of termToPrefix) {
    const [word] = terms(input).words;
    expect(word).toBeDefined();
    const stem = patronymStem(word ?? '');
    expect(stem ? prefixTerm(stem) : undefined, input).toBe(expected);
  }
});

it('keeps standalone given names and non-patronymic surnames unprefixed across birth and marriage searches', async () => {
  const requests = serve(() => []);
  const standaloneBirth = await search({
    source: 'se_births',
    first_name: 'Erick',
    last_name: 'Carl',
  });
  expect(requests[0]?.filters).toMatchObject({ first_name: 'erick', fathers_name: 'carl' });
  expect(standaloneBirth.notices).toContain(childNotice('the father’s name'));

  const compoundBirth = await search({
    source: 'se_births',
    first_name: 'Carl',
    last_name: 'Erickson Lind',
  });
  expect(requests[1]?.filters).toMatchObject({
    first_name: 'carl',
    fathers_name: 'erickson lind',
  });
  expect(compoundBirth.notices).toContain(childNotice('the father’s name'));

  const controlBirth = await search({
    source: 'se_births',
    last_name: 'Claesson',
  });
  expect(requests[2]?.filters.fathers_name).toBe('claes*');
  expect(controlBirth.notices).toContain(
    childNotice('fathers with a given name or surname that starts with Claes'),
  );

  const marriagePage = await search({
    source: 'se_marriages',
    first_name: 'Carl',
    last_name: 'Jacobsson',
  });
  expect(marriagePage.total).toBe(0);
  expect(requests[3]?.filters.grooms_name).toBe('carl jacobsson');
});

it('reports empty results and offset past end cleanly on se_births', async () => {
  serve(() => [item('HcyoOnly1', { date: '1855-03-10', childsName: 'Anna', parish: 'Ragunda' })]);
  const pastEnd = await search({ source: 'se_births', last_name: 'Nilsson', offset: 20 });
  expect(pastEnd).toMatchObject({ total: 1, records: [], has_more: false });
  expect(pastEnd.notices).toContain('Offset is past the last visible match. Restart at offset 0.');

  serve(() => []);
  const empty = await search({ source: 'se_births', last_name: 'Lindqvist' });
  expect(empty).toMatchObject({ total: 0, records: [], has_more: false });
  expect(empty.notices).toContain(
    'No matching entries in this index. Try a wider year range or fewer name or place filters.',
  );
});

it('normalizes variant patronymic stems after restoring namesInS across all endings', () => {
  const variantCases: ReadonlyArray<readonly [string, string]> = [
    // niels / nels: namesInS restores trailing s before fullStems maps to nils
    ['nielsen', 'nils'],
    ['nielsson', 'nils'],
    ['nielson', 'nils'],
    ['nielsdotter', 'nils'],
    ['nielsdatter', 'nils'],
    ['nelson', 'nils'],
    ['nelsson', 'nils'],
    ['nelsen', 'nils'],
    ['nelsdotter', 'nils'],
    ['nelsdatter', 'nils'],
    // erick / eric -> erik
    ['erickson', 'erik'],
    ['ericksson', 'erik'],
    ['ericksen', 'erik'],
    ['ericksdotter', 'erik'],
    ['ericksdatter', 'erik'],
    ['ericson', 'erik'],
    ['ericsson', 'erik'],
    ['ericsen', 'erik'],
    ['ericsdotter', 'erik'],
    ['eriksson', 'erik'],
    ['erikson', 'erik'],
    // carl -> karl
    ['carlsson', 'karl'],
    ['carlson', 'karl'],
    ['carlsen', 'karl'],
    ['carlsdotter', 'karl'],
    ['carlsdatter', 'karl'],
    // christoffer / christopher -> kristoffer
    ['christoffersson', 'kristoffer'],
    ['christofferson', 'kristoffer'],
    ['christoffersen', 'kristoffer'],
    ['christoffersdotter', 'kristoffer'],
    ['christopherson', 'kristoffer'],
    ['christophersson', 'kristoffer'],
    ['christophersen', 'kristoffer'],
    ['christophersdotter', 'kristoffer'],
    // jacob -> jakob
    ['jacobsson', 'jakob'],
    ['jacobson', 'jakob'],
    ['jacobsen', 'jakob'],
    ['jacobsdotter', 'jakob'],
    ['jacobsdatter', 'jakob'],
    // hendrik / hendrick / henrick -> henrik
    ['hendriksson', 'henrik'],
    ['hendrikson', 'henrik'],
    ['hendriksen', 'henrik'],
    ['hendriksdotter', 'henrik'],
    ['hendricksson', 'henrik'],
    ['hendrickson', 'henrik'],
    ['hendricksdotter', 'henrik'],
    ['henricksson', 'henrik'],
    ['henrickson', 'henrik'],
    ['henricksen', 'henrik'],
    ['henricksdotter', 'henrik'],
    // fredrick -> fredrik
    ['fredricksson', 'fredrik'],
    ['fredrickson', 'fredrik'],
    ['fredricksen', 'fredrik'],
    ['fredricksdotter', 'fredrik'],
  ];
  for (const [surname, expected] of variantCases) {
    expect(patronymStem(surname), surname).toBe(expected);
  }
  // Long non-matching s-runs stay linear and return undefined.
  expect(patronymStem(`${'s'.repeat(10_000)}x`)).toBeUndefined();
});

it('matches captured birth records for variant patronymics across both output surfaces', async () => {
  const erikHits = [
    item('HcyoChOvigzDZ4oD3Ot', {
      date: '1850-01-01',
      childsName: 'Anna Sophia',
      fathersName: 'Ersson, Salmon',
      mothersName: 'Ersdotter, Lisa Christina',
      parish: 'Ragunda',
    }),
    item('HcyoChOvigzCJ0pE3GnE0', {
      date: '1850-02-01',
      childsName: 'Anna',
      fathersName: 'Ericsson, Lars',
      mothersName: 'Hansdotter, Marna',
      parish: 'Västra Kärrstorp',
    }),
  ];
  const nilsHits = [
    item('HcyoChOvigzCJCsDJav', {
      date: '1850-01-02',
      childsName: 'Anna Stina',
      fathersName: 'Nilsson, Nils',
      mothersName: 'Näslund, Stina',
      parish: 'Vibyggerå',
    }),
  ];
  // Sparse record from all_karl_star.json with mothersName omitted upstream.
  const karlHits = [
    item('HcyoChOvigzCJGqD38qD1', {
      date: '1648-04-09',
      childsName: 'Pernille',
      fathersName: 'Carl',
      parish: 'Osby',
    }),
  ];

  const requests = serve((filters) => {
    if (filters.fathers_name === 'erik*') return erikHits;
    if (filters.fathers_name === 'nils*') return nilsHits;
    if (filters.fathers_name === 'karl*') return karlHits;
    return [];
  });

  const erickson = await search({
    source: 'se_births',
    first_name: 'Anna',
    last_name: '  ERICKSON  ',
    year_from: 1850,
    year_to: 1870,
  });
  expect(erickson.total).toBe(2);
  expect(erickson.records.map((r) => r.record_id)).toEqual([
    'riksarkivet:HcyoChOvigzDZ4oD3Ot',
    'riksarkivet:HcyoChOvigzCJ0pE3GnE0',
  ]);
  expect(erickson.notices).toEqual([
    childNotice('fathers with a given name or surname that starts with Erik'),
  ]);

  const nelsdotter = await search({
    source: 'se_births',
    first_name: 'Anna',
    last_name: '  NELSDOTTER  ',
    year_from: 1850,
    year_to: 1870,
  });
  expect(nelsdotter.total).toBe(1);
  expect(nelsdotter.records[0]?.persons).toEqual([
    { name: 'Anna Stina', role: 'child' },
    { name: 'Nilsson, Nils', role: 'father' },
    { name: 'Näslund, Stina', role: 'mother' },
  ]);
  expect(nelsdotter.notices).toEqual([
    childNotice('fathers with a given name or surname that starts with Nils'),
  ]);

  const carlsson = await search({
    source: 'se_births',
    last_name: 'Carlsson',
  });
  expect(carlsson.total).toBe(1);
  expect(carlsson.records[0]?.persons).toEqual([
    { name: 'Pernille', role: 'child' },
    { name: 'Carl', role: 'father' },
  ]);
  expect(carlsson.notices).toEqual([
    childNotice('fathers with a given name or surname that starts with Karl'),
  ]);

  expect(requests).toHaveLength(3);
  expect(requests.map((r) => r.filters.fathers_name)).toEqual(['erik*', 'nils*', 'karl*']);
});

it('sends operators and wildcards as plain words', async () => {
  const requests = serve(() => []);
  await search({ source: 'se_births', last_name: '"Berg*" OR (Lund?)', relation_type: 'father' });
  expect(requests[0]?.filters.fathers_name).toBe('berg or lund');
  expectInvalid(
    await runToolContract(searchRecordsTool, { source: 'se_births', last_name: '***' }),
    'at least one letter or digit',
    'empty_term',
  );
  expect(requests).toHaveLength(1);
});

it('keeps only the date parts the register states', async () => {
  const dates = [
    '1832-??-??',
    '1643-11-00',
    '1847-07',
    '1782-02-??',
    '1728',
    '187501-02',
    '171?-02-04',
  ];
  serve(() =>
    dates.map((date, n) => item(`Hcyo${n}`, { date, childsName: 'Greta', parish: 'Nora' })),
  );
  const page = await search({ source: 'se_births', first_name: 'Greta' });
  expect(page.records.map((record) => record.event_date)).toEqual([
    { raw: '1832-??-??', year: 1832 },
    { raw: '1643-11-00', year: 1643, month: 11 },
    { raw: '1847-07', year: 1847, month: 7 },
    { raw: '1782-02-??', year: 1782, month: 2 },
    { raw: '1728', year: 1728 },
    { raw: '187501-02' },
    { raw: '171?-02-04' },
  ]);
});

const couple = (id: string, groomsName: string, bridesName: string) =>
  item(id, { groomsName, bridesName, parish: 'Vänge', date: '1841-07-04' });
const asGroom = [
  couple('G1', 'Nilsson, Per', 'Olsdotter, Anna'),
  couple('GB', 'Nilsson, Jöns', 'Nilsson, Elna'),
  couple('G2', 'Nilsson, Ola', 'Persdotter, Karna'),
];
const asBride = [
  couple('B1', 'Lind, Carl', 'Nilsson, Maria'),
  couple('GB', 'Nilsson, Jöns', 'Nilsson, Elna'),
  couple('B2', 'Berg, Johan', 'Nilsson, Hanna'),
];
const marriages = ({ grooms_name: groom, brides_name: bride }: Metadata) =>
  groom && bride ? asGroom.slice(1, 2) : groom ? asGroom : asBride;

it('lists grooms, then brides, and counts a couple sharing the surname once', async () => {
  const requests = serve(marriages);
  const seen: (string | undefined)[] = [];
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    const page = await search({ source: 'se_marriages', last_name: 'Nilsson', limit: 2, offset });
    expect(page.total).toBe(5);
    expect(page.has_more).toBe(page.next_offset !== undefined);
    seen.push(...page.records.map((record) => record.record_id));
    offset = page.next_offset;
  }
  expect(seen).toEqual(['G1', 'GB', 'G2', 'B1', 'B2'].map((id) => `riksarkivet:${id}`));
  // The first page holds only grooms, so it counts the shared couples without reading them.
  expect(requests.slice(0, 3).map(({ filters }) => filters.limit)).toEqual(['2', '0', '0']);
});

it('says when a marriage offset is past the last match', async () => {
  serve(marriages);
  const page = await search({ source: 'se_marriages', last_name: 'Nilsson', offset: 40 });
  expect(page).toMatchObject({ total: 5, records: [], has_more: false });
  expect(page.notices).toContain('Offset is past the last visible match. Restart at offset 0.');
});

it.each([
  ['Vänge, Gotland', { parish: 'vänge', county: 'Gotlands län' }],
  ['Skåne län', { county: 'Skåne län' }],
  ['Jamtland County, Sweden', { county: 'Jämtlands län' }],
  ['Kristianstad Stad', { parish: 'kristianstad stad' }],
])('reads the marriage place %s', async (place, expected) => {
  const requests = serve(() => []);
  await search({ source: 'se_marriages', first_name: 'Anna', last_name: 'Nilsdotter', place });
  const { parish, county } = requests[0]?.filters ?? {};
  expect({ ...(parish && { parish }), ...(county && { county }) }).toEqual(expected);
  expect(requests[0]?.filters.grooms_name).toBe('anna nilsdotter');
});

it.each([
  ['se_births', undefined, cutoff],
  ['se_births', 1950, cutoff],
  ['se_marriages', undefined, marriageCutoff],
  ['se_marriages', 1950, marriageCutoff],
])('withholds recent %s on a protected server', async (source, year_to, expectedCutoff) => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  const requests = serve(() => []);
  const page = await search({ source, last_name: 'Lindqvist', year_to });
  expect(requests.every(({ filters }) => filters.year_max === String(expectedCutoff))).toBe(true);
  expect(page.notices).toContain(
    `Historical privacy filtering includes known event years through ${expectedCutoff}.`,
  );
});

const birthEntry = {
  date: '1790-08-20',
  dateRefersTo: 'födelse',
  parish: 'Näsum',
  caption: 'Bengta',
  childsName: 'Bengta',
  gender: 'Kvinna',
  legitimacy: 'utom äktenskapet',
  stillborn: 'Ja',
  mothersName: 'Månsdotter, Gunnel',
  mothersOccupation: 'piga',
  mothersPlaceOfResidence: 'Wästanå',
  mothersBirthdayAge: '30',
  witnessOfBaptism: 'Faddrar Sven Andersson och hustru Elna',
  note: 'Barnet dog 22 augusti 1790.',
  volume: 'C I:1 s. 241',
  image: 'https://lbiiif.riksarkivet.se/arkis!00150390/manifest',
  archive: 'Näsums kyrkoarkiv (SE/LLA/13290)',
  register: 'Födelseregister - Skåne, Blekinge och Hallands län',
  createdBy: 'Riksarkivet i Lund',
  type: 'BirthRecord',
  fieldAddedLater: 'kept',
};

it.each(['riksarkivet:HcyoTestA1', 'https://data.riksarkivet.se/register/HcyoTestA1'])(
  'reads the full birth entry %s',
  async (id) => {
    const fetch = mockFetch(() => birthEntry);
    expect(await readRecord(id)).toEqual({
      source: 'riksarkivet',
      record_id: 'riksarkivet:HcyoTestA1',
      found: true,
      persons_total: 3,
      links_total: 0,
      citation: {
        institution: 'Riksarkivet',
        archive: 'Näsums kyrkoarkiv (SE/LLA/13290)',
        volume: 'C I:1 s. 241',
        register: 'Födelseregister - Skåne, Blekinge och Hallands län',
        indexed_by: 'Riksarkivet i Lund',
        scan_url: 'https://sok.riksarkivet.se/bildvisning/00150390',
        iiif_manifest: 'https://lbiiif.riksarkivet.se/arkis!00150390/manifest',
      },
      event: {
        type: { value: 'BirthRecord', label_en: 'birth or baptism' },
        date: { raw: '1790-08-20', year: 1790, month: 8, day: 20 },
        date_refers_to: { value: 'födelse', label_en: 'birth' },
        place: 'Näsum',
        remarks: 'Barnet dog 22 augusti 1790.',
        attributes: {
          legitimacy: { value: 'utom äktenskapet', label_en: 'born out of wedlock' },
          stillborn: { value: 'Ja', label_en: 'yes' },
          fieldAddedLater: { value: 'kept' },
        },
      },
      persons: [
        {
          name: 'Bengta',
          roles: [{ value: 'child' }],
          gender: { value: 'Kvinna', label_en: 'female' },
        },
        {
          name: 'Månsdotter, Gunnel',
          roles: [{ value: 'mother' }],
          occupation: 'piga',
          residence: 'Wästanå',
          birth_date_or_age: '30',
        },
        {
          name: 'Faddrar Sven Andersson och hustru Elna',
          roles: [{ value: 'baptism witnesses' }],
        },
      ],
      url: 'https://data.riksarkivet.se/register/HcyoTestA1',
    });
    expect(fetch.mock.calls.map(([url]) => url.href)).toEqual([
      'https://data.riksarkivet.se/register/HcyoTestA1',
    ]);
  },
);

it('continues a register entry with more people than links', async () => {
  mockFetch(() => birthEntry);
  const result = await runToolContract(getRecordTool, {
    record_id: 'riksarkivet:HcyoTestA1',
    limit: 1,
    offset: 1,
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    persons: [{ name: 'Månsdotter, Gunnel' }],
    persons_total: 3,
    links_total: 0,
    next_offset: 2,
  });
});

it('reads both spouses of a marriage entry', async () => {
  mockFetch(() => ({
    caption: 'Ahlberg, Per - Cronqvist, Carolina',
    groomsName: 'Ahlberg, Per',
    groomsOccupation: 'smedmästare',
    groomsHomePlace: 'N-o 162',
    groomsMaritalStatus: 'änkling',
    groomsBirthDateAge: '1836',
    pageInHouseHoldExaminationRollsForGroom: '918',
    bridesName: 'Cronqvist, Carolina',
    bridesMaritalStatus: 'ogift',
    date: '1874-12-26',
    dateRefersTo: 'Vigsel',
    parish: 'Kristianstad Stad',
    type: 'MarriageRecord',
  }));
  const record = await readRecord('riksarkivet:LcbdTest');
  expect(record.persons).toEqual([
    {
      name: 'Ahlberg, Per',
      roles: [{ value: 'groom' }],
      occupation: 'smedmästare',
      residence: 'N-o 162',
      marital_status: { value: 'änkling', label_en: 'widower' },
      birth_date_or_age: '1836',
      household_examination_page: '918',
    },
    {
      name: 'Cronqvist, Carolina',
      roles: [{ value: 'bride' }],
      marital_status: { value: 'ogift', label_en: 'unmarried' },
    },
  ]);
  expect(record.event).toMatchObject({
    type: { label_en: 'marriage or banns' },
    date_refers_to: { value: 'Vigsel', label_en: 'wedding' },
  });
});

it.each([
  ['a recent entry', `${cutoff + 1}-05-01`],
  ['an entry with no readable year', '19??-05-01'],
])('withholds %s on a protected server', async (_what, date) => {
  mockFetch(() => ({ ...birthEntry, date }));
  expect(await readRecord('riksarkivet:HcyoTestA1')).toMatchObject({ found: true });
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  expect(await readRecord('riksarkivet:HcyoTestA1')).toEqual({
    source: 'riksarkivet',
    record_id: 'riksarkivet:HcyoTestA1',
    found: false,
    guidance: `Historical privacy filtering withholds this record. It shows known event years through ${cutoff}.`,
  });
});

it('reports an unknown entry as not found and a malformed ID as invalid', async () => {
  const fetch = mockFetch(() =>
    Response.json({ ErrorMessage: 'Resource not found' }, { status: 404 }),
  );
  expect(await readRecord('riksarkivet:zzzz')).toMatchObject({
    found: false,
    guidance: expect.stringContaining('se_births'),
  });
  for (const record_id of ['riksarkivet:', 'riksarkivet:a/b', 'https://data.riksarkivet.se/x/y'])
    expectInvalid(
      await runToolContract(getRecordTool, { record_id }),
      'riksarkivet:ID',
      'invalid_identifier',
    );
  expect(fetch).toHaveBeenCalledTimes(1);
});
