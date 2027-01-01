/**
 * @fileoverview Reviewed CSV editions, column signatures and search contracts for archival indexes.
 * @module services/mirror/archives/manifest
 */
import type { RecordSource, SourceDescriptor } from '../../genealogy/records.js';
import type { MirrorFile } from '../mirror-sources.js';

/** SHA-256 of each parsed header, including WABI's padded L file. */
export const archiveLayouts = {
  uk_transportation_registers: 'f37faae69b5c20e29b77e0ad8699d2116ce18ce5d4ae6feb8bc4a77be8d80c26',
  uk_habitual_criminals: 'b767dc307cbbddfe6439e615289cb3bcf42ad7b4643310d47e37686a7f27b719',
  uk_middlesex_prisoners: '2ab56d59c7d1fd0123ee07a0ce7176fd69b5099205b3c45d0debdf74b953a1d2',
  uk_middlesex_sessions: 'f6bd221d42951771b70d7afa41a38935a248b6360adc0c7572f09662a79ebb47',
  uk_middlesex_criminal_registers:
    '0c1eb90a4cbcc7a02c8d83e19b6c06c6b477aea250a4a49561b1ace759386686',
  uk_old_bailey_judges_reports: '5efb55384b58cdf41d4a129464e934a922d386aca63315aa1569333da0db24cd',
  fr_leonore: '4fc1da4d7ec9b0f5672354cfd369d3992e03b88f5f207eed667f625a9112d9a6',
  wa_biographical_index: '91cc2ddd76a27a26a18f48fabb509b4e72ab2c5e71c2293d00233dbc1e8a95c6',
  wa_biographical_index_l: 'aa30cf3a102809ff76fda0e2b78d2a136809a65dd4fc7760b1da8611e7813069',
  ie_galway_burials: '4717c5cc3088b1bc1d45ac57d55b5569af64b7204de993c72c4a01b3750d732a',
  se_sbl: '04a81b1e5c2dda767fa039a6b0f0fcaeb53ca1bd52c809df1853b6b9b7b98549',
} as const;
const names = ['first_name', 'last_name', 'year_from', 'year_to', 'place'];
const births = [...names, 'birth_year_from', 'birth_year_to'];
const sheffield = 'https://ndownloader.figshare.com/files/';
const calendars = 'uk_middlesex_prisoners';

/** UK publication terms and citations shared with individual records. */
export const panopticon = {
  uk_transportation_registers: {
    kind: 'transportation register',
    url: 'https://doi.org/10.15131/shef.data.5711803.v1',
    year_from: 1787,
    year_to: 1867,
    place_filter: 'conviction court or place',
    description:
      'British Transportation Registers. Search departures to Australia by ship and conviction place. Includes aliases, sentences, fate and AJCP microfilm references.',
  },
  uk_habitual_criminals: {
    kind: 'prison release',
    url: 'https://doi.org/10.15131/shef.data.5697994.v1',
    year_from: 1881,
    year_to: 1925,
    place_filter: 'birth, last offence, conviction, prison or destination',
    description:
      'Metropolitan Police Register of Habitual Criminals. Event years refer to liberation from prison. Birth years and aliases come from the register.',
  },
  uk_middlesex_prisoners: {
    kind: 'prisoner calendar',
    url: 'https://doi.org/10.15131/shef.data.5688592.v1',
    year_from: 1836,
    year_to: 1889,
    place_filter: 'prison or session location',
    description:
      'Middlesex and Westminster prisoner calendars by session date, with charges, verdicts and prison. Birth years are estimated from age.',
  },
  uk_middlesex_criminal_registers: {
    kind: 'criminal register',
    url: 'https://doi.org/10.15131/shef.data.5688700.v1',
    year_from: 1791,
    year_to: 1802,
    place_filter: 'prison or trial court',
    description:
      'Middlesex entries from the England and Wales Criminal Registers, by committal date. Birth years are estimated from age.',
  },
  uk_old_bailey_judges_reports: {
    kind: 'judge’s report',
    url: 'https://doi.org/10.15131/shef.data.5712118.v1',
    year_from: 1784,
    year_to: 1827,
    place_filter: 'trial court',
    description:
      'Judges’ reports on Old Bailey convictions, by trial date. Includes clemency recommendations and National Archives references. Birth years are estimated from age.',
  },
};
export type Register = keyof typeof panopticon;

