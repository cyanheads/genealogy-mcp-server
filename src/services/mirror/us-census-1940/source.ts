/**
 * @fileoverview 1940 US Census mirror descriptor, 49-state Parquet + NARA metadata manifests, traits, and store hook.
 * @module services/mirror/us-census-1940/source
 */
import type { RecordSource, SourceDescriptor } from '../../genealogy/records.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import {
  buildCensusQuery,
  censusWorkerPath,
  createCensusStore,
  createCensusSync,
  verifyCensusStore,
} from './census-store.js';

export type UsCensus1940MirrorFile = Omit<MirrorFile, 'layout'> & {
  readonly layout: 'us_census_1940' | 'us_census_1940_metadata';
};

/** Pinned Hugging Face commit SHA (`1940/people/` is byte-identical to tag `1940-as-read-2027-01-01`). */
export const CENSUS_HF_COMMIT = '434801100e6a77369f44a8c981a488fb9977cdd1';

const HF_PEOPLE_BASE = `https://huggingface.co/datasets/trans-co/us-census/resolve/${CENSUS_HF_COMMIT}/1940/people/`;
const HF_DATASET_PAGE = 'https://huggingface.co/datasets/trans-co/us-census';
const NARA_METADATA_BASE = 'https://nara-1940-census.s3.us-east-2.amazonaws.com/metadata/json/';
const NARA_METADATA_PAGE =
  'https://nara-1940-census.s3.us-east-2.amazonaws.com/?list-type=2&prefix=metadata/json/';

/**
 * Reviewed manifest for all 49 covered jurisdictions (48 states + DC):
 * `[state, parquetBytes, parquetSha256, naraJsonBytes, naraJsonMd5]`.
 * Totals: 5,318,872,240 bytes Parquet + 460,836,500 bytes NARA S3 district metadata JSON.
 */
