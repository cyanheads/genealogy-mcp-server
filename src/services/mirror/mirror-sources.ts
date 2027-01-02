/**
 * @fileoverview Reviewed Internet Archive releases and exact parsed CSV layout signatures.
 * @module services/mirror/mirror-sources
 */
import type { SourceDescriptor } from '../genealogy/records.js';
import { archiveFiles, archiveLayouts, archiveSources } from './archives/manifest.js';
import { capeColonyLayoutSignatures } from './cape-colony/fields.js';
import { capeColonyFiles, capeColonySources } from './cape-colony/sources.js';
import { bindLayoutSignatures } from './csv-rows.js';
import { enslavedFiles, enslavedSource } from './enslaved/source.js';
import { finnishFiles, finnishSources } from './finland/sources.js';
import { deWw1Files, deWw1Layouts, deWw1Source } from './germany/ww1-casualties.js';
import { armyFile, armySource } from './nara/army.js';
import { naraFiles, naraSources } from './nara/arrivals.js';
import { naraLayoutSignatures } from './nara/code-tables.js';
import { irishFile, irishSource } from './nara/irish.js';
import { warCardFiles, warCardSources } from './nara/war-cards.js';
import { nyDeathFile, nyDeathLayoutSignature, nyDeathSource } from './new-york/deaths.js';
import { isPublisherItem } from './publisher-files.js';
import { roWarDeadFiles, roWarDeadLayoutSignature, roWarDeadSource } from './romania/manifest.js';
import { basqueFiles, basqueLayoutSignature, basqueSource } from './spain/basque-civil-war.js';
import { medelstadFiles, medelstadLayoutSignature, medelstadSource } from './sweden/medelstad.js';
import {
  ostersundHospitalFiles,
  ostersundHospitalLayoutSignature,
  ostersundHospitalSource,
} from './sweden/ostersund-hospital.js';
import {
  ostersundPrisonFiles,
  ostersundPrisonLayoutSignature,
  ostersundPrisonSource,
} from './sweden/ostersund-prison.js';
import {
  vastraHaradFiles,
  vastraHaradLayoutSignature,
  vastraHaradSource,
} from './sweden/vastra-harad.js';
import { usCensus1940Files, usCensus1940Source } from './us-census-1940/source.js';
import { usSsdiFiles, usSsdiSource } from './us-ssdi/source.js';

export { isPublisherItem };

/** SHA-256 of the JSON array of the parsed headings, after CSV quote and BOM handling. */
export const layoutSignatures = {
  ...archiveLayouts,
  ny_deaths_post1972: nyDeathLayoutSignature,
  african_names: '485b762db89ccb4aa43229b3f001f34db9be2c1a01c8672d2e6025ffea9b220d',
  birls_main: '0e921c96fc219d9a9462b0f56a9f202f862b13cd56f3ec64c3f95cdfe10ca234',
  birls_update: '4c97b85642b7e098164e8ce60369e86235110a7c9a63bd66af7dfe7920be15ce',
  ny: 'f29c98216221f5f024267d192c9d0e2413c535170971d744b444c6e0b5372f23',
  nj_short: '499e5bf2ae58c2e3766538ff848e2c6d620522b72e0fbe59c5b29c9a5c0b2817',
  nj_parts: 'ea270e7cee5e2c71931a9bf9babf5fee1d884a79e279f1024d7719ef8cc30bba',
  mn_legacy: 'd3862632f88419e711a392e7413bf10ef15c6842dccbd383a7ae2a4214d4741a',
  mn_2019: '041ede498f60d7a693ae671837e375d9074da904f1520809c7b55267b8927ce8',
  mn_modern: 'bc54841d37def1418bc8dd186c3ce2147bcf9695febe3d59307d179cd95c70a7',
  hi_death: 'fb822ae947d94d9143cfb0eca87e1ad8f5dcce7d635fc7bdada3f4b044dbdda4',
  ne: 'ad47a5fc0484f85792286a51db16776fb97e1f46852bf335a66fc4a8dd59756a',
  vt: '24a84352e37e8e7052bad9e0a389e08914ecef84a8d154a78611b909da05cb80',
  oh: 'ea0434e343aa59572f7240d7738cc6196e02150fc4d9c243b43005104067a090',
  mo_birth: '1e3309b51fd91d4f61d571f065952c20d697c3959aad491c3883e38b218cc4e8',
  mo_birth_recent: '1794a32e1c8100faf11b59d9f344c6050dbb6a0c67c47fc911848edf53bebd96',
  sd: '172f354f58feeb1695caddf1265794cb69388198a25b2f1d7023596e69a6d16f',
  hi_bride: 'ffe2d592e462d5af4339928c7029c6b88ee91c7df1881a4f5e23cf9d4f3472a6',
  hi_groom: '5f3a16ba1e4c252dfa1e30cc6b50a4bda57f3f271c457db690e038b08871aae0',
  mo_initial: '44cd69b22946cb5a2717c4709cb6bdf212f2c6b0314e27a46d4f9d683ba6ed05',
  mo_full: '26fa2e4558fa4b3af6cbea3e1aa51a6b1d407a46bcb35e95d85be68b7279dfca',
  mo_2020: '7449ac0f8985082125d498868f8049d126cf251edd3ab80563cfe680de5837c6',
  mo_recent: '702f663e054067d2f1800002a356c3b523bd2f73f4e8090a482c3aa17a756eb5',
  nsw_convict: '2548dfaf7c8833d21354806d36970c90b51e76f8f768aa3cd8303a871255215f',
  nsw_estate: '88f6ce1818d4f1e08681d7bd577ac0b74a3c3f05b06d22e9c9ea463e336e0731',
  se_death: '789a97192cb150a9444798c33ef72230eee776034956969dc0c7b20f51bb612c',
  se_seafarer_enrolment: '4b0a79fdfc6c1ea21a09f1d96ec9ce62b574c29b416310b1d0e450d7aa1d74d9',
  se_seafarer_voyage: '88c8d4a69840253a9d25f776027521caa9c62aec405d21dd005498db4cea8ac7',
  se_soldier: '80b519297708802883866ed4ac1c54d4151c1af54874752cae6b4c78c79dc561',
  ...deWw1Layouts,
  ...naraLayoutSignatures,
  es_basque_civil_war: basqueLayoutSignature,
  se_medelstad_court: medelstadLayoutSignature,
  se_vastra_harad_court: vastraHaradLayoutSignature,
  se_ostersund_prison: ostersundPrisonLayoutSignature,
  se_ostersund_hospital: ostersundHospitalLayoutSignature,
  ro_war_dead: roWarDeadLayoutSignature,
  ...capeColonyLayoutSignatures,
} as const;

