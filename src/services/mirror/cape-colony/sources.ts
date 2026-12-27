/**
 * @fileoverview Source descriptors, archive files, traits, hooks, and place rules for the seven Cape Colony CHDR sources.
 * @module services/mirror/cape-colony/sources
 */
import type { RecordSource, SourceDescriptor } from '../../genealogy/records.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import {
  type CapeColonyLayout,
  capeColonyArchive,
  capeColonyDoi,
  capeColonyLayoutSignatures,
  capeColonyMembers,
  capeColonyRegion,
  capeColonyRunawaysDoi,
} from './fields.js';
import { emancipationExtraNotices, readVoortrekkerMarriagesRows } from './readers.js';

export type CapeColonyMirrorFile = Omit<MirrorFile, 'layout'> & { layout: CapeColonyLayout };
export type CapeColonyTraits = Pick<RecordSource, 'pageLimit'> & Partial<RecordSource>;

const capeFile = (source: CapeColonyLayout): CapeColonyMirrorFile => ({
  source,
  item: capeColonyArchive.item,
  page: capeColonyArchive.page,
  name: capeColonyArchive.name,
  date: capeColonyArchive.date,
  bytes: capeColonyArchive.bytes,
  md5: capeColonyArchive.md5,
  layout: source,
  members: [capeColonyMembers[source]],
});

/** Reviewed v1.2 Zenodo archive file entries for all seven Cape Colony CHDR sources. */
export const capeColonyFiles: readonly CapeColonyMirrorFile[] = (
  Object.keys(capeColonyLayoutSignatures) as CapeColonyLayout[]
).map(capeFile);

/** Static discovery descriptors for all seven Cape Colony CHDR sources. */
export const capeColonySources: readonly SourceDescriptor[] = [
  {
    id: 'za_cape_opgaaf',
    kind: 'tax census',
    country: ['ZA'],
    year_from: 1660,
    year_to: 1844,
    publisher:
      'LEAP, Stellenbosch University; Western Cape Archives and Records Service (WCARS); Nationaal Archief',
    url: capeColonyArchive.page,
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    place_filter:
      'the district, sub-district, field cornetcy, or farm name (Stellenbosch, Albany, Swellendam, Rietfontein)',
    access: 'mirror',
    description: `Cape Colony annual opgaaf tax returns across ten districts (1660–1844; 296,127 named tax declarations out of 325,628 rows, including Swellendam surname/given_names returns; 29,501 unnamed rows omitted). Returns named household members, district, farm, folio references, and household counts in details.household. Name searches match first_name and last_name within the same person. Transcribed from WCARS series J and Nationaal Archief VOC 1.04.02 (CHDR v1.2, CC BY 4.0, doi:${capeColonyDoi}).`,
  },
  {
    id: 'za_cape_almanacs',
    kind: 'directory',
    country: ['ZA'],
    year_from: 1813,
    year_to: 1891,
    publisher:
      'LEAP, Stellenbosch University; National Library of South Africa; Western Cape Archives and Records Service (WCARS)',
    url: capeColonyArchive.page,
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    place_filter:
      'the street address, directory section, publication title, or town heading in notes (Strand Street, Cape Town, Grahamstown, Transvaal)',
    access: 'mirror',
    description: `Cape Colony almanac directories across 36 editions (1813–1891; 97,391 entries): African Court Calendar, Cape Advertiser, Cape Almanac, and 1881 Transvaal Almanac. Lists officials, merchants, residents, and firms with title, occupation, street address, section, and notes (often carrying town headings). Transcribed from copies at the National Library of South Africa and WCARS (CHDR v1.2, CC BY 4.0, doi:${capeColonyDoi}).`,
  },
  {
    id: 'za_cape_emancipation',
    kind: 'emancipation register',
    country: ['ZA'],
    year_from: 1834,
    year_to: 1834,
    publisher:
      'LEAP, Stellenbosch University; Western Cape Archives and Records Service (WCARS); UCL Legacies of British Slavery',
    url: capeColonyArchive.page,
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    place_filter:
      'the registration district, farm or town (place_a), wider locality (place_b), or recorded origin (Cape, Graaff-Reinet, Swellendam, Mozambique)',
    access: 'mirror',
    description: `1834 Cape Colony slave emancipation registers and compensation claims across eleven districts (36,417 records). Enslaved persons' recorded names are indexed in both first_name and last_name, and slaveholders are searchable by surname or full name (including enslaved given name paired with owner surname). Returns age, sex, occupation, origin, owner, district, places, valuation, and lbs_claim_number; claim_compensation is awarded per claim, not per person, and must not be summed across rows. From WCARS SO 6 & SO 20 and TNA T 71 via UCL Legacies of British Slavery (CHDR v1.2, CC BY 4.0, doi:${capeColonyDoi}).`,
  },
  {
    id: 'za_cape_voortrekkers',
    kind: 'emigration register',
    country: ['ZA'],
    year_from: 1834,
    year_to: 1851,
    publisher:
      'LEAP, Stellenbosch University; J.C. Visagie; Western Cape Archives and Records Service (WCARS)',
    url: capeColonyArchive.page,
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
      'the pre-trek ward or district, birth, baptism or death place, or trek destination (Graaff-Reinet, Swellendam, Somerset, Natal, Bloemfontein)',
    access: 'mirror',
    description: `Voortrekker register of 2,313 Great Trek family heads from J.C. Visagie's Voortrekkerstamouers 1835–1845, with genealogical number, birth, baptism, death, pre-trek ward and district, trek date, party, and destination. Event years reflect trek departures (mainly 1835–1845); trekkers were born from 1758 onward and can be filtered with birth_year_from and birth_year_to. Excel and out-of-range date anomalies stay in raw text only (CHDR v1.2, CC BY 4.0, doi:${capeColonyDoi}).`,
  },
  {
    id: 'za_cape_voortrekker_marriages',
    kind: 'marriage',
    country: ['ZA'],
    year_from: 1772,
    year_to: 1925,
    publisher:
      'LEAP, Stellenbosch University; J.C. Visagie; Western Cape Archives and Records Service (WCARS)',
    url: capeColonyArchive.page,
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    place_filter:
      'the marriage place, pre-trek ward or district, or spouse birth, baptism or death place (Cradock, Swellendam, Graaff-Reinet, Pietermaritzburg)',
    access: 'mirror',
    description: `2,978 marriages of Great Trek family heads from J.C. Visagie's Voortrekkerstamouers 1835–1845, each joined to its principal trekker via principal_chdr_id with marriage order, date, place, and spouse life details. Name searches match first_name and last_name within the same spouse or trekker. Valid years are bounded to 1740–1925; Excel and out-of-range anomalies stay in raw text only (CHDR v1.2, CC BY 4.0, doi:${capeColonyDoi}).`,
  },
  {
    id: 'za_cape_runaways',
    kind: 'runaway notice',
    country: ['ZA'],
    year_from: 1830,
    year_to: 1842,
    publisher:
      'LEAP, Stellenbosch University; Bergemann, Ekama & Fourie (Harvard Dataverse, doi:10.7910/DVN/R1IAFM); Stellenbosch University Library; National Library of South Africa',
    url: capeColonyArchive.page,
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    place_filter:
      'the location named in the advertisement, sightings, or recorded origin/ethnic descriptor (Stellenbosch, Cape Town, Koeberg, Swellendam, Mozambique)',
    access: 'mirror',
    description: `881 people named in Cape Colony runaway advertisements in De Zuid Afrikaan and the Cape of Good Hope Government Gazette (1830–1842). Recorded names (single names and epithets such as van de Kaap or of Mozambique) are indexed in both first_name and last_name, with the advertiser as an additional searchable party. Event date uses publication_date with flight_year/flight_month fallback. Licensed CC BY-NC-SA 4.0 (non-commercial, ShareAlike; original deposit Harvard Dataverse doi:${capeColonyRunawaysDoi}; CHDR v1.2 doi:${capeColonyDoi}).`,
  },
  {
    id: 'za_cape_petition_1779',
    kind: 'petition',
    country: ['ZA'],
    year_from: 1779,
    year_to: 1779,
    publisher: 'LEAP, Stellenbosch University; Western Cape Archives and Records Service (WCARS)',
    url: capeColonyArchive.page,
    filters: ['first_name', 'last_name', 'year_from', 'year_to'],
    access: 'mirror',
    description: `404 signatories of the 1779 Cape Patriots (Kaapse Patriotte) petition to the VOC, in signature order with patronymic suffix, civic or militia rank, and transcriber notes. Dutch and French surname prefixes (van, van der, van den, de, du, le, la, ter, ten) are preserved in surname search. From WCARS Council of Policy C 2665, pp. 2–9 (CHDR v1.2, CC BY 4.0, doi:${capeColonyDoi}).`,
  },
];