const stateManifest = [
  [
    'al',
    103_954_842,
    '7c8ea14f514ce5ff1abf87eb29fea3b6d3b0edc91566ebf930dd6e7450b861eb',
    9_411_678,
    'bf05292067e81cdb863565936ea891fa',
  ],
  [
    'ar',
    72_656_948,
    '2150f6f16a4ca983a51dd9cdfa30349d565f91492ce827b4e5af5ad28e22db34',
    6_786_240,
    '2bce8412cda79e69b0e4c8f03314bdc1',
  ],
  [
    'az',
    20_009_008,
    '1663cb907d57f87dd320dea50f9d8cddd2472c8c256f2603effdda0b2b5ea460',
    1_925_655,
    '24758f8397a0cbb8b9c06d8651121e96',
  ],
  [
    'ca',
    319_849_983,
    '21d3869e21152d73b78ed47a939ca494ac410de952f855c91b2f00a25a68ec79',
    24_525_345,
    '00e69eee34ae8529afc510c87972f9d2',
  ],
  [
    'co',
    47_893_602,
    'c0f4e5466797b533f9a921d16de43631720c4d4ee58db673de807ce12d8143ed',
    4_514_655,
    '6fa38dad20b1fe14ba1d721087157542',
  ],
  [
    'ct',
    73_436_799,
    '3dfa17b4c99257e52c218c6094592025f40f20fa0da7068176a5c0c85cae631c',
    5_918_422,
    'b8180ed2fc11a5124b9979c157c08ba3',
  ],
  [
    'dc',
    31_964_481,
    '39088445aa64c8a432e06599781e47f95c191c8026e7db429d33dbe6de6b12eb',
    2_496_238,
    '59751d24b7e2ba95bd82f764e80096cb',
  ],
  [
    'de',
    9_558_721,
    '7ed9c87f2d309e189148e088a34445e29113a7df5e859978f2723446b36175b6',
    941_349,
    '66019169f95efc576080060a1298a8c6',
  ],
  [
    'fl',
    81_482_832,
    '87b394c1963a15d169ddad2cca883463a0e45120a262fc2afd9486a727717790',
    6_843_583,
    'a8678c751c980d2485bc7eef5014aea7',
  ],
  [
    'ga',
    117_808_662,
    'f769768353c6f389bd17ca0fe87135eb588a98af5d5db1477ea11b81c223cad2',
    10_598_524,
    'c1c69dc01b82aac35ab9b799052056db',
  ],
  [
    'ia',
    100_751_405,
    '39b83aca6b7683517f710e1e6f86273218fcb308ca130854b17eef0cc049503e',
    9_179_918,
    'f782cf4e8dbc62877c14ad180895d7f7',
  ],
  [
    'id',
    21_693_759,
    '5216542779cc5c5db56a01d9dabd9558394169a1dff8d0dddcf224782079a4f7',
    2_255_280,
    '8c1aef4bbd3845ea24fd3d555ff5faae',
  ],
  [
    'il',
    326_951_534,
    '899a59efbcc3c829d8b31d69fe37b71794b769c73d22d0b2d7b3abb0056ac4f8',
    26_479_678,
    '51967190edcce8c9a068ff6529443e4c',
  ],
  [
    'in',
    135_080_602,
    'fc0ba4b8daa1027cb70a924cf69ad80bdbb1ebf6bdd103610ac5abcf9d913bc1',
    11_527_228,
    '20d47f0a3faa7c661a628c941cc2e431',
  ],
  [
    'ks',
    71_750_244,
    'f25728c827474e29ea585070674a7febd25c8809950076bec634257358c4a361',
    6_861_922,
    '05fb253b61269ebb072e30b6a2b76075',
  ],
  [
    'ky',
    101_769_247,
    'd015f71ef832128779d0e3098527e56bdf8d6a07d96ad7bfd18536a1a8159e72',
    9_454_674,
    '629a2e964ee75f62d92cebf4a71004bc',
  ],
  [
    'la',
    89_934_583,
    '7c966523ea122124344f68504d64b1385a19afe8c9d2da060404eb01456ba6ea',
    7_656_896,
    'd6ccdd5e674cb1896dfd722d3ac39d50',
  ],
  [
    'ma',
    178_511_423,
    'dd90409f8aea5e452f678944e0e4f33cb82314f35f9a1b4c10ecbe063c486f61',
    15_046_747,
    '2d9685cafa3d047401c89771b90c0cb5',
  ],
  [
    'md',
    74_135_713,
    '3ba9d06a215cde3a7a3478b17a1fa9524a696f79a28f535f18b3ef26e3bfcbfe',
    6_499_870,
    '856831967b02fdc8f310262edfda6e89',
  ],
  [
    'me',
    34_717_932,
    '7624d6536baff843772ac68a3457d70b4275bf7b48b76a8e3713be4f3bcced6b',
    3_399_116,
    '23b6c6a827c522edbf1e43e0dd9272d2',
  ],
  [
    'mi',
    217_051_749,
    '0dd19c1289fe35b6db93d9a737c5fd13ffb59261646b0f8e0eebf4cfa7dc2294',
    17_705_445,
    'fb6fdd40d09edcd09adbaacb1e895b8a',
  ],
  [
    'mn',
    111_438_942,
    'c1a990bcc0bcef8a037deb5fd4ea04da10ed6815d2d7b82020f81aa1f5c301f8',
    10_544_938,
    '0cf2d552a2819e9193bad8cf159c5f08',
  ],
  [
    'mo',
    152_308_946,
    '57f9042f1c1ca817725c2d7971ead1ee68b3d759e85fa78e53240c130ca4df2a',
    13_439_324,
    '022ae9eadcb9e8769b9b1007052e8056',
  ],
  [
    'ms',
    80_548_626,
    '713805947207600d37e869e9b41648ba8a30cd9add233a0a70384dd994c35a7f',
    7_051_743,
    '2be6192ad92e4f8fc8066cdeba3458b6',
  ],
  [
    'mt',
    23_445_263,
    'a235c3e612a87b2511ddf193d1e95dc60bf9b9ecb5a51676d12c471a881ac4c5',
    2_878_394,
    '0c55a5bb760209830733519cfebc86f9',
  ],
  [
    'nc',
    132_804_474,
    '440185507ad056f5a17185e63f9b99a7dfa006760c0d09b48dd96b4ed1a1bb26',
    11_619_809,
    '2d94a938b036fb8eb734a89bcf1fd1be',
  ],
  [
    'nd',
    24_351_621,
    'cda6ecfe7c85b8836a1e2860005f425bb952607c2c726cd165e7bdb16315f2f1',
    3_172_311,
    '895646181d85fecc7d5404a1fd66cc59',
  ],
  [
    'ne',
    53_122_052,
    '1d888e019def885f9384463a8d53a3badcde5b3451306d156483d28071159de9',
    5_082_797,
    '1d9c316e9796152e303fd38d1eaae855',
  ],
  [
    'nh',
    18_255_501,
    'd2f943ba4a635d51caeb0e0f9b73f3160271bceebe9e1c206f120645c4096f19',
    1_819_843,
    '3553faca4cdb74f5212b48fd7458e079',
  ],
  [
    'nj',
    175_757_898,
    'b92a5378fa6568761beb1d6720e9706ef0db71c5636cf22971ca216cc9f7b3ec',
    14_212_208,
    'f79dd1394f027f997a2c34cc172e3150',
  ],
  [
    'nm',
    21_310_740,
    'dea211001e94f3d6054a76d5fb23c958764f4287bbe492176dc7968d4451dcc2',
    2_147_880,
    '4fc80218c6e30bad7e4fb1ce01d539da',
  ],
  [
    'nv',
    4_335_485,
    '1c49d786e28b521a2099053c66a91a522585f29228aa3984174b0a2803b3e4d8',
    445_919,
    '4f01d7494d40392e5b1d1f184d1355d9',
  ],
  [
    'ny',
    560_258_192,
    'f240867291789ea5aaae6339083c6da3fd4dc08b9db8a455b0730d71bcea26f4',
    47_734_007,
    '9e7ee217390befcbe538785b54c13c0a',
  ],
  [
    'oh',
    280_249_903,
    '9b6d518d379c91cf86397ffc0e6b51064754d05a47271026f3c29f487af0bf31',
    23_330_731,
    'b1d52fb0b4eed11d619345452e78a480',
  ],
  [
    'ok',
    93_892_904,
    'aa46f6bef282277682897fce3e5e96446b30a5962860e93453fc12efef54058b',
    8_119_329,
    '99646a454dca74463248402ad95012ad',
  ],
  [
    'or',
    49_366_145,
    '73de56b82ac3d0434adf521cd27e4d04f0777862433a92ae1d761529f7742aa0',
    4_564_732,
    'f77a3e86ee04911f65fd4cd38483c873',
  ],
  [
    'pa',
    390_524_050,
    '5bdacbd5036300de04baca639ae781f4dcdb45cf357693c023209731ed57429f',
    34_136_317,
    'e11f639cba4af800a69427b224c8d3a0',
  ],
  [
    'ri',
    30_101_599,
    '4a3dba8db09d79bab793b731354325cf95f01b40c1e3a23b17c68d4e8482c136',
    2_476_206,
    '80a354403fcc02017c08933dfd3fcb50',
  ],
  [
    'sc',
    68_922_684,
    'e12d6681516d3c667844d8994922c67be70241a07aeb455b7310b3270a55691f',
    6_304_871,
    '1bf185c26f3fc8b53e7c0fa3b612df2d',
  ],
  [
    'sd',
    24_490_379,
    'cfcaa0621470b3d4d9267084af9ee8f931834a38befb83b4d7a399b4b2496507',
    3_186_170,
    'c799beab26bea0634c301fcd663df228',
  ],
  [
    'tn',
    111_705_475,
    'c28dbf65f8050d6114cbe733c8f6df03b2bae7ab698f61260ab699877a27927a',
    9_777_513,
    'd0ec3928c17192991ea18adb3c5a31fc',
  ],
  [
    'tx',
    260_148_646,
    'f4b859c6079688ed716b6d3d09dc46b9d10bf6ea8bd7b3e214c2d07199f0ad74',
    21_364_581,
    '6d5ceebcef3069de05abd2bbebdc317d',
  ],
  [
    'ut',
    22_031_528,
    'd59699e5ee730418ccb8cddc96047ba088b59fd361cf46c79274f386dca4afd7',
    2_169_257,
    '23f0fec3814c50291f0d4e807a54a937',
  ],
  [
    'va',
    104_146_305,
    '772e7785547bf2d3781000f42c3cfe778ae9fee927d977d0cbb32f9da9e0d238',
    9_134_736,
    'a27609586e3e08421803aa8ca453743d',
  ],
  [
    'vt',
    12_646_799,
    '459d1921d2d86c2c35be5328f8131a3fde3ba64115baf2011812b352866e6e98',
    1_362_010,
    '6f27b5532c1b55aa35ee9e86b6e402a9',
  ],
  [
    'wa',
    77_704_509,
    '1f097bf414d2c9efeeb390d16b057cf2a2dd40f412caaa2818174c50e7944d89',
    6_861_176,
    'ec4410216ef8e89b9b79be475cbdb9cc',
  ],
  [
    'wi',
    122_606_104,
    'c021303a71453b2e3f1a87d40aecf1cc8048606c67a744951647257ebebdb2a5',
    10_680_585,
    'fa1c71640b077ff31026553930a63159',
  ],
  [
    'wv',
    72_023_428,
    'c8d203a1673426224f639e2e3e42a9fb98bddf372701abb9f03ece0b9a7d77d3',
    6_130_536,
    'ba93be18763d77250341ac1fb362df0c',
  ],
  [
    'wy',
    9_409_973,
    '972347c02e53d5d71e77438b839bd59f1b4ccb73518b91e338d2a595bf070361',
    1_060_114,
    '21c21abd36edb5828102af86024a1cca',
  ],
] as const satisfies ReadonlyArray<readonly [string, number, string, number, string]>;