bindLayoutSignatures(layoutSignatures);

export type Layout = keyof typeof layoutSignatures;
export type MirrorLayout =
  | Layout
  | 'enslaved_org'
  | 'us_ssdi'
  | 'us_census_1940'
  | 'us_census_1940_metadata'
  | 'nara_irish'
  | 'nara_irish_manifest'
  | 'nara_irish_country'
  | 'nara_irish_port'
  | 'nara_army'
  | 'nara_pow'
  | 'nara_wra'
  | 'fi_warsampo'
  | 'fi_siso';

export interface MirrorFile {
  bytes: number;
  /**
   * Publication date of the Internet Archive item, or the date the publisher last changed the file. When
   * the publisher states no date, the day the file was reviewed.
   */
  date: string;
  /** Internet Archive item, or the `https://` folder on the publisher's own site that holds the file. */
  item: string;
  layout: MirrorLayout;
  /** 32-character lowercase hex MD5 digest (optional when `sha256` is supplied). */
  md5?: string | undefined;
  /** Members of a zip archive to read, in order. Each starts with the layout's reviewed header. */
  members?: readonly string[];
  name: string;
  /** The publisher's page about the data, when the folder in `item` can't be opened. */
  page?: string;
  /** 64-character lowercase hex SHA-256 digest (used by Hugging Face LFS and SHA-256 publishers). */
  sha256?: string | undefined;
  source: string;
  startYear?: number;
}

/** The page a reader can open for a file. */
export const filePage = ({ item, page }: { item: string; page?: string | undefined }) =>
  page ??
  (isPublisherItem(item) ? item : `https://archive.org/details/${encodeURIComponent(item)}`);

function release(
  source: string,
  item: string,
  date: string,
  files: readonly (readonly [string, number, string, Layout, number?])[],
): MirrorFile[] {
  return files.map(([name, bytes, md5, layout, startYear]) => ({
    source,
    item,
    date,
    name,
    bytes,
    md5,
    layout,
    ...(startYear !== undefined && { startYear }),
  }));
}

const riksarkivet = 'https://filer.riksarkivet.se/registerdata';

/** Files the New South Wales open data portal keeps in a folder of their own, listed on the dataset's page. */
function newSouthWales(
  source: string,
  layout: Layout,
  dataset: string,
  files: readonly (readonly [resource: string, name: string, bytes: number, md5: string])[],
): MirrorFile[] {
  const page = `https://data.nsw.gov.au/data/dataset/${dataset}`;
  return files.map(([resource, name, bytes, md5]) => ({
    source,
    item: `${page}/resource/${resource}/download/`,
    page,
    name,
    date: '2016-10-27',
    bytes,
    md5,
    layout,
  }));
}

