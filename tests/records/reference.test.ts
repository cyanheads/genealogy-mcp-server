/** @fileoverview Reference responses, filters, page limits and last-good cache behavior through MCP. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { searchTranscriptionsTool } from '../../src/mcp-server/tools/definitions/search-transcriptions.tool.js';
import { recordGroups } from '../../src/services/genealogy/records.js';
import {
  profileSource,
  recordLimit,
  recordSource,
  recordSources,
} from '../../src/services/genealogy/search-records.js';
import { expectInvalid, expectParity, mockFetch, resultText } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const liveCaps = {
  act_marriages: 2000,
  ns_acadian_parish: 1200,
  vic_criminal_trials: 2000,
  fr_insee_deaths: 1000,
  openarchieven: 100,
  va_gravesites: 1200,
  ny_deaths: 1500,
  nyc_deaths: 1500,
  ct_deaths: 2000,
  ct_marriages: 1700,
  nyc_births: 1600,
  nyc_marriages: 1600,
  ct_divorces: 1500,
  ct_library_index: 1100,
  santa_clara_inquests: 1400,
  santa_clara_naturalizations: 1500,
  santa_clara_probate: 1000,
  santa_clara_wills: 1900,
  macoupin_births: 1800,
  macoupin_marriages: 1700,
  macoupin_deaths: 1900,
  ns_births: 1400,
  ns_marriages: 1100,
  ns_deaths: 900,
  calgary_burials: 1400,
  winnipeg_burials: 1400,
  canberra_burials: 1400,
  act_deaths: 1600,
  es_catalonia_trials: 700,
  se_births: 1000,
  se_marriages: 1000,
  vic_probate: 1000,
  vic_inquests: 1000,
  vic_arrivals: 1100,
  vic_assisted_immigrants: 1300,
  vic_departures: 1200,
  vic_prisoners: 1200,
  vic_wards: 1100,
  vic_teachers: 1400,
  qld_immigration: 1300,
  qld_deaths: 1300,
  qld_wills: 1500,
  qld_inquests: 1600,
  qld_naturalizations: 1400,
  qld_convicts: 1100,
  qld_prisoners: 1200,
  qld_orphanages: 1100,
  qld_hospitals_relief: 1200,
  qld_south_sea_islanders: 1100,
  qld_seamen: 1300,
  qld_teachers: 1200,
  qld_land: 1100,
  qld_boer_war: 1200,
  be_seneffe_births: 1900,
  be_seneffe_deaths: 1900,
  be_seneffe_marriages: 1600,
  be_namur_burials: 1300,
};

it('distinguishes the court language from the spelling of Catalan defendants’ given names', async () => {
  mockFetch(() => new Response(null, { status: 404 }));
  const result = await runToolContract(listReferenceTool, {
    topic: 'sources',
    filter: 'es_catalonia_trials',
  });
  expectParity(result);
  expect(resultText(result)).toContain('José');
  expect(resultText(result)).toContain('Josep');
});
const mirrorCaps = {
  va_birls: 1000,
  ny_deaths_pre1957: 1300,
  nj_deaths: 1300,
  mn_deaths: 600,
  hi_deaths: 1500,
  ne_deaths: 1500,
  vt_deaths: 1400,
  oh_births: 1300,
  mo_births: 2000,
  sd_births: 1100,
  hi_marriages: 1600,
  mo_deaths: 2000,
  se_deaths: 800,
  se_seafarers: 700,
  se_soldiers: 800,
  african_names: 1200,
  nsw_estates: 1100,
  nsw_convicts: 1100,
  de_ww1_casualties: 800,
  us_german_arrivals: 800,
  us_italian_arrivals: 800,
  us_russian_arrivals: 800,
  us_irish_famine_arrivals: 700,
  us_army_enlistments: 700,
  es_basque_civil_war: 600,
  se_medelstad_court: 700,
  se_vastra_harad_court: 900,
  se_ostersund_prison: 1200,
  se_ostersund_hospital: 800,
  ro_war_dead: 800,
  za_cape_opgaaf: 800,
  za_cape_almanacs: 900,
  za_cape_emancipation: 700,
  za_cape_voortrekkers: 700,
  za_cape_voortrekker_marriages: 700,
  za_cape_runaways: 500,
  za_cape_petition_1779: 1100,
  enslaved_org: 500,
  us_ssdi: 1200,
  ny_deaths_post1972: 1200,
  us_ww2_pows: 1100,
  us_wra_internees: 1000,
  fi_ww2_casualties: 800,
  fi_ww2_pows: 600,
  fi_war_victims_1914_1922: 900,
  uk_transportation_registers: 1100,
  uk_habitual_criminals: 1000,
  uk_middlesex_prisoners: 900,
  uk_middlesex_criminal_registers: 1100,
  uk_old_bailey_judges_reports: 1000,
  fr_leonore: 900,
  wa_biographical_index: 1100,
  ie_galway_burials: 1000,
  se_sbl: 100,
  us_census_1940: 600,
};

async function limitRows() {
  const result = await runToolContract(listReferenceTool, { topic: 'limits' });
  expectParity(result);
  return listReferenceTool.output.parse(result.structuredContent).data;
}

const archiveRows = [
  {
    archive_code: 'ade',
    name: 'Archief Delft',
    isilcode: 'NL-DtAD',
    homepage: 'https://erfgoeddelft.nl/',
  },
  {
    archive_code: 'abh',
    name: 'Rijksarchief België (Hasselt)',
    isilcode: null,
    homepage: 'https://www.arch.be/',
  },
  {
    archive_code: 'sbb',
    name: 'Staatsbibliothek zu Berlin - Preußischer Kulturbesitz',
    isilcode: 'DE-1a',
    homepage: 'https://staatsbibliothek-berlin.de/',
  },
  {
    archive_code: 'ins',
    name: "L'Institut national de la statistique et des études économiques (INSEE)",
    homepage: 'https://www.insee.fr/',
  },
];
const sourceTypeRows = [
  { sourcetype: 'BS Overlijden', sourcetypeenglish: 'Civil registration deaths', count: 88577942 },
  { sourcetype: 'Memories van Successie', sourcetypeenglish: 'Death duties files', count: 1351881 },
  { sourcetype: 'Overlijdensberichten', sourcetypeenglish: 'Obituaries', count: 297846 },
  {
    sourcetype: 'Overledenen Gast-, Pest-, Werk- en Spinhuis',
    sourcetypeenglish: null,
    count: 40109,
  },
  { sourcetype: 'Notariële archieven', sourcetypeenglish: 'Notarial records', count: 5 },
  { sourcetype: 'Verkaufsbücher', sourcetypeenglish: 'Verkaufsbücher', count: 3 },
];
const outageNotice = 'Using the last successful response while Open Archives is unavailable.';
let upstreamAvailable = true;

/** A fresh module graph, so each case starts with an empty reference cache. */
async function isolatedReference() {
  upstreamAvailable = true;
  vi.resetModules();
  const fetch = mockFetch((url) => {
    if (!upstreamAvailable) return { error_code: 52, error_description: 'Untrusted provider text' };
    if (url.pathname === '/1.1/stats/archives.json') return archiveRows;
    if (url.pathname === '/1.1/stats/sources.json') return sourceTypeRows;
    return new Response(null, { status: 404 });
  });
  const { listReferenceTool: tool } = await import(
    '../../src/mcp-server/tools/definitions/list-reference.tool.js'
  );
  return { tool, fetch };
}
const entryKey = (entry: Record<string, unknown>) => entry.code ?? entry.value;