/** All 49 Hugging Face ZSTD Parquet files (`al.parquet` through `wy.parquet`, 5.32 GB). */
export const usCensus1940Files: readonly UsCensus1940MirrorFile[] = stateManifest.map(
  ([state, bytes, sha256]) => ({
    source: 'us_census_1940',
    item: HF_PEOPLE_BASE,
    page: HF_DATASET_PAGE,
    name: `${state}.parquet`,
    date: '2027-01-02',
    bytes,
    sha256,
    layout: 'us_census_1940',
  }),
);

/** All 49 National Archives S3 enumeration-district metadata JSON files (`al.json` through `wy.json`, 460.8 MB). */
export const usCensus1940AuxiliaryFiles: readonly UsCensus1940MirrorFile[] = stateManifest.map(
  ([state, , , bytes, md5]) => ({
    source: 'us_census_1940',
    item: NARA_METADATA_BASE,
    page: NARA_METADATA_PAGE,
    name: `${state}.json`,
    date: '2021-03-17',
    bytes,
    md5,
    layout: 'us_census_1940_metadata',
  }),
);

/** Static source descriptor for the 1940 United States Federal Census (machine handwriting readings). */
export const usCensus1940Source: SourceDescriptor = {
  id: 'us_census_1940',
  kind: 'census',
  country: ['US'],
  year_from: 1940,
  year_to: 1940,
  searchable_year_from: 1940,
  searchable_year_to: 1940,
  as_of: '2027-01-02',
  count_date: '2027-01-02',
  source_rows: 134_200_000,
  publisher:
    'Transcription Collective (open 1940 US Census handwriting readings, CC BY 4.0); U.S. National Archives (NARA T627 scans and district metadata)',
  url: HF_DATASET_PAGE,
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
    'state name or USPS code, county, town, township, ward, or enumeration district description (e.g. Kent County, Delaware; Dover, DE; Willow Grove, Delaware; District of Columbia). Covers the 48 states and DC only (Alaska, Hawaii, Puerto Rico, and territories are not read)',
  access: 'mirror',
  description:
    '1940 United States Federal Census population schedules across the 48 states and District of Columbia (134.2 million lines across 3,707,790 pages; Alaska, Hawaii, Puerto Rico, and territories are not read; CC BY 4.0 readings paired with NARA T627 scans and district descriptions). Readings are produced by handwriting OCR and are unchecked by humans (publisher measured 89–92% letter-perfect name agreement against another AI model); verify each match against details.scan_url. Returns the matched person, name_as_read, surname_inferred when carried down from an earlier line, name_conf (natural log, 0 surest), age and estimated_birth_year, birthplace, 1935 residence, occupation, industry, sex, race (from race_repaired, which repairs Japanese/Chinese/Filipino at >=90% confidence with household clues but still undercounts small groups and does not repair Indigenous communities), marital_status, enumeration district description, and visible household members in line order (institutional or group-quarters rosters over 40 visible lines list only the members on the matched person’s scan page, with details.household_visible_total and details.household_page_only). Under the default historical privacy policy, lines under the 100-year birth cutoff, with age over 110, low age confidence (age_conf < -1.0), on column-shifted pages, or matching infant-fraction heuristics are withheld and counted only in withheld_household_members.',
};