/** Reviewed file selection and expected original-byte identity. */
export const mirrorFiles: MirrorFile[] = [
  ...release('va_birls', 'BIRLS_database', '2024-12-24', [
    [
      'Reclaim_The_Records_-_BIRLS_database_-_file_received_from_the_VA_mid-2022.csv',
      1977064460,
      'e5322f662df965b23da9e9dc8c7730c5',
      'birls_main',
    ],
    [
      'Reclaim_The_Records_-_BIRLS_database_-_update_file_received_from_the_VA_for_2020-2023.csv',
      208746471,
      '24e51cea7b3111057c192f3b74c468a2',
      'birls_update',
    ],
  ]),
  ...release(
    'ny_deaths_pre1957',
    'reclaim-the-records-new-york-state-death-index-1880-1971',
    '2023-03-09',
    [
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1880-1885.csv',
        5621496,
        'dd334f5dbc4e06a2fdbaa27f2b2682d9',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1886-1890.csv',
        11918206,
        'f10ac5259bb7c0b4d1d72d6f23631e7c',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1891-1895.csv',
        14778118,
        '03a01cb751968743f0dbbfbf5f32a100',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1896-1899.csv',
        10984086,
        '076fa18496a7dbc3ad21c4989b82de58',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1900-1905.csv',
        16811548,
        '2b8fc67dc640bb5246acbf5c599758d0',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1906-1910.csv',
        15465471,
        '5b84634f3b72106113eb3e211ab7b2b6',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1911-1915.csv',
        17404881,
        '96f765d2fd55d0cd32ee675c0a7a3f46',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1916-1920.csv',
        21652459,
        '389aa728a8474c43d7371c5941e2ca0d',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1921-1925.csv',
        19664594,
        '37eea5843f02d34b404a0aebd5230c22',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1926-1930.csv',
        20622336,
        '91b5f465edc5c4ec04363327c65de83d',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1931-1935.csv',
        20333411,
        'b62ef023dbbe02d87286b7bb240a1949',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1936-1940.csv',
        20282007,
        'f7092fd750b4bfc13e69712f1c2012ba',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1941-1945.csv',
        18019675,
        'fa902b2ea37452e1fd3fb95b005b0b9b',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1946-1950.csv',
        20210976,
        '6da4decdc58a13c7d9f45b0ec5d36861',
        'ny',
      ],
      [
        'Reclaim_The_Records_-_New_York_State_Death_Index_-_1951-1956.csv',
        27501741,
        'a9a5425322e73dd2de61c244be9a3157',
        'ny',
      ],
    ],
  ),
  ...release('nj_deaths', 'newjerseydeathindex_2001-2006_data_csv', '2018-07-24', [
    [
      'Reclaim_The_Records_-_New_Jersey_Death_Index_-_2001-2006.csv',
      22561427,
      '6fd7c47c0410838924e87223b467d029',
      'nj_short',
    ],
  ]),
  ...release('nj_deaths', 'newjerseydeathindex_2006-2017_data_csv', '2018-07-24', [
    [
      'Reclaim_The_Records_-_New_Jersey_Death_Index_-_2006-2017.csv',
      69741643,
      'dbf9a19239c42dc2d7e1b31cb06bfda8',
      'nj_parts',
    ],
  ]),
  ...release('mn_deaths', 'reclaim-the-records-minnesota-death-file-2011-2020', '2023-03-24', [
    [
      'Reclaim_The_Records_-_2011_Minnesota_Death_file.csv',
      47883474,
      '7371cafd43e5fc4d9b972feeda180808',
      'mn_legacy',
    ],
    [
      'Reclaim_The_Records_-_2012_Minnesota_Death_file.csv',
      49577994,
      '69f255009d503f4c5ab0883a0c118d10',
      'mn_legacy',
    ],
    [
      'Reclaim_The_Records_-_2013_Minnesota_Death_file.csv',
      50991120,
      '8140209343f89359c60012dcbdb8caf7',
      'mn_legacy',
    ],
    [
      'Reclaim_The_Records_-_2014_Minnesota_Death_file.csv',
      52003830,
      'ee4c3a8f357e9890d53a168abcd81607',
      'mn_legacy',
    ],
    [
      'Reclaim_The_Records_-_2015_Minnesota_Death_file_without_Embalmment_Data.csv',
      53856090,
      'c4a60bb0019bb31f157b3236a0cbe345',
      'mn_legacy',
    ],
    [
      'Reclaim_The_Records_-_2016_Minnesota_Death_file.csv',
      54815972,
      '9df75630a4b92632559a05ea2709befe',
      'mn_2019',
    ],
    [
      'Reclaim_The_Records_-_2017_Minnesota_Death_file.csv',
      56499796,
      'ad8b0678be1b0937f35f4585cfa9310f',
      'mn_2019',
    ],
    [
      'Reclaim_The_Records_-_2018_Minnesota_Death_file.csv',
      58098899,
      '5197e422e1d64dadda1d39ea849f394e',
      'mn_2019',
    ],
    [
      'Reclaim_The_Records_-_2019_Minnesota_Death_file.csv',
      69632999,
      '6ba8781af490aac8588431785111df9e',
      'mn_2019',
    ],
    [
      'Reclaim_The_Records_-_2020_YTD_Minnesota_Death_file.csv',
      63053890,
      '463febb22c43a61db520e62ecf379351',
      'mn_modern',
    ],
  ]),
  ...release('hi_deaths', 'reclaim-the-records-hawaii-death-index-1909-2023', '2023-03-29', [
    [
      'Reclaim_The_Records_-_Hawaii_death_index_1909-2023.csv',
      31745851,
      '2346f098d9c2e37880f43cefb6e691b8',
      'hi_death',
    ],
  ]),
  ...release('ne_deaths', 'NE_Death_Index_-_1956-1968_-_CSV_file', '2019-12-20', [
    ['Nebraska death index 1956-1968.csv', 9677916, '1dbd500fedd3c6887b4f0fe517ae50a6', 'ne'],
  ]),
  ...release('vt_deaths', 'reclaim-the-records-vermont-death-index-2008-2020', '2023-03-24', [
    [
      'Reclaim_The_Records_-_Vermont_Death_Index_-_2008-2020.csv',
      3766094,
      'd77a77c46354aa4d777e6cdb7ccd5a0e',
      'vt',
    ],
  ]),
  ...release('oh_births', 'reclaim-the-records-ohio-birth-index-1908-2020', '2023-03-24', [
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1908-1915.csv',
      49906245,
      '9cd2e52632c5b68ddb97c2b01ab0fc39',
      'oh',
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1916-1920.csv',
      40932447,
      '452ee68a8f936e3b9a73e8a5a134a3f1',
      'oh',
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1921-1925.csv',
      42118085,
      '9aa70fa0aa63d01ae1e7f7d78af1d95d',
      'oh',
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1926-1930.csv',
      38697800,
      'd8c8db7a93916206e4dc92f210459815',
      'oh',
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_1910-1919', '2023-09-29', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_1910-1919.csv',
      2474876,
      '30f37d57cc09b907d488a0cddf79e119',
      'mo_birth',
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_1920-1929', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_1920-1929.csv',
      20477546,
      '09364af53651f297f9f60c01dcd72d9e',
      'mo_birth',
    ],
  ]),
  ...release('sd_births', 'reclaim-the-records-south-dakota-birth-index-to-1919', '2023-03-28', [
    [
      'Reclaim_The_Records_-_South_Dakota_Birth_Index_to_1919.csv',
      30890989,
      '378f2033704ca4ede0b729c73f73b866',
      'sd',
    ],
  ]),
  ...release('hi_marriages', 'reclaim-the-records-hawaii-marriage-index-1909-2023', '2023-03-29', [
    [
      'Reclaim_The_Records_-_Hawaii_marriage_index_bride_1909-2012.csv',
      49372531,
      '80214b497053bc6b4a7e09e5f3ad4d35',
      'hi_bride',
    ],
    [
      'Reclaim_The_Records_-_Hawaii_marriage_index_groom_1909-2012.csv',
      49746198,
      '352fa04513e82793cff51b03feca1411',
      'hi_groom',
    ],
  ]),
  ...release('mo_deaths', 'Missouri_Death_Index_-_1968-1969', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Death_Index_-_1968-1969.csv',
      2830649,
      'f939985fc8adbfec662489e72d2a4919',
      'mo_initial',
    ],
  ]),
  ...release('mo_deaths', 'Missouri_Death_Index_-_1970-1979', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Death_Index_-_1970-1979.csv',
      13705284,
      '76cf18fc8bbeab58a57e362d67f1780d',
      'mo_initial',
    ],
  ]),
  ...release('mo_deaths', 'Missouri_Death_Index_-_1980-1989', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Death_Index_-_1980-1989.csv',
      13709849,
      'd870375b904442801b20b22cc71c9fe9',
      'mo_initial',
    ],
  ]),
  ...release('mo_deaths', 'Missouri_Death_Index_-_1990-1999', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Death_Index_-_1990-1999.csv',
      14840435,
      '7764cb581df79bd22cda2fd1e047bcbd',
      'mo_initial',
    ],
  ]),
  ...release('mo_deaths', 'Missouri_Death_Index_-_2000-2009', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Death_Index_-_2000-2009.csv',
      16317934,
      '30a0294a25f175020ca89045af270203',
      'mo_initial',
    ],
  ]),
  ...release('mo_deaths', 'Missouri_Death_Index_-_2010-2015', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Death_Index_-_2010-2015.csv',
      10706203,
      '576ea131824933613b2886b17c23cbc9',
      'mo_full',
    ],
  ]),
  ...release('mo_deaths', 'Missouri_Death_Index_-_2016-2019', '2023-09-29', [
    [
      'Reclaim_The_Records_-_Missouri_Death_Index_-_2016-2019.csv',
      7777541,
      '75f29691d074775c98402fe899b88088',
      'mo_full',
    ],
  ]),
  ...release('mo_deaths', 'Missouri_Death_Index_-_2020', '2023-09-29', [
    [
      'Reclaim_The_Records_-_Missouri_Death_Index_-_2020.csv',
      2317786,
      'cf1e72b9f1939e239051502b44088c40',
      'mo_2020',
    ],
  ]),
  ...release('mo_deaths', 'Missouri_Death_Index_-_2021', '2023-09-29', [
    [
      'Reclaim_The_Records_-_Missouri_Death_Index_-_2021.csv',
      2327975,
      'edfcb83597c007748be58d99572a468d',
      'mo_recent',
    ],
  ]),
  ...release('mo_deaths', 'Missouri_Death_Index_-_2022', '2023-09-29', [
    [
      'Reclaim_The_Records_-_Missouri_Death_Index_-_2022_Provisional_Data.csv',
      2211580,
      '8dfd77d3212823f388df5ff0fb1637c3',
      'mo_recent',
    ],
  ]),
  {
    source: 'se_deaths',
    item: `${riksarkivet}/DDS/Doda/`,
    name: 'Doda_csv.zip',
    date: '2024-06-19',
    bytes: 46_487_203,
    md5: '729f72815e2b401f959a258c4fe7d80b',
    layout: 'se_death',
    members: [
      'Doda_Blekinge.csv',
      'Doda_Gotland.csv',
      'Doda_Halland.csv',
      'Doda_Jamtland.csv',
      'Doda_Kristianstad.csv',
      'Doda_Malmohus.csv',
      'Doda_Vasternorrland.csv',
    ],
  },
  // Enrolments come first because each one describes a person, and voyages repeat them.
  ...(
    [
      ['se_seafarer_enrolment', 'csv/Matrikel.csv'],
      ['se_seafarer_voyage', 'csv/Liggare.csv'],
    ] as const
  ).map(([layout, member]) => ({
    source: 'se_seafarers',
    item: `${riksarkivet}/Sj%C3%B6manshus/csv/`,
    name: 'csv.zip',
    date: '2022-09-12',
    bytes: 29_446_537,
    md5: '48816702a32e60ac45486791e3a90692',
    layout,
    members: [member],
  })),
  {
    source: 'se_soldiers',
    item: `${riksarkivet}/F%C3%A4ltj%C3%A4gare/`,
    name: 'faeltjaegare_csv.zip',
    date: '2024-11-28',
    bytes: 2_067_103,
    md5: 'fab42dbf876fb70299c17dc09175c4b0',
    layout: 'se_soldier',
    members: ['FAELJAEGARE.csv'],
  },
  {
    source: 'african_names',
    item: 'https://legacy.slavevoyages.org/documents/download/',
    page: 'https://legacy.slavevoyages.org/resources/names-database',
    name: 'AfricanNamesDatabase.csv',
    date: '2026-12-26',
    bytes: 6_817_601,
    md5: 'eed96fd71c4ab04fc1f6d6ff22d0ba6c',
    layout: 'african_names',
  },
  ...newSouthWales('nsw_estates', 'nsw_estate', '5d45437c-d07a-4977-95ab-e53fb86f02c1', [
    [
      '7ea09383-b884-4458-885a-6fab1fc4c209',
      'deceased-estates.csv',
      19_107_759,
      '9e9fdaf4873ebe917d6f5490bd1d6c14',
    ],
  ]),
  ...newSouthWales('nsw_convicts', 'nsw_convict', 'acdd01d0-d700-465c-a183-735c4f139ca0', [
    [
      '386608d7-a103-4440-adb7-adae2f8928db',
      'tickets-of-leave-1810-75.csv',
      5_903_411,
      'd123b6572eb1629926a7caa932c1b9ec',
    ],
    [
      '07fb0a86-e7d6-4023-9033-c6ec50b077d5',
      'certificates-of-freedom-1823-69.csv',
      4_301_326,
      'a9ca402d2ae397c3ebefdbabf78c6586',
    ],
    [
      'c3d46577-7ede-4ed0-96cb-9877af4727a2',
      'pardons-1791-1825-and-1837-47.csv',
      1_590_851,
      'bc6c2a5f44420bd18aad9ebaeb87b18d',
    ],
    [
      '128a859e-120f-43e2-8f9f-9aadc05b8745',
      'tickets-of-leave-passports-1835-69.csv',
      1_925_472,
      '8ad2c083a83500c3dca96afba1caf392',
    ],
    [
      '82b8128f-b0cf-44ef-b6c5-f4762688b000',
      'tickets-of-leave-certificates-of-emancipation-pardons-1810-19.csv',
      323_557,
      '61311d4665a6144bda26e073bf73a3df',
    ],
    [
      '4cbdcbe0-e51f-41a1-ae44-25a16c2e06bc',
      'bank-accounts-1837-70.csv',
      128_787,
      '30ec140e406f88e577b8e0a04619f59d',
    ],
    [
      'bd235c5d-0690-441f-ad62-a5fa4eaa3761',
      'tickets-of-exemption-from-govt-labor-1827-32.csv',
      147_935,
      '600bbe1bf90d7690bad6efa1dcd6269b',
    ],
  ]),
  ...deWw1Files,
  ...naraFiles,
  irishFile,
  armyFile,
  ...basqueFiles,
  ...medelstadFiles,
  ...vastraHaradFiles,
  ...ostersundPrisonFiles,
  ...ostersundHospitalFiles,
  ...roWarDeadFiles,
  ...capeColonyFiles,
  ...enslavedFiles,
  ...usSsdiFiles,
  nyDeathFile,
  ...warCardFiles,
  ...finnishFiles,
  ...archiveFiles,
  ...usCensus1940Files,
];