it('lists compact source summaries without metadata requests and exposes detailed fields only with a filter', async () => {
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'false');
  const fetch = mockFetch(() => new Response(null, { status: 404 }));
  const result = await runToolContract(listReferenceTool, { topic: 'sources', filter: '  ' });
  expectParity(result);
  const { data, notices } = listReferenceTool.output.parse(result.structuredContent);
  expect(data).toHaveLength(recordSources.length + 1);
  expect(data.find((row) => row.id === 'openarchieven')).toEqual({
    id: 'openarchieven',
    kind: 'archival records',
    group: 'other',
    country: ['NL', 'BE', 'FR', 'SR'],
    publisher: 'Open Archives and holding archives',
    access: 'live',
  });
  expect(data.find((row) => row.id === 'oh_births')).toMatchObject({
    access: 'mirror',
    ready: false,
  });
  for (const row of data)
    for (const key of [
      'description',
      'filters',
      'loaded_rows',
      'as_of',
      'place_filter',
      'privacy_year_to',
    ])
      expect(row).not.toHaveProperty(key);
  expect(notices).toContainEqual(expect.stringContaining('filter'));
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

it('fills missing source translations and honors a nonempty catalog translation', async () => {
  vi.resetModules();
  mockFetch(() => [
    { sourcetype: 'Gevangenisregister', sourcetypeenglish: '', count: 18 },
    { sourcetype: 'Dossier', sourcetypeenglish: 'Publisher label', count: 1 },
  ]);
  const { listReferenceTool: tool } = await import(
    '../../src/mcp-server/tools/definitions/list-reference.tool.js'
  );
  const { detailSourceLabel } = await import('../../src/services/open-archives/reference.js');
  expect(detailSourceLabel('other:Gevangenisregister')).toBe('Prison register');
  const result = await runToolContract(tool, { topic: 'source_types', filter: 'prison' });
  expectParity(result);
  expect(tool.output.parse(result.structuredContent).data).toEqual([
    { value: 'Gevangenisregister', label_en: 'Prison register', count: 18 },
  ]);
  expect(detailSourceLabel('Gevangenisregister')).toBe('Prison register');
  expect(detailSourceLabel('Dossier')).toBe('Publisher label');
});

it('describes what the VA, Connecticut and Open Archives place filters match', async () => {
  mockFetch(() => new Response(null, { status: 404 }));
  const data: Record<string, unknown>[] = [];
  for (const filter of ['US', 'NL']) {
    const result = await runToolContract(listReferenceTool, { topic: 'sources', filter });
    expectParity(result);
    data.push(...listReferenceTool.output.parse(result.structuredContent).data);
  }
  expect({ data }).toMatchObject({
    data: expect.arrayContaining([
      expect.objectContaining({
        id: 'va_gravesites',
        place_filter: 'cemetery city, state/district/territory (name or USPS code), or city, state',
      }),
      expect.objectContaining({
        id: 'ct_deaths',
        place_filter: 'event town (optional trailing CT or Connecticut)',
      }),
      expect.objectContaining({
        id: 'ct_marriages',
        place_filter: 'event town (optional trailing CT or Connecticut)',
      }),
      expect.objectContaining({
        id: 'ct_divorces',
        place_filter: 'event town (optional trailing CT or Connecticut)',
      }),
      expect.objectContaining({ id: 'openarchieven', place_filter: 'event place' }),
    ]),
  });
});

it('explains the Socrata rule for leading given names and full surnames', async () => {
  const result = await runToolContract(listReferenceTool, { topic: 'search_syntax' });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    data: expect.arrayContaining([
      {
        source: 'socrata',
        names: expect.stringContaining(
          'Surnames ignore accents, apostrophes, hyphens, periods, commas, spaces, and trailing suffixes',
        ),
      },
    ]),
  });
});

