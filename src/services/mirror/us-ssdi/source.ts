/**
 * @fileoverview US Social Security Death Index (SSDI) mirror descriptor, files, traits, and store hook.
 * @module services/mirror/us-ssdi/source
 */
import type { RecordSource, SourceDescriptor } from '../../genealogy/records.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import {
  buildSsdiQuery,
  createSsdiStore,
  createSsdiSync,
  ssdiWorkerPath,
  verifySsdiStore,
} from './ssdi-store.js';

export type UsSsdiMirrorFile = Omit<MirrorFile, 'layout'> & { readonly layout: 'us_ssdi' };

/**
 * Reviewed Internet Archive release: SSA Death Master File of 31 May 2013 (`DeathMasterFile`).
 * Three single-member deflated ZIPs (`1,678,973,990` bytes zipped, `87,735,016` fixed-width rows).
 */
export const usSsdiFiles = [
  {
    source: 'us_ssdi',
    item: 'DeathMasterFile',
    name: 'Death Master File 31 May 2013 ssdm1.zip',
    date: '2013-05-31',
    bytes: 559_932_513,
    md5: 'b3eb4a1f67aef4134edab3be4f3cdc2b',
    layout: 'us_ssdi',
    members: ['ssdm1'],
  },
  {
    source: 'us_ssdi',
    item: 'DeathMasterFile',
    name: 'Death Master File 31 May 2013 ssdm2.zip',
    date: '2013-05-31',
    bytes: 555_695_951,
    md5: 'ac1c3d04af2431266a7111de8bddd194',
    layout: 'us_ssdi',
    members: ['ssdm2'],
  },
  {
    source: 'us_ssdi',
    item: 'DeathMasterFile',
    name: 'Death Master File 31 May 2013 ssdm3.zip',
    date: '2013-05-31',
    bytes: 563_345_526,
    md5: 'fe8115d3e946f5374d8d7a8d5089d24b',
    layout: 'us_ssdi',
    members: ['ssdm3'],
  },
] as const satisfies readonly UsSsdiMirrorFile[];

/** Static source descriptor for the U.S. Social Security Death Index (May 2013 snapshot). */
export const usSsdiSource: SourceDescriptor = {
  id: 'us_ssdi',
  kind: 'death',
  country: ['US'],
  year_to: 2013,
  as_of: '2013-05-31',
  source_rows: 87_735_016,
  publisher: 'U.S. Social Security Administration (Death Master File, via Internet Archive)',
  url: 'https://archive.org/details/DeathMasterFile',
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
    'the SSN issuing_state derived from the pre-June-25-2011 3-digit area prefix: a U.S. state or two-letter code, District of Columbia, Puerto Rico, Virgin Islands, Pacific Territories, Railroad Retirement Board, or Enumeration at Entry (e.g. New Hampshire, NH, California, Railroad Retirement Board)',
  access: 'mirror',
  description:
    'U.S. Social Security Death Index (Death Master File as of 31 May 2013; 87,735,016 deaths, mostly 1960s through May 2013). Returns names, birth and death dates (preserving month-only or year-only partial dates), verification proof code (V verified, P proven by death certificate), and issuing_state derived from the pre-June-25-2011 SSA area prefix; Social Security Numbers are discarded in memory and never stored or returned. issuing_state is omitted for unassigned/randomized prefixes and for decedents born on or after 2011-06-25; 2011–2013 deaths of adults whose SSNs were first issued on or after June 25, 2011 can carry randomized area numbers.',
};

/** Provider traits registered in `mirror-provider.ts`. */
export const usSsdiTraits: Pick<RecordSource, 'pageLimit'> & Partial<RecordSource> = {
  pageLimit: 1200,
  group: 'death',
  window: 'death',
  historical: false,
};

/** Store, sync, query, and notice hook registered for `us_ssdi` in `register-sources.ts`. */
export const usSsdiHook: SourceStoreHook = {
  createStore: createSsdiStore,
  createSync: ({ files }) => createSsdiSync(files),
  verifyStore: verifySsdiStore,
  buildQuery: buildSsdiQuery,
  workerPath: ssdiWorkerPath,
  extraNotices: (input, records) =>
    (input.place !== undefined ||
      records.some(
        (record) =>
          (record.event_date?.year ?? 0) >= 2011 &&
          typeof record.details.issuing_state === 'string',
      )) &&
    (input.year_to ?? 2013) >= 2011
      ? [
          'SSNs issued on or after 25 June 2011 use randomized area numbers; 2011–2013 deaths of adults with newly issued SSNs can carry non-geographic issuing_state values.',
        ]
      : [],
};