/** Additional releases of the same sets, gated by their first potentially eligible year. */
const supplementaryFiles = [
  ...release('mo_births', 'Missouri_Birth_Index_-_1930-1939', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_1930-1939.csv',
      18508769,
      '7b17728195fe25310f1382c61c8e14e2',
      'mo_birth',
      1930,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_1940-1949', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_1940-1949.csv',
      23959636,
      '4d1a2ddc750042eac8d3abc69d3ba6b5',
      'mo_birth',
      1940,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_1950-1959', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_1950-1959.csv',
      29972081,
      '82558f5db2b80fe4afc3b2c4a1eaed55',
      'mo_birth',
      1950,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_1960-1969', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_1960-1969.csv',
      27679331,
      '2affef387d1fd19ede8902f947c06be6',
      'mo_birth',
      1960,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_1970-1979', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_1970-1979.csv',
      24016948,
      '867d6ff9ae9959c76dccf48a3655c464',
      'mo_birth',
      1970,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_1980-1989', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_1980-1989.csv',
      25337630,
      '6d0f9805f31cc401251bdfe2bfd78d1f',
      'mo_birth',
      1980,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_1990-1999', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_1990-1999.csv',
      25545813,
      'c248509ed32b44202ab72d7f07c1aaeb',
      'mo_birth',
      1990,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_2000-2009', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_2000-2009.csv',
      25982881,
      '8080bc15be73bc6ee297bd3c58e25d9c',
      'mo_birth',
      2000,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_2010-2015', '2020-10-03', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_2010-2015.csv',
      15013340,
      'fad6a9d6a721b2bd017fc6e4b273b10b',
      'mo_birth',
      2010,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_2016-2019', '2023-09-29', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_2016-2019.csv',
      9654881,
      'bf91a710798c7d70cf64761c503951db',
      'mo_birth',
      2016,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_2020', '2023-09-29', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_2020.csv',
      2836820,
      '3b6d3199391683ed8b4050967b4a7a41',
      'mo_birth',
      2020,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_2021', '2023-09-29', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_2021.csv',
      2845437,
      'a4cde12ec202df1e955474da365b3e49',
      'mo_birth_recent',
      2021,
    ],
  ]),
  ...release('mo_births', 'Missouri_Birth_Index_-_2022', '2023-09-29', [
    [
      'Reclaim_The_Records_-_Missouri_Birth_Index_-_2022_Provisional_Data.csv',
      2756781,
      '0b85d566d6634d35f707718e83e88c4f',
      'mo_birth_recent',
      2022,
    ],
  ]),
  ...release('hi_marriages', 'reclaim-the-records-hawaii-marriage-index-1909-2023', '2023-03-29', [
    [
      'Reclaim_The_Records_-_Hawaii_marriage_index_bride_2012-2023.csv',
      11131203,
      '518121e4faeb50266f914a83ea12e9ad',
      'hi_bride',
      2012,
    ],
    [
      'Reclaim_The_Records_-_Hawaii_marriage_index_groom_2012-2023.csv',
      11117821,
      '8459fdded3edd68f19df9d11d34e9366',
      'hi_groom',
      2012,
    ],
  ]),
  ...release('oh_births', 'reclaim-the-records-ohio-birth-index-1908-2020', '2023-03-24', [
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1931-1935.csv',
      32627928,
      'e1883f171295f88f25caf327c0ef329f',
      'oh',
      1931,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1936-1940.csv',
      35391740,
      '8d8416e08788488874b0bac03c800ab9',
      'oh',
      1936,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1941-1945.csv',
      43624854,
      '810542e94941459aa52df68e6e1477ad',
      'oh',
      1941,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1946-1950.csv',
      59219624,
      'a304ea777a391421e294353975e1957a',
      'oh',
      1946,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1951-1954.csv',
      53260024,
      'c5e71bd82048ce01fe5695bd97c9d03b',
      'oh',
      1951,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1955-1957.csv',
      44368903,
      '4fb269700e09e8cce14a1cef8642d15d',
      'oh',
      1955,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1958-1960.csv',
      44007249,
      '7740efffb557ffc2a39d42c768dd87b4',
      'oh',
      1958,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1961-1964.csv',
      54585226,
      '7e7fbed245e518184d686f872da0d623',
      'oh',
      1961,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1965-1967.csv',
      35801653,
      '7ffe8641ae223107dd169586dca53a21',
      'oh',
      1965,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1968-1970.csv',
      36176526,
      'b2930df047aed4a9a08f8c92fdf22247',
      'oh',
      1968,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1971-1975.csv',
      52939566,
      'e1ce4109b804adb818755b8f2304f312',
      'oh',
      1971,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1976-1980.csv',
      51721132,
      'fe1b34781c36618ef2762a4dc48d9bcd',
      'oh',
      1976,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1981-1985.csv',
      51865216,
      'b441a391969ada62f6f7b3256ed339f4',
      'oh',
      1981,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1986-1990.csv',
      52128480,
      'c18212847bcc52ef6b1c113a63529480',
      'oh',
      1986,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1991-1995.csv',
      51375713,
      'a4bbb715b13c1408696835c0cf6832b5',
      'oh',
      1991,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_1996-2000.csv',
      49209353,
      '80215655b32360418e5b616c726cafb8',
      'oh',
      1996,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_2001-2005.csv',
      48142019,
      '5392bc1186055be6491753d503cd13e4',
      'oh',
      2001,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_2006-2010.csv',
      47593981,
      '468647df117e9d927c297603d260bef5',
      'oh',
      2006,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_2011-2015.csv',
      44920734,
      'fd7aa5348e67e529e535432c08eac774',
      'oh',
      2011,
    ],
    [
      'Reclaim_The_Records_-_Ohio_Birth_index_2016-2020-06-25.csv',
      38877368,
      'a295d1680768e994f24b85c2355e3c53',
      'oh',
      2016,
    ],
  ]),
];