it('retains last-good reference entries during an outage after cache expiry', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const retrievedAt = new Date();
  let available = true;
  const fetch = mockFetch((url) => {
    expect(url.href).toBe('https://api.openarchieven.nl/1.1/stats/archives.json');
    return available
      ? [
          {
            archive_code: 'abc',
            name: 'Fixture Archive',
            isilcode: null,
            homepage: 'https://example.org/',
          },
        ]
      : { error_code: 52, error_description: 'Untrusted provider text' };
  });
  const first = await runToolContract(listReferenceTool, { topic: 'archives' });
  available = false;
  expectParity(first);
  expect(first.structuredContent).toMatchObject({
    as_of: retrievedAt.toISOString(),
    data: [{ code: 'abc', name: 'Fixture Archive', homepage: 'https://example.org/' }],
    notices: [],
  });
  const fresh = await runToolContract(listReferenceTool, { topic: 'archives' });
  expectParity(fresh);
  expect(fresh.structuredContent).toEqual(first.structuredContent);
  expect(fetch).toHaveBeenCalledTimes(1);
  vi.setSystemTime(retrievedAt.getTime() + 86_401_000);
  const stale = await runToolContract(listReferenceTool, { topic: 'archives' });
  expectParity(stale);
  const { data, as_of } = listReferenceTool.output.parse(first.structuredContent);
  expect(stale.structuredContent).toMatchObject({ as_of, data });
  expect(resultText(stale)).toContain('last successful response');
  expect(resultText(stale)).not.toContain('Untrusted provider text');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('keeps the live record caps and the limits of the other tools', async () => {
  expect(await limitRows()).toEqual(
    expect.arrayContaining([
      { tool: 'genealogy_search_profiles', default: 10, maximum: 100 },
      { tool: 'genealogy_get_profiles', batch: 100, categories: 10, photos: 10 },
      { tool: 'genealogy_get_record', applies_to: 'persons and citation links', default: 100 },
      {
        tool: 'genealogy_get_relatives',
        default: 25,
        maximum: 1000,
        ancestor_generations: 25,
        descendant_generations: 10,
        family_generations: 1,
      },
      { tool: 'genealogy_search_transcriptions', maximum: 100, result_window: 10000 },
      ...Object.entries(liveCaps).map(([source, maximum]) => ({
        tool: 'genealogy_search_records',
        source,
        maximum,
        ...(source === 'fr_insee_deaths' && { result_window: 10000 }),
      })),
    ]),
  );
});

it('lists one explicit page cap for every record source and the discovery and comparison limits', async () => {
  const rows = await limitRows();
  const recordRows = rows.filter((row) => row.tool === 'genealogy_search_records');
  expect(recordRows).toHaveLength(recordSources.length);
  expect(Object.fromEntries(recordRows.map((row) => [row.source, row.maximum]))).toEqual({
    ...liveCaps,
    ...mirrorCaps,
  });
  expect(recordSources.filter((source) => source.access === 'mirror').map(({ id }) => id)).toEqual(
    Object.keys(mirrorCaps),
  );
  expect(rows).toEqual(
    expect.arrayContaining([
      {
        tool: 'genealogy_find_person',
        applies_to: 'each source',
        default: 5,
        maximum: 10,
        filtered_maximum: 100,
        note: expect.stringMatching(/kinds or sources.*100/u),
      },
      {
        tool: 'genealogy_find_common_ancestors',
        applies_to: 'common',
        default: 25,
        maximum: 2000,
      },
      {
        tool: 'genealogy_match_records',
        applies_to: 'matches',
        default: 25,
        maximum: 100,
        max_surnames: 3,
        max_detail_reads: 10,
        max_birth_year_reads: 20,
      },
      {
        tool: 'genealogy_match_profiles',
        applies_to: 'candidates per person',
        default: 5,
        maximum: 10,
        max_persons: 12,
      },
    ]),
  );
  expect(rows).not.toContainEqual(expect.objectContaining({ per_source: expect.anything() }));
});

it('keeps find_person kinds and search_records descriptions aligned with current sources', () => {
  const kindsDesc = findPersonTool.input.shape.kinds.description ?? '';
  expect(kindsDesc).toContain('census (');
  expect(kindsDesc).toContain('other (');
  expect(kindsDesc).not.toContain('plus se_seafarers, african_names, vic_wards, vic_teachers)');
  expect(kindsDesc).toMatch(/hospital|orphanage|tax|emancipation|slavery/iu);

  expect(searchRecordsTool.description).toContain('se_medelstad_court');
  expect(searchRecordsTool.description).toContain('se_vastra_harad_court');
});

it('refuses a record source without an explicit page cap', () => {
  expect(() => recordLimit({ ...profileSource, id: 'uncapped_index' })).toThrow('uncapped_index');
});

it('states the default and where the caps are listed on the shared limit field', () => {
  for (const definition of [searchRecordsTool, searchTranscriptionsTool]) {
    const field = definition.input.shape.limit;
    expect(field.description).toContain('10 by default');
    expect(field.description).toContain('topic=limits');
    expect(field.parse(undefined)).toBe(10);
    expect(field.safeParse(0).success).toBe(false);
    expect(field.parse(1_000_000)).toBe(1_000_000);
  }
});

it('returns every archive and source type with its fields when no filter is given', async () => {
  const { tool } = await isolatedReference();
  const archives = await runToolContract(tool, { topic: 'archives' });
  expectParity(archives);
  expect(archives.structuredContent).toEqual({
    source: 'openarchieven',
    topic: 'archives',
    data: [
      {
        code: 'ade',
        name: 'Archief Delft',
        isil: 'NL-DtAD',
        homepage: 'https://erfgoeddelft.nl/',
      },
      { code: 'abh', name: 'Rijksarchief België (Hasselt)', homepage: 'https://www.arch.be/' },
      {
        code: 'sbb',
        name: 'Staatsbibliothek zu Berlin - Preußischer Kulturbesitz',
        isil: 'DE-1a',
        homepage: 'https://staatsbibliothek-berlin.de/',
      },
      {
        code: 'ins',
        name: "L'Institut national de la statistique et des études économiques (INSEE)",
        homepage: 'https://www.insee.fr/',
      },
    ],
    as_of: expect.any(String),
    notices: [],
  });
  const types = await runToolContract(tool, { topic: 'source_types' });
  expectParity(types);
  expect(types.structuredContent).toEqual({
    source: 'openarchieven',
    topic: 'source_types',
    data: sourceTypeRows.map(({ sourcetype, sourcetypeenglish, count }) => ({
      value: sourcetype,
      label_en:
        sourcetypeenglish ?? 'Deaths in hospitals, plague houses, workhouses and spinning houses',
      count,
    })),
    as_of: expect.any(String),
    notices: [],
  });
});

it.each([
  ['archives', 'delft', ['ade']],
  ['archives', 'ADE', ['ade']],
  ['archives', '  Delft ', ['ade']],
  ['archives', 'belgie', ['abh']],
  ['archives', 'BELGIË', ['abh']],
  ['archives', 'preussischer', ['sbb']],
  ['archives', 'Études', ['ins']],
  [
    'source_types',
    'DEATH',
    ['BS Overlijden', 'Memories van Successie', 'Overledenen Gast-, Pest-, Werk- en Spinhuis'],
  ],
  ['source_types', 'overlijden', ['BS Overlijden', 'Overlijdensberichten']],
  ['source_types', 'spinhuis', ['Overledenen Gast-, Pest-, Werk- en Spinhuis']],
  ['source_types', 'notariele', ['Notariële archieven']],
  ['source_types', 'verkaufsbucher', ['Verkaufsbücher']],
] as const)('filters %s by %j ignoring case and accents', async (topic, filter, keys) => {
  const { tool, fetch } = await isolatedReference();
  const all = tool.output.parse((await runToolContract(tool, { topic })).structuredContent).data;
  const result = await runToolContract(tool, { topic, filter });
  expectParity(result);
  const { data, notices } = tool.output.parse(result.structuredContent);
  expect(data.map(entryKey)).toEqual(keys);
  expect(data).toEqual(
    all.filter((entry) => (keys as readonly unknown[]).includes(entryKey(entry))),
  );
  expect(notices).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('returns empty data with a notice when nothing matches, beside the outage notice', async () => {
  const systemNow = Date.now;
  let clockOffsetMs = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => systemNow() + clockOffsetMs);
  const { tool } = await isolatedReference();
  const archiveMiss =
    'No archive code or name contains the filter text. Omit filter to list all 4 archives.';
  const none = await runToolContract(tool, { topic: 'archives', filter: 'zzz' });
  expectParity(none);
  expect(none.structuredContent).toMatchObject({ data: [], notices: [archiveMiss] });
  expect(resultText(none)).toContain(archiveMiss);
  const noType = await runToolContract(tool, { topic: 'source_types', filter: 'zzz' });
  expectParity(noType);
  expect(noType.structuredContent).toMatchObject({
    data: [],
    notices: [
      'No source type value or English label contains the filter text. Omit filter to list all 6 source types.',
    ],
  });
  upstreamAvailable = false;
  clockOffsetMs = 86_401_000;
  const staleMiss = await runToolContract(tool, { topic: 'archives', filter: 'zzz' });
  expectParity(staleMiss);
  expect(staleMiss.structuredContent).toMatchObject({
    data: [],
    notices: [outageNotice, archiveMiss],
  });
  const staleMatch = await runToolContract(tool, { topic: 'archives', filter: 'delft' });
  expectParity(staleMatch);
  expect(staleMatch.structuredContent).toMatchObject({
    data: [{ code: 'ade' }],
    notices: [outageNotice],
  });
});

it.each(['', '   '])('treats the blank filter %j as no filter', async (filter) => {
  const { tool } = await isolatedReference();
  const all = await runToolContract(tool, { topic: 'archives' });
  const blank = await runToolContract(tool, { topic: 'archives', filter });
  expectParity(blank);
  expect(blank.structuredContent).toEqual(all.structuredContent);
  const limits = await runToolContract(tool, { topic: 'limits', filter });
  expectParity(limits);
});

it.each([
  'limits',
  'relation_types',
  'identifiers',
  'dates',
  'privacy_levels',
  'search_syntax',
] as const)('rejects a filter with topic=%s before any request', async (topic) => {
  const { tool, fetch } = await isolatedReference();
  const result = await runToolContract(tool, { topic, filter: 'delft' });
  expectInvalid(result, 'sources', 'unsupported_filter');
  expect(result.structuredContent).toMatchObject({
    error: {
      message: expect.stringContaining(`topic=${topic}`),
      data: {
        recovery: {
          hint: expect.stringMatching(/topic=sources.*topic=archives.*topic=source_types/u),
        },
      },
    },
  });
  expect(resultText(result)).toContain(
    'Recovery: Use filter only with topic=sources, topic=archives, or topic=source_types',
  );
  expect(fetch).not.toHaveBeenCalled();
});

it('filters topic=sources across ID, kind, whole-code country, publisher, and description and fetches only matched Socrata metadata', async () => {
  vi.resetModules();
  const fetch = mockFetch((url) => {
    if (url.pathname === '/api/views/797j-9xvg.json')
      return { rowsUpdatedAt: Date.UTC(2026, 11, 22) / 1000 };
    return new Response(null, { status: 404 });
  });
  const { listReferenceTool: tool } = await import(
    '../../src/mcp-server/tools/definitions/list-reference.tool.js'
  );
  // Single Socrata source match fetches only that dataset's metadata URL.
  const nyc = await runToolContract(tool, { topic: 'sources', filter: 'nyc_deaths' });
  expectParity(nyc);
  expect(nyc.structuredContent).toMatchObject({
    data: [{ id: 'nyc_deaths', as_of: '2026-12-22' }],
  });
  expect(fetch.mock.calls.map(([u]) => u.pathname)).toEqual(['/api/views/797j-9xvg.json']);

  // A country code or name lists that country's sources only, never the text that contains it.
  const namur = 'be_namur_burials';
  const seneffe = ['be_seneffe_births', 'be_seneffe_deaths', 'be_seneffe_marriages'];
  const sweden = [
    'se_births',
    'se_marriages',
    'se_deaths',
    'se_seafarers',
    'se_soldiers',
    'se_medelstad_court',
    'se_vastra_harad_court',
    'se_ostersund_prison',
    'se_ostersund_hospital',
    'se_sbl',
  ];
  for (const [filter, ids] of [
    ['be', ['openarchieven', ...seneffe, namur]],
    ['Sweden', sweden],
    ['SE', sweden],
    ['spain', ['es_catalonia_trials', 'es_basque_civil_war']],
    ['DE', ['de_ww1_casualties', 'us_german_arrivals']],
    ['Ireland', ['us_irish_famine_arrivals', 'ie_galway_burials']],
    ['Finland', ['fi_ww2_casualties', 'fi_ww2_pows', 'fi_war_victims_1914_1922']],
    ['France', ['openarchieven', 'fr_insee_deaths', 'fr_leonore']],
    ['IT', ['us_italian_arrivals']],
    ['RU', ['us_russian_arrivals']],
    ['Romania', ['ro_war_dead']],
    [
      'ZA',
      [
        'za_cape_opgaaf',
        'za_cape_almanacs',
        'za_cape_emancipation',
        'za_cape_voortrekkers',
        'za_cape_voortrekker_marriages',
        'za_cape_runaways',
        'za_cape_petition_1779',
      ],
    ],
  ] as const) {
    const result = await runToolContract(tool, { topic: 'sources', filter });
    expectParity(result);
    expect((result.structuredContent as { data: { id: string }[] }).data.map((s) => s.id)).toEqual(
      ids,
    );
  }
  const burials = await runToolContract(tool, { topic: 'sources', filter: 'BURIAL' });
  expectParity(burials);
  expect((burials.structuredContent as { data: { id: string }[] }).data.map((s) => s.id)).toEqual([
    'va_gravesites',
    'ns_acadian_parish',
    'ns_deaths',
    'calgary_burials',
    'winnipeg_burials',
    'canberra_burials',
    'qld_deaths',
    'be_namur_burials',
    'se_deaths',
    'es_basque_civil_war',
    'ie_galway_burials',
  ]);
  const ct = await runToolContract(tool, { topic: 'sources', filter: 'Connecticut' });
  expectParity(ct);
  expect((ct.structuredContent as { data: { id: string }[] }).data.map((s) => s.id)).toEqual([
    'ct_deaths',
    'ct_marriages',
    'ct_divorces',
    'ct_library_index',
  ]);

  // No match returns empty data, keeps both coverage notices, adds empty-filter notice, and fetches nothing.
  const callsBeforeMiss = fetch.mock.calls.length;
  const miss = await runToolContract(tool, { topic: 'sources', filter: 'zzz-no-source' });
  expectParity(miss);
  expect(miss.structuredContent).toMatchObject({
    data: [],
    notices: [
      expect.stringContaining('WikiTree covers a worldwide shared tree.'),
      expect.stringContaining('year_from and year_to summarize catalogue coverage'),
      `No source matches the filter text. Omit filter to list all ${recordSources.length + 1} sources.`,
    ],
  });
  expect(fetch.mock.calls.length).toBe(callsBeforeMiss);
});

it('exposes group on every record source in topic=sources and documents 85-year marriage and 100-year birth privacy cutoffs', async () => {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'http');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  mockFetch(() => new Response(null, { status: 404 }));
  const sourcesResult = await runToolContract(listReferenceTool, { topic: 'sources' });
  expectParity(sourcesResult);
  const { data: sourcesData, notices } = listReferenceTool.output.parse(
    sourcesResult.structuredContent,
  );
  expect(notices?.join(' ')).toContain('group');

  const byId = new Map(sourcesData.map((entry) => [String(entry.id), entry]));
  expect(byId.get('wikitree')).not.toHaveProperty('group');
  const validGroups = new Set<string>(recordGroups);
  for (const s of recordSources) {
    const entry = byId.get(s.id);
    expect(entry?.group, s.id).toBe(recordSource(s.id).group);
    expect(validGroups.has(String(entry?.group)), s.id).toBe(true);
  }
  expect(byId.get('se_births')?.group).toBe('birth');
  expect(byId.get('ct_divorces')?.group).toBe('marriage');
  expect(byId.get('va_birls')?.group).toBe('death');
  expect(byId.get('nsw_estates')?.group).toBe('probate');
  expect(byId.get('santa_clara_naturalizations')?.group).toBe('migration');
  expect(byId.get('es_catalonia_trials')?.group).toBe('court');
  expect(byId.get('se_soldiers')?.group).toBe('military');
  expect(byId.get('us_army_enlistments')).toMatchObject({
    group: 'military',
    country: ['US'],
    year_from: 1938,
    year_to: 1946,
  });
  expect(byId.get('us_irish_famine_arrivals')).toMatchObject({
    group: 'migration',
    country: ['US', 'IE'],
    year_from: 1846,
    year_to: 1851,
  });
  expect(byId.get('openarchieven')?.group).toBe('other');
  expect(byId.get('ct_library_index')?.group).toBe('other');
  expect(byId.get('african_names')?.group).toBe('other');

  async function detailed(id: string) {
    const result = await runToolContract(listReferenceTool, { topic: 'sources', filter: id });
    expectParity(result);
    return listReferenceTool.output
      .parse(result.structuredContent)
      .data.find((row) => row.id === id);
  }
  const marriageCutoff = new Date().getUTCFullYear() - 85;
  const birthCutoff = new Date().getUTCFullYear() - 101;
  for (const id of [
    'nyc_marriages',
    'act_marriages',
    'ct_marriages',
    'ns_marriages',
    'ct_divorces',
    'be_seneffe_marriages',
    'se_marriages',
    'macoupin_marriages',
    'hi_marriages',
  ]) {
    expect((await detailed(id))?.privacy_year_to, id).toBe(marriageCutoff);
  }
  for (const id of [
    'se_births',
    'ns_births',
    'be_seneffe_births',
    'oh_births',
    'mo_births',
    'vic_prisoners',
    'vic_wards',
    'vic_teachers',
    'vic_criminal_trials',
    'qld_immigration',
  ]) {
    expect((await detailed(id))?.privacy_year_to, id).toBe(birthCutoff);
  }

  const privacyResult = await runToolContract(listReferenceTool, { topic: 'privacy_levels' });
  expectParity(privacyResult);
  const privacyData = listReferenceTool.output.parse(privacyResult.structuredContent);
  const policy = privacyData.data.find((entry) => 'withhold_living' in entry);
  expect(policy).toMatchObject({
    withhold_living: true,
    meaning: expect.stringMatching(/85 years.*100 years/u),
  });
  expect(resultText(privacyResult)).toContain('85 years');
  expect(resultText(privacyResult)).toContain('100 years');
  vi.unstubAllEnvs();
});

it('documents mirror court case identifiers in topic=identifiers and updated mirror name syntax in topic=search_syntax', async () => {
  const identifiers = await runToolContract(listReferenceTool, { topic: 'identifiers' });
  expectParity(identifiers);
  expect(identifiers.structuredContent).toMatchObject({
    data: expect.arrayContaining([
      {
        source: 'mirror',
        identifiers: expect.stringMatching(/se_medelstad_court.*se_vastra_harad_court/u),
      },
    ]),
  });

  const syntax = await runToolContract(listReferenceTool, { topic: 'search_syntax' });
  expectParity(syntax);
  expect(syntax.structuredContent).toMatchObject({
    data: expect.arrayContaining([
      {
        source: 'mirror',
        names: expect.stringMatching(/manifest_id.*enslaved_org/u),
      },
    ]),
  });
});

it('documents WikiTree data_status and parent_status codes in topic=dates', async () => {
  const result = await runToolContract(listReferenceTool, { topic: 'dates' });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    data: expect.arrayContaining([
      expect.objectContaining({ format: 'data_status' }),
      expect.objectContaining({
        format: 'parent_status',
        meaning: expect.stringContaining('confirmed_with_dna (30)'),
      }),
    ]),
  });
});

