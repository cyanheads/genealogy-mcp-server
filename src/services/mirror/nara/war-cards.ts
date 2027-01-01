/**
 * @fileoverview Raw NARA punch cards for wartime detention. Keep physical ordinals even on rejected cards.
 * @module services/mirror/nara/war-cards
 */
import type { SourceDescriptor } from '../../genealogy/records.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import { checkedBytes } from '../mirror-sync.js';
import { rawCards } from './fixed-records.js';

const filters = ['first_name', 'last_name', 'year_from', 'year_to', 'place'];
const publisher = 'U.S. National Archives (NARA)';
const pow: SourceDescriptor = {
  id: 'us_ww2_pows',
  country: ['US'],
  kind: 'prisoner of war',
  access: 'mirror',
  publisher,
  year_from: 1941,
  year_to: 1946,
  source_rows: 143374,
  count_date: '2027-01-01',
  url: 'https://catalog.archives.gov/id/1263907',
  filters,
  place_filter: 'home state, capture area or theater, and detaining power',
  description:
    'World War II prisoner of war and internee cards, including civilians. Search by original report year. Reports do not establish dates of capture or release. With historical privacy, only cards recording death (status 4 or 5) are searchable.',
};
const wra: SourceDescriptor = {
  id: 'us_wra_internees',
  country: ['US'],
  kind: 'internment register',
  access: 'mirror',
  publisher,
  year_from: 1942,
  year_to: 1946,
  source_rows: 109378,
  count_date: '2027-01-01',
  searchable_year_from: 1942,
  searchable_year_to: 1946,
  url: 'https://catalog.archives.gov/id/1264228',
  filters: [...filters, 'birth_year_from', 'birth_year_to'],
  place_filter: 'previous state and county, birthplace, assembly center and relocation center',
  description:
    'War Relocation Authority Form 26 cards for Japanese Americans incarcerated during World War II. Years apply to the collection as a whole. With historical privacy a reliable birth more than 100 years ago is required. Unmapped codes are preserved.',
};

/** Each file has its own layout, date semantics and privacy policy. */
export const warCardSources = [pow, wra];
const base = 'https://catalog.archives.gov/medialz/electronic-records/';
/** The manifest’s WRA row count includes tape commands and blank cards. */
export const warCardFiles: MirrorFile[] = [
  {
    source: pow.id,
    item: `${base}rg-389/wwiipow/POW.MERGED2.txt`,
    page: pow.url,
    name: 'POW.MERGED2.txt',
    bytes: 11756668,
    md5: '4c954052b33adb15e52c4ee9df333889',
    date: '2021-10-14',
    layout: 'nara_pow',
  },
  {
    source: wra.id,
    item: `${base}rg-210/wra/RG210.JAPAN.WRA26.txt`,
    page: wra.url,
    name: 'RG210.JAPAN.WRA26.txt',
    bytes: 8970800,
    md5: '5fb87a87f4110059e72b6b470b238afe',
    date: '2019-05-31',
    layout: 'nara_wra',
  },
];

/** Load the codebooks only for ingestion. */
export const warCardHooks = new Map<string, SourceStoreHook>([
  [
    pow.id,
    {
      async *readFileRows(file, chunks, { signal, cutoff }) {
        const { projectPow } = await import('./pow.js');
        for await (const card of rawCards(checkedBytes(file, chunks), 80, file.name, signal))
          yield projectPow(card, cutoff);
      },
    },
  ],
  [
    wra.id,
    {
      async *readFileRows(file, chunks, { signal, cutoff }) {
        const { projectWra } = await import('./wra.js');
        for await (const card of rawCards(checkedBytes(file, chunks), 80, file.name, signal))
          yield projectWra(card, cutoff);
      },
      extraNotices: () => [
        'Year filters check overlap with the 1942–1946 collection. The cards give no individual internment date.',
      ],
    },
  ],
]);
