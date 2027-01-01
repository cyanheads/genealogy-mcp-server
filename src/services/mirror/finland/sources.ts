/**
 * @fileoverview Finnish war records, using the WarSampo release and both WarVictimSampo named graphs.
 * @module services/mirror/finland/sources
 */
import type { SourceDescriptor } from '../../genealogy/records.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';

const common = {
  country: ['FI'],
  access: 'mirror',
  count_date: '2027-01-01',
  filters: [
    'first_name',
    'last_name',
    'year_from',
    'year_to',
    'birth_year_from',
    'birth_year_to',
    'place',
  ],
  place_filter: 'recorded birth, domicile, residence, death and burial places',
} satisfies Partial<SourceDescriptor>;
const warsampo = {
  ...common,
  publisher: 'Koho et al., WarSampo Knowledge Graph (CC BY 4.0)',
  url: 'https://zenodo.org/records/3611322',
  year_from: 1939,
};
const casualties = {
  ...warsampo,
  id: 'fi_ww2_casualties',
  kind: 'military death',
  year_to: 1982,
  source_rows: 94676,
  description:
    'Finnish Second World War casualties, including presumed deaths and deaths recorded after the war. Event years refer to death.',
};
const prisoners = {
  ...warsampo,
  id: 'fi_ww2_pows',
  kind: 'prisoner of war',
  year_to: 1945,
  source_rows: 4200,
  place_filter: `${common.place_filter}, capture places and camps`,
  description:
    'Finnish prisoners of war. Search by capture year, distinct from return or death. Redacted identities are excluded. Historical privacy requires a reliable birth more than 100 years ago.',
};
const victims = {
  ...common,
  id: 'fi_war_victims_1914_1922',
  kind: 'war victim',
  year_from: 1914,
  year_to: 1922,
  source_rows: 41522,
  publisher: 'National Archives of Finland and Aalto SeCo, WarVictimSampo (CC BY 4.0)',
  url: 'https://www.ldf.fi/dataset/siso',
  description:
    'Finnish war victims, including civilians, 1914–1922. Dates may describe disappearance or presumed death. The date of a later legal declaration is separate.',
};

/** One source per kind of record, including captivity independently of casualty evidence. */
export const finnishSources: SourceDescriptor[] = [casualties, prisoners, victims];
/** Both sources read the same ZIP, with different primary documents and linked resources. */
export const finnishFiles: MirrorFile[] = [
  ...[casualties, prisoners].map(
    ({ id, url }): MirrorFile => ({
      source: id,
      item: 'https://zenodo.org/api/records/3611322/files/warsampo.zip/content',
      page: url,
      name: 'warsampo.zip',
      date: '2026-04-27',
      bytes: 51531844,
      md5: '7bf298f712ae40675b144b86d8f50fc7',
      layout: 'fi_warsampo',
    }),
  ),
  ...[
    { name: 'war-victims', bytes: 990927124, md5: 'd177fec9f20322446538fb1275a97b2a' },
    // This spelling is a separate graph containing the supplemental record p_cpub1.
    { name: 'war-vistims', bytes: 8211, md5: 'be6d875df736736e84ebe3f30fbee659' },
  ].map(
    ({ name, bytes, md5 }): MirrorFile => ({
      source: victims.id,
      item: `https://ldf.fi/siso/data?graph=http://ldf.fi/siso/${name}/`,
      page: victims.url,
      name: `${name}.ttl`,
      date: '2027-01-01',
      bytes,
      md5,
      layout: 'fi_siso',
    }),
  ),
];

/** Keep RDF parsing off the request path. */
export const finnishHooks = new Map<string, SourceStoreHook>(
  finnishSources.map((source) => [
    source.id,
    {
      async *readFileRows(file, chunks, { signal, cutoff }) {
        const { readFinnish } = await import('./read-finnish.js');
        yield* readFinnish(source, file, chunks, signal, cutoff);
      },
    },
  ]),
);