/** Attribution and use restrictions differ between Sheffield deposits. */
export function credit(id: Register) {
  return {
    publisher: id === calendars ? 'Sharon Howard (Digital Panopticon)' : 'Digital Panopticon',
    license:
      id === 'uk_transportation_registers' || id === 'uk_old_bailey_judges_reports'
        ? 'CC BY 4.0'
        : 'CC BY-NC 4.0',
    doi: panopticon[id].url,
  };
}
const french =
  'https://www.data.gouv.fr/fr/datasets/dossiers-individuels-de-la-legion-dhonneur-conserves-aux-archives-nationales-base-leonore/';
const western =
  'https://catalogue.data.wa.gov.au/dataset/western-australian-biographical-index-wabi';
const galway = 'https://data.gov.ie/dataset/gcc_burials_download_view';
const swedish = 'https://filer.riksarkivet.se/registerdata/SBL/';
const transport = 'uk_transportation_registers';
function figshare(
  source: Register,
  id: number,
  name: string,
  bytes: number,
  md5: string,
  layout: MirrorFile['layout'] = source,
): MirrorFile {
  return {
    source,
    item: sheffield + id,
    name,
    bytes,
    md5,
    layout,
    page: panopticon[source].url,
    date: source === calendars ? '2017-12-11' : '2018-01-10',
  };
}
/** Lookup file for the calendars, keyed by reference and date together. */
export const sessionsFile = figshare(
  calendars,
  9959821,
  'dp_lma_sessions_20171205_16-34.csv',
  83337,
  '34d9932f670c28ab99570ab9f23797de',
  'uk_middlesex_sessions',
);

/** Only primary files contribute indexed records. */
export const archiveFiles: MirrorFile[] = [
  figshare(
    transport,
    10019434,
    'dp_btr_20171218.csv',
    32929147,
    '1693a7831164e9ac6532c939c7edb2e6',
  ),
  figshare(
    'uk_habitual_criminals',
    9982219,
    'dp_rhc_20171213.csv',
    48100210,
    '0ff243797b899710123671b7475083e6',
  ),
  figshare(
    calendars,
    9959818,
    'dp_lma_prisoners_20171205_11-16.csv',
    35477190,
    'd03b575a5ee6573157c226f8b26bf145',
  ),
  figshare(
    'uk_middlesex_criminal_registers',
    9981592,
    'dp_hcr_20171205.csv',
    2958333,
    '7437d29444ca18610e9db1cdd2f10264',
  ),
  figshare(
    'uk_old_bailey_judges_reports',
    10020946,
    'dp_jrc_20171218.csv',
    956115,
    '5c1e5b06c9b1a1577c733fe9f73b1fcb',
  ),
  {
    source: 'fr_leonore',
    layout: 'fr_leonore',
    item: 'https://static.data.gouv.fr/resources/dossiers-individuels-de-la-legion-dhonneur-conserves-aux-archives-nationales-base-leonore/20261102-142446/an-lh-od-1-.csv',
    page: french,
    name: 'an-lh-od-1-.csv',
    bytes: 61127799,
    md5: '7808ea37317fa04e90164b347098b54f',
    date: '2026-11-02',
  },
  {
    source: 'wa_biographical_index',
    layout: 'wa_biographical_index',
    item: 'https://catalogue.data.wa.gov.au/dataset/6c026ce8-8a18-4920-a7e2-f1719e0d8c47/resource/03fca146-01e3-472b-a6f9-30ff5c0cdb45/download/wabi-a-z-zipped.zip',
    page: western,
    name: 'wabi-a-z-zipped.zip',
    bytes: 6139449,
    md5: 'b7cb5890834159c48f5d0e0d596d682d',
    date: '2027-01-01',
    members: 'A B C DE F G H IJ K L M N O PQ R S T UVXYZ'
      .split(' ')
      .map((letter) => (letter === 'L' ? 'L-final_edited.csv' : `${letter}-final.csv`)),
  },
  {
    source: 'ie_galway_burials',
    layout: 'ie_galway_burials',
    item: 'https://opendata-galwaycoco.hub.arcgis.com/api/download/v1/items/f5cb737ae5c0414586be03579672bbda/csv?layers=0',
    page: galway,
    name: 'GCC_Burial_Download_View.csv',
    bytes: 20138631,
    md5: 'ce017069cde71f0d8a4c271693b3ee27',
    date: '2027-01-01',
  },
  {
    source: 'se_sbl',
    layout: 'se_sbl',
    item: 'https://filer.riksarkivet.se/registerdata/SBL/csv/SBL_2023.csv',
    page: swedish,
    name: 'SBL_2023.csv',
    bytes: 39826047,
    md5: 'f3a6d6e7bb3a70da3e5092fc83ef3de2',
    date: '2024-05-13',
  },
];