/** Microseconds of this thread's own CPU time for one call, so descheduling under load adds nothing. */
async function threadCpu(run: () => Promise<unknown>) {
  const start = process.threadCpuUsage();
  await run();
  const end = process.threadCpuUsage();
  return end.user - start.user + (end.system - start.system);
}

const filterShapes = {
  combining_marks: (n: number) => `a${'\u0301'.repeat(n / 2)}${'\u0316'.repeat(n / 2)}`,
  long_line_break: (n: number) => `${'§1 x'.repeat(n / 4)}\ny`,
  breaks_throughout: (n: number) => `x${'  \r\n'.repeat(n / 4)}x`,
  digits: (n: number) => '7'.repeat(n),
};

it.each(Object.entries(filterShapes))(
  'folds a %s filter in time linear in its length',
  async (_shape, make) => {
    const { tool } = await isolatedReference();
    await runToolContract(tool, { topic: 'archives' });
    const call = (n: number) => () => runToolContract(tool, { topic: 'archives', filter: make(n) });
    for (let n = 10_000; n <= 320_000; n *= 2) {
      // Least of interleaved pairs: a collection pause or a slower core only ever adds time.
      let base = Infinity;
      let cpu = Infinity;
      for (let pair = 0; pair < 3; pair++) {
        base = Math.min(base, await threadCpu(call(5_000)));
        cpu = Math.min(cpu, await threadCpu(call(n)));
      }
      expect(cpu, `${n} characters`).toBeLessThan(20_000 + 2 * n);
      expect(cpu / base, `${n} characters`).toBeLessThan((4 * n) / 5_000);
    }
  },
  0,
);