/** Choose the full releases for local opt-out or the files eligible for each source's cutoff. */
export function selectMirrorFiles(
  cutoffFor?: number | ((sourceId: string) => number | undefined),
): MirrorFile[] {
  return [
    ...mirrorFiles,
    ...supplementaryFiles.filter(({ source, startYear }) => {
      const cutoff = typeof cutoffFor === 'function' ? cutoffFor(source) : cutoffFor;
      return cutoff === undefined || (startYear !== undefined && startYear < cutoff);
    }),
  ];
}

/** Static discovery descriptors. Readiness and the snapshot date come from the volume. */
export const mirrorSources: SourceDescriptor[] = [
  {
    id: 'va_birls',
    kind: 'death',
    country: ['US'],
    year_to: 2023,
    publisher: 'U.S. Department of Veterans Affairs; Reclaim the Records',
    url: 'https://archive.org/details/BIRLS_database',
    filters: [
      'first_name',
      'last_name',
      'year_from',
      'year_to',
      'birth_year_from',
      'birth_year_to',
    ],
    access: 'mirror',
    description: 'Veteran death and military service index.',
  },
  {
    id: 'ny_deaths_pre1957',
    kind: 'death',
    country: ['US'],
    year_from: 1880,
    year_to: 1956,
    publisher: 'New York State Department of Health; Reclaim the Records',
    url: 'https://archive.org/details/reclaim-the-records-new-york-state-death-index-1880-1971',
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    access: 'mirror',
    description: 'New York State death index through 1956.',
  },
  {
    id: 'nj_deaths',
    kind: 'death',
    country: ['US'],
    year_from: 2001,
    year_to: 2017,
    publisher: 'New Jersey Department of Health; Reclaim the Records',
    url: 'https://archive.org/details/newjerseydeathindex_2001-2006_data_csv',
    filters: [
      'first_name',
      'last_name',
      'year_from',
      'year_to',
      'birth_year_from',
      'birth_year_to',
      'place',
    ],
    access: 'mirror',
    description: 'New Jersey death index. Place means death state.',
  },
  {
    id: 'mn_deaths',
    kind: 'death',
    country: ['US'],
    year_from: 2011,
    year_to: 2020,
    publisher: 'Minnesota Department of Health; Reclaim the Records',
    url: 'https://archive.org/details/reclaim-the-records-minnesota-death-file-2011-2020',
    filters: [
      'first_name',
      'last_name',
      'year_from',
      'year_to',
      'birth_year_from',
      'birth_year_to',
      'place',
    ],
    access: 'mirror',
    description:
      'Minnesota death index with maiden name, aliases, occupation, residence, cemetery, parents (for decedents born at least 85 years ago under the default privacy policy) and widowed spouse. last_name matches both decedent surname and maiden name. The 2020 release is year-to-date. Place means death city, county, state or country.',
  },
  {
    id: 'hi_deaths',
    kind: 'death',
    country: ['US'],
    year_from: 1909,
    year_to: 2023,
    publisher: 'Hawaii Department of Health; Reclaim the Records',
    url: 'https://archive.org/details/reclaim-the-records-hawaii-death-index-1909-2023',
    filters: ['first_name', 'last_name', 'year_from', 'year_to'],
    access: 'mirror',
    description: 'Hawaii death index. Dates have year precision.',
  },
  {
    id: 'ne_deaths',
    kind: 'death',
    country: ['US'],
    year_from: 1956,
    year_to: 1968,
    publisher: 'Nebraska Department of Health and Human Services; Reclaim the Records',
    url: 'https://archive.org/details/NE_Death_Index_-_1956-1968_-_CSV_file',
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    access: 'mirror',
    description: 'Nebraska death index. Place means death county.',
  },
  {
    id: 'vt_deaths',
    kind: 'death',
    country: ['US'],
    year_from: 2008,
    year_to: 2020,
    publisher: 'Vermont Department of Health; Reclaim the Records',
    url: 'https://archive.org/details/reclaim-the-records-vermont-death-index-2008-2020',
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    access: 'mirror',
    description:
      'Vermont death index, including father’s surname in details.father_surname. Place means death town.',
  },
  {
    id: 'oh_births',
    kind: 'birth',
    country: ['US'],
    year_from: 1908,
    year_to: 2020,
    publisher: 'Ohio Department of Health; Reclaim the Records',
    url: 'https://archive.org/details/reclaim-the-records-ohio-birth-index-1908-2020',
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    access: 'mirror',
    description: 'Ohio birth index. Place means birth city.',
  },
  {
    id: 'mo_births',
    kind: 'birth',
    country: ['US'],
    year_from: 1910,
    year_to: 2022,
    publisher: 'Missouri Department of Health and Senior Services; Reclaim the Records',
    url: 'https://archive.org/details/Missouri_Birth_Index_-_1910-1919',
    filters: ['first_name', 'last_name', 'year_from', 'year_to'],
    access: 'mirror',
    description:
      'Missouri birth index releases. Early registration was incomplete and the 2022 release is provisional.',
  },
  {
    id: 'sd_births',
    kind: 'birth',
    country: ['US'],
    year_to: 1919,
    publisher: 'South Dakota Department of Health; Reclaim the Records',
    url: 'https://archive.org/details/reclaim-the-records-south-dakota-birth-index-to-1919',
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    access: 'mirror',
    description: 'South Dakota birth index. Place means birth city or county.',
  },
  {
    id: 'hi_marriages',
    kind: 'marriage',
    country: ['US'],
    year_from: 1909,
    year_to: 2023,
    publisher: 'Hawaii Department of Health; Reclaim the Records',
    url: 'https://archive.org/details/reclaim-the-records-hawaii-marriage-index-1909-2023',
    filters: ['first_name', 'last_name', 'year_from', 'year_to'],
    access: 'mirror',
    description: 'Independent bride and groom index entries. Dates have year precision.',
  },
  {
    id: 'mo_deaths',
    kind: 'death',
    country: ['US'],
    year_from: 1968,
    year_to: 2022,
    publisher: 'Missouri Department of Health and Senior Services; Reclaim the Records',
    url: 'https://archive.org/details/Missouri_Death_Index_-_1968-1969',
    filters: ['first_name', 'last_name', 'year_from', 'year_to'],
    access: 'mirror',
    description: 'Missouri death index. The 2022 release is provisional.',
  },
  {
    id: 'se_deaths',
    kind: 'death',
    country: ['SE'],
    year_from: 1600,
    year_to: 1951,
    publisher: 'Swedish National Archives (Riksarkivet)',
    url: 'https://sok.riksarkivet.se/dodregister',
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    place_filter: 'the parish, the home place or the county (Åhus, Brunflo, Skåne, Jämtland)',
    access: 'mirror',
    description:
      'Deaths and burials from parish registers in Skåne, Blekinge, Jämtland, Västernorrland, Gotland and part of Halland. Entries give the age, cause of death, occupation and home place where recorded, often a parent or spouse, and the archive volume, with a link to its scan for most. A name matches the recorded and the standardized spelling, so Persson finds Pehrsson. An entry without a surname, as for most children, is found under the relative’s surname, and one that names only a relative under that name.',
  },
  {
    id: 'se_seafarers',
    kind: 'seafarer register',
    country: ['SE'],
    year_from: 1739,
    year_to: 1950,
    publisher: 'Swedish National Archives (Riksarkivet)',
    url: 'https://sok.riksarkivet.se/sjomanshus',
    filters: [
      'first_name',
      'last_name',
      'year_from',
      'year_to',
      'birth_year_from',
      'birth_year_to',
      'place',
      'ship',
    ],
    place_filter: 'the home or birth parish or place (Visby, Slite, Gamlakarleby)',
    access: 'mirror',
    description:
      'Seafarers from the registers of Swedish seamen’s houses, among them Härnösand, Visby, Västervik, Söderhamn, Gävle and Hudiksvall. Enrolments are listed first and can name the parents. Voyages follow, one entry each, with the position, ship, captain, destination and the dates of signing on and off. Many voyages give initials only (J.A. Andersson). Dates are the enrolment or signing on. The historical privacy policy leaves out entries that state no birth year and are undated or from the last 100 years.',
  },
  {
    id: 'se_soldiers',
    kind: 'military service',
    country: ['SE'],
    year_from: 1645,
    year_to: 1901,
    publisher: 'Swedish National Archives (Riksarkivet)',
    url: 'https://filer.riksarkivet.se/registerdata/F%C3%A4ltj%C3%A4gare/',
    filters: [
      'first_name',
      'last_name',
      'year_from',
      'year_to',
      'birth_year_from',
      'birth_year_to',
      'place',
    ],
    place_filter:
      'the farm, parish or province of the soldier’s post, or the birth parish or province (Oviken, Hammerdal, Jämtland)',
    access: 'mirror',
    description:
      'Soldiers of the Jämtland regiments, one entry for each period of service, with the company, position and how the service ended. Years are the start of service. Many soldiers served under a soldier name such as Skytt, and last_name matches it as well as the family name. Entries with the same soldier_id are the same man.',
  },
  {
    id: 'african_names',
    kind: 'slave ship register',
    // Where the ships were taken first, then where they had embarked people.
    country: [
      'SL',
      'CU',
      'BS',
      'JM',
      'NG',
      'BJ',
      'GN',
      'CM',
      'AO',
      'CG',
      'CD',
      'GA',
      'GH',
      'LR',
      'GW',
      'MZ',
      'TG',
      'GQ',
    ],
    year_from: 1819,
    year_to: 1845,
    publisher: 'SlaveVoyages',
    url: 'https://legacy.slavevoyages.org/resources/names-database',
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place', 'ship', 'voyage_id'],
    place_filter:
      'the recorded origin, or the port of embarkation or landing and its present-day country (Lucumi, Congo, Bonny, Freetown, Nigeria, Cuba)',
    access: 'mirror',
    description:
      'African Names database: 67,459 people freed from slave ships by naval courts in Freetown, Havana, the Bahamas and Jamaica. Entries give the African name, age, height, ship and ports, for about one in six an origin such as Lucumi Ayó, and the archive reference. People have one name, which first_name and last_name both search. Clerks wrote what they heard, so a name also matches spellings that sound like it (Kofi finds Cuffee and Cofí), listed after the exact ones. voyage_id lists everyone taken off one ship, without a name if you like. Years are the ship’s arrival.',
  },
  {
    id: 'nsw_estates',
    kind: 'probate',
    country: ['AU'],
    year_from: 1880,
    year_to: 1939,
    publisher: 'Museums of History NSW',
    url: 'https://data.nsw.gov.au/data/dataset/5d45437c-d07a-4977-95ab-e53fb86f02c1',
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    place_filter:
      'where the person lived, as recorded: a suburb, town or property, with the state or country when outside New South Wales (Marrickville, Wee Waa, Bendigo)',
    access: 'mirror',
    description:
      'Deceased estate files of New South Wales for deaths from 1880 to 1938, with the dates of death and of paying duty, the place, usually the occupation, and the item and reel to order. Early entries often give initials only (E F C), so search those by last_name. Deaths after 1923 are indexed almost only for surnames A to M. A name also matches the other spellings and names in the remarks.',
  },
  {
    id: 'nsw_convicts',
    kind: 'convict record',
    country: ['AU'],
    year_from: 1791,
    year_to: 1875,
    publisher: 'Museums of History NSW',
    url: 'https://data.nsw.gov.au/data/dataset/acdd01d0-d700-465c-a183-735c4f139ca0',
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place', 'ship'],
    place_filter:
      'the district of a ticket of leave, the bench that recommended a passport, or the place of birth or trial, often abbreviated (Parramatta, Cork, Lancs QS)',
    access: 'mirror',
    description:
      'Seven New South Wales convict indexes, one entry per document: tickets of leave, certificates of freedom, pardons, ticket of leave passports, exemptions from government labour, and bank accounts. Entries give the ship, year of arrival, document number, citation and remarks, which can name a spouse, the trial or a later document. A name also matches aliases. In pardons, CP is conditional, AP absolute and Col P colonial. A document without a date takes the year in its number. The 3,605 entries of 1810–1819 have neither, so a year filter leaves them out.',
  },
  deWw1Source,
  ...naraSources,
  irishSource,
  armySource,
  basqueSource,
  medelstadSource,
  vastraHaradSource,
  ostersundPrisonSource,
  ostersundHospitalSource,
  roWarDeadSource,
  ...capeColonySources,
  enslavedSource,
  usSsdiSource,
  nyDeathSource,
  ...warCardSources,
  ...finnishSources,
  ...archiveSources,
  usCensus1940Source,
];