/** Public coverage, separate from the event years used by the filters. */
export const archiveSources: SourceDescriptor[] = [
  ...Object.entries(panopticon).map(([id, entry]): SourceDescriptor => {
    const { publisher, license } = credit(id as Register);
    return {
      ...entry,
      id,
      country: ['GB'],
      publisher: `${publisher} (${license})`,
      access: 'mirror',
      filters: id === transport ? [...names, 'ship'] : births,
    };
  }),
  {
    id: 'fr_leonore',
    kind: 'honour dossier',
    country: ['FR'],
    publisher: 'Archives nationales / Ministère de la Culture (Licence Ouverte 2.0)',
    url: french,
    access: 'mirror',
    filters: births,
    place_filter: 'birthplace or department',
    description:
      'Base Léonore dossiers of Légion d’honneur recipients who died before 1977. Both year filters refer to birth. Surnames include recorded alternatives and pseudonyms.',
  },
  {
    id: 'wa_biographical_index',
    kind: 'biographical index',
    country: ['AU'],
    publisher: 'State Library of Western Australia (CC BY 4.0)',
    url: western,
    access: 'mirror',
    filters: names,
    place_filter: 'words anywhere on the indexed card, including places mentioned for relatives',
    description:
      'Western Australian Biographical Index (WABI) cards for people in Western Australia before 1914. Dates refer to the identified subject event on a card. Transcriptions and scan links are evidence, and scans may be inaccessible.',
  },
  {
    id: 'ie_galway_burials',
    kind: 'burial',
    country: ['IE'],
    publisher: 'Galway County Council (CC BY 4.0)',
    url: galway,
    access: 'mirror',
    filters: births,
    place_filter: 'graveyard name',
    description:
      'County Galway graveyard survey. Years refer to death. A memorial inscription can mention several people and does not establish who occupied a plot.',
  },
  {
    id: 'se_sbl',
    kind: 'biographical dictionary',
    country: ['SE'],
    publisher: 'Swedish National Archives (Riksarkivet)',
    url: swedish,
    access: 'mirror',
    filters: births,
    place_filter: 'birth or death parish and location',
    description:
      'Svenskt biografiskt lexikon (SBL) person articles. Event years refer to death. Includes occupation, archival citations, biographical notes and portrait links when available.',
  },
];

/** Row-specific privacy checks must not impose a global event-year ceiling. */
export const archiveTraits = new Map<
  string,
  Pick<RecordSource, 'pageLimit'> & Partial<RecordSource>
>([
  [transport, { pageLimit: 1100, group: 'court', window: 'lifetime' }],
  [
    'uk_habitual_criminals',
    { pageLimit: 1000, group: 'court', window: 'lifetime', historical: false },
  ],
  [calendars, { pageLimit: 900, group: 'court', window: 'lifetime' }],
  ['uk_middlesex_criminal_registers', { pageLimit: 1100, group: 'court', window: 'lifetime' }],
  [
    'uk_old_bailey_judges_reports',
    { pageLimit: 1000, group: 'court', window: 'lifetime', sparseBirthYears: true },
  ],
  ['fr_leonore', { pageLimit: 900, group: 'other', window: 'birth' }],
  [
    'wa_biographical_index',
    {
      pageLimit: 1100,
      group: 'other',
      window: 'lifetime',
      historical: false,
      region: ['WA', 'WESTERN AUSTRALIA'],
    },
  ],
  [
    'ie_galway_burials',
    {
      pageLimit: 1000,
      group: 'death',
      window: 'death',
      sparseBirthYears: true,
      region: ['COUNTY GALWAY'],
    },
  ],
  ['se_sbl', { pageLimit: 100, group: 'other', window: 'death', historical: false }],
]);