/** Provider traits registered in `mirror-provider.ts`. */
export const usCensus1940Traits: Pick<RecordSource, 'pageLimit'> & Partial<RecordSource> = {
  pageLimit: 600,
  group: 'census',
  window: 'lifetime',
  historical: false,
};

/** Store, sync, verification, query, and notice hook registered for `us_census_1940` in `register-sources.ts`. */
export const usCensus1940Hook: SourceStoreHook = {
  auxiliaryFiles: () => usCensus1940AuxiliaryFiles,
  createStore: createCensusStore,
  createSync: ({ files, auxiliaryFiles, store, cutoff }) =>
    createCensusSync(files, auxiliaryFiles, store, cutoff),
  verifyStore: verifyCensusStore,
  buildQuery: buildCensusQuery,
  workerPath: censusWorkerPath,
  extraNotices: (_input, records) => {
    if (records.length === 0) return [];
    const notices = [
      'Machine handwriting readings from trans-co/us-census (CC BY 4.0) are unchecked by humans (publisher measured 89–92% letter-perfect name agreement against another AI model); verify each match against details.scan_url.',
    ];
    if (records.some((record) => record.details.household_page_only === true)) {
      notices.push(
        'Institutional or group-quarters schedules with more than 40 visible lines list only household members on the matched person’s scan page (details.household_visible_total gives the full visible count).',
      );
    }
    return notices;
  },
};