/** Source traits (`pageLimit`, `group`, `window`, `region`, `historical`) for `mirror-provider.ts`. */
export const capeColonyTraits: ReadonlyArray<readonly [CapeColonyLayout, CapeColonyTraits]> = [
  [
    'za_cape_opgaaf',
    {
      pageLimit: 800,
      group: 'other',
      window: 'lifetime',
      region: capeColonyRegion,
      historical: false,
    },
  ],
  [
    'za_cape_almanacs',
    {
      pageLimit: 900,
      group: 'other',
      window: 'lifetime',
      region: capeColonyRegion,
      historical: false,
    },
  ],
  [
    'za_cape_emancipation',
    {
      pageLimit: 700,
      group: 'other',
      window: 'lifetime',
      region: capeColonyRegion,
      historical: false,
    },
  ],
  [
    'za_cape_voortrekkers',
    {
      pageLimit: 700,
      group: 'migration',
      window: 'lifetime',
      region: capeColonyRegion,
      historical: false,
      sparseBirthYears: true,
    },
  ],
  [
    'za_cape_voortrekker_marriages',
    {
      pageLimit: 700,
      group: 'marriage',
      window: 'marriage',
      region: capeColonyRegion,
      historical: false,
    },
  ],
  [
    'za_cape_runaways',
    {
      pageLimit: 500,
      group: 'other',
      window: 'lifetime',
      region: capeColonyRegion,
      historical: false,
    },
  ],
  [
    'za_cape_petition_1779',
    {
      pageLimit: 1100,
      group: 'other',
      window: 'lifetime',
      region: capeColonyRegion,
      historical: false,
    },
  ],
];

/** Custom store/sync/notice hooks registered via `registerSourceHook` in `register-sources.ts`. */
export const capeColonyHooks: ReadonlyMap<CapeColonyLayout, SourceStoreHook> = new Map<
  CapeColonyLayout,
  SourceStoreHook
>([
  ['za_cape_opgaaf', { multiParty: true }],
  ['za_cape_emancipation', { multiParty: true, extraNotices: emancipationExtraNotices }],
  [
    'za_cape_voortrekker_marriages',
    { multiParty: true, readFileRows: readVoortrekkerMarriagesRows },
  ],
  ['za_cape_runaways', { multiParty: true }],
]);

/** Cape Colony sources that index multiple distinct place fields into `place` (`registerSeveralPlaces`). */
export const capeColonySeveralPlaces: readonly CapeColonyLayout[] = [
  'za_cape_opgaaf',
  'za_cape_almanacs',
  'za_cape_emancipation',
  'za_cape_voortrekkers',
  'za_cape_voortrekker_marriages',
  'za_cape_runaways',
];
