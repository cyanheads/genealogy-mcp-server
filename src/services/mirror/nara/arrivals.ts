/**
 * @fileoverview NARA Center for Immigration Research passenger arrival sources (German, Italian, and Russian).
 * @module services/mirror/nara/arrivals
 */
import type { MirrorStore } from '@cyanheads/mcp-ts-core/mirror';
import type { GenealogyDate, RecordSource, SourceDescriptor } from '../../genealogy/records.js';
import { csvRows } from '../csv-rows.js';
import { SourceIdentityError } from '../download.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import { bufferCheckedFile } from '../mirror-sync.js';
import { manifestTokens, nameTokens, shipTokens, surnameIndex } from '../name-tokens.js';
import type { ProjectedRow } from '../project-row.js';
import { present, wordsIndex } from '../row-reader.js';
import { zipMember } from '../zip-member.js';
import {
  loadNaraReferenceTables,
  type NaraCodeTables,
  type NaraReferenceTables,
  naraAccession,
  naraBaseUrl,
  naraCsvDialect,
  naraGenEdocMembers,
  parseNaraArrivalDate,
  resolveArrivalPort,
  resolveNaraSignature,
} from './code-tables.js';

export type NaraSourceId = 'us_german_arrivals' | 'us_italian_arrivals' | 'us_russian_arrivals';

/** Credit shared by the Center for Immigration Research collections. */
export const naraPublisher =
  'U.S. National Archives (NARA) / Balch Institute, Temple University Center for Immigration Research';

/** Name, year, residence and ship filters for CIR arrival indexes. */
export const naraFilters = [
  'first_name',
  'last_name',
  'year_from',
  'year_to',
  'birth_year_from',
  'birth_year_to',
  'place',
  'ship',
  'manifest_id',
];

const naraPassengerColumns = new Set([
  'LN',
  'FN',
  'AGE',
  'SEX',
  'OCC',
  'LITR',
  'COUNTRY',
  'LRES',
  'DEST',
  'PASG',
  'MID',
]);

interface NaraGroupConfig {
  catalogNaid: string;
  country: 'DE' | 'IT' | 'RU';
  description: string;
  folder: 'GerAm' | 'ItAm' | 'RusAm';
  id: NaraSourceId;
  pageLimit: number;
  passengerBytes: number;
  passengerDate: string;
  passengerMd5: string;
  passengerMember: string;
  passengerZip: string;
  placeFilter: string;
  sourceRows: number;
  villageBytes: number;
  villageFile: string;
  villageMd5: string;
  yearFrom: number;
  yearTo: number;
}

const naraGroups: readonly [NaraGroupConfig, NaraGroupConfig, NaraGroupConfig] = [
  {
    id: 'us_german_arrivals',
    country: 'DE',
    catalogNaid: '1746067',
    folder: 'GerAm',
    yearFrom: 1850,
    yearTo: 1897,
    sourceRows: 4_068_907,
    passengerZip: 'CIR0603.GRM.Y5097.zip',
    passengerMember: 'CIR0603.GRM.Y5097.csv',
    passengerDate: '2024-02-09',
    passengerBytes: 38_252_680,
    passengerMd5: 'b5d815286b9c6eff4e0c574c5abfc8d6',
    villageFile: 'CIR0603.GVILCOD.csv',
    villageBytes: 424_092,
    villageMd5: 'bb54bfc7e39e49fa54e68bbe012e061a',
    pageLimit: 800,
    placeFilter:
      'the recorded town or place of last residence and its standardized village spelling (Hamburg, Hanau, Nürnberg)',
    description:
      'Germans to America passenger arrival index (1850–1897, 4,068,907 entries) compiled by the Balch Institute / Temple University Center for Immigration Research from U.S. Customs ship manifests and preserved by NARA (accession NN3-CIR-98-001). Covers arrivals at New York, Boston, Baltimore, New Orleans, and Philadelphia, including passengers from German states and territories as well as France, Switzerland, Luxembourg, and returning U.S. residents. Entries include decoded country of origin, occupation, literacy, last residence, destination, ship, embarkation port, manifest ID, and birth years estimated from recorded age (including infant months). manifest_id lists everyone on one ship manifest without a name.',
  },
  {
    id: 'us_italian_arrivals',
    country: 'IT',
    catalogNaid: '1746097',
    folder: 'ItAm',
    yearFrom: 1855,
    yearTo: 1900,
    sourceRows: 845_368,
    passengerZip: 'CIR0603.ITL.Y5500.zip',
    passengerMember: 'CIR0603.ITL.Y5500.csv',
    passengerDate: '2025-02-10',
    passengerBytes: 12_038_932,
    passengerMd5: '3dfd85882f6c251b817370b779fc681b',
    villageFile: 'CIR0603.IVILCOD.csv',
    villageBytes: 691_891,
    villageMd5: 'c1f7f30426c5d1b8b8d141cd1dcfdc94',
    pageLimit: 800,
    placeFilter:
      'the recorded town or place of last residence and its standardized village spelling (Napoli, Cefalù, Palermo)',
    description:
      'Italians to America passenger arrival index (1855–1900, 845,368 entries) compiled by the Balch Institute / Temple University Center for Immigration Research from U.S. Customs ship manifests and preserved by NARA (accession NN3-CIR-98-001). Covers Italian passengers arriving primarily at New York, with smaller numbers at Boston, Baltimore, New Orleans, and Philadelphia. Entries include decoded country of origin, occupation, literacy, last residence, destination, ship, embarkation port, manifest ID, and birth years estimated from recorded age (including infant months). manifest_id lists everyone on one ship manifest without a name.',
  },
  {
    id: 'us_russian_arrivals',
    country: 'RU',
    catalogNaid: '1746337',
    folder: 'RusAm',
    yearFrom: 1834,
    yearTo: 1897,
    sourceRows: 527_394,
    passengerZip: 'CIR0603.RUS.Y3497.zip',
    passengerMember: 'CIR0603.RUS.Y3497.csv',
    passengerDate: '2024-08-01',
    passengerBytes: 6_359_099,
    passengerMd5: '9553e6f52c456f528a40adc822310271',
    villageFile: 'CIR0603.RVILCOD.csv',
    villageBytes: 240_008,
    villageMd5: '499938985ba0a928557854770b3ca23e',
    pageLimit: 800,
    placeFilter:
      'the recorded town or place of last residence and its standardized village spelling (Kowno, Lodz, St. Petersburg)',
    description:
      'Russians to America passenger arrival index (1834–1897, 527,394 entries) compiled by the Balch Institute / Temple University Center for Immigration Research from U.S. Customs ship manifests and preserved by NARA (accession NN3-CIR-98-001). Spans 9 country-of-origin codes across the Russian Empire and surrounding territories — including Russia, Poland, Finland, Galicia, Ukraine, Armenia, and Lithuania — with decoded country of origin always shown. Covers arrivals at New York, Boston, Baltimore, New Orleans, and Philadelphia, with occupation, last residence, ship, embarkation port, manifest ID, and birth years estimated from recorded age (including infant months). manifest_id lists everyone on one ship manifest without a name.',
  },
];

const catalogUrl = (naid: string) => `https://catalog.archives.gov/id/${naid}`;

/** Static discovery descriptors for all three NARA passenger arrival mirror sources. */
export const naraSources: readonly SourceDescriptor[] = naraGroups.map((group) => ({
  id: group.id,
  kind: 'passenger arrival',
  country: ['US', group.country],
  year_from: group.yearFrom,
  year_to: group.yearTo,
  publisher: naraPublisher,
  source_rows: group.sourceRows,
  count_date: '2026-12-27',
  url: catalogUrl(group.catalogNaid),
  filters: [...naraFilters],
  place_filter: group.placeFilter,
  access: 'mirror',
  description: group.description,
}));

/** Primary passenger ZIP mirror files for `mirror-sources.ts`. */
export const naraFiles: readonly MirrorFile[] = naraGroups.map((group) => ({
  source: group.id,
  item: `${naraBaseUrl}${group.folder}/`,
  page: catalogUrl(group.catalogNaid),
  name: group.passengerZip,
  date: group.passengerDate,
  bytes: group.passengerBytes,
  md5: group.passengerMd5,
  layout: 'nara_passenger',
  members: [group.passengerMember],
}));

/** Common CIR code archive published alongside the German arrivals. */
export const cirCodes = (source: string): MirrorFile => ({
  source,
  item: `${naraBaseUrl}GerAm/`,
  page: catalogUrl('1746067'),
  name: 'G_R_It_GenEdoc.zip',
  date: '2024-02-09',
  bytes: 166_113,
  md5: '819ce1df4c24a0365a5ab0350e4c634c',
  layout: 'nara_genedoc',
  members: naraGenEdocMembers,
});

function buildAuxiliaryFiles(group: NaraGroupConfig): readonly MirrorFile[] {
  const gerAmItem = `${naraBaseUrl}GerAm/`;
  const gerAmPage = catalogUrl('1746067');
  return [
    {
      source: group.id,
      item: gerAmItem,
      page: gerAmPage,
      name: 'CIR0603.HDRSDAT.csv',
      date: '2024-02-09',
      bytes: 1_880_620,
      md5: '517ee43d72c9b89c1f1be6543400832e',
      layout: 'nara_manifest',
    },
    cirCodes(group.id),
    {
      source: group.id,
      item: `${naraBaseUrl}${group.folder}/`,
      page: catalogUrl(group.catalogNaid),
      name: group.villageFile,
      date: '2024-02-09',
      bytes: group.villageBytes,
      md5: group.villageMd5,
      layout: 'nara_village',
    },
  ];
}

const [germanGroup, italianGroup, russianGroup] = naraGroups;

/** Verified auxiliary reference files keyed by NARA source ID. */
export const naraAuxiliaryFiles: Readonly<Record<NaraSourceId, readonly MirrorFile[]>> = {
  us_german_arrivals: buildAuxiliaryFiles(germanGroup),
  us_italian_arrivals: buildAuxiliaryFiles(italianGroup),
  us_russian_arrivals: buildAuxiliaryFiles(russianGroup),
};

/** Provider traits (`pageLimit`, `group`, `window`, `historical`) for `mirror-provider.ts`. */
export const naraTraits: ReadonlyMap<
  NaraSourceId,
  Pick<RecordSource, 'pageLimit'> & Partial<RecordSource>
> = new Map(
  naraGroups.map((group) => [
    group.id,
    {
      pageLimit: group.pageLimit,
      group: 'migration',
      window: 'lifetime',
      historical: false,
    },
  ]),
);

/** NARA source IDs to register with `registerSeveralPlaces` in `mirror-service.ts`. */
export const naraSeveralPlaces: readonly NaraSourceId[] = naraGroups.map(({ id }) => id);

/** Treat blank, `"U"`, or punctuation-only (`"-"`, `"-----"`, `"?"`) as unknown/absent. */
function cleanText(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed.toUpperCase() === 'U' || !/[\p{L}\p{N}]/u.test(trimmed)) return '';
  return trimmed;
}

/** Look up a NARA code, omitting `"UNKNOWN"` / `"U"` / punctuation-only and preserving unmapped raw codes. */
function decodeCode(raw: string | undefined, table: ReadonlyMap<string, string>): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || !/[\p{L}\p{N}]/u.test(trimmed)) return '';
  const mapped = table.get(trimmed) ?? table.get(trimmed.toUpperCase());
  if (mapped !== undefined) {
    return mapped.toUpperCase() === 'UNKNOWN' ? '' : mapped;
  }
  return trimmed.toUpperCase() === 'U' ? '' : trimmed;
}

export interface ParsedNaraAge {
  age?: string;
  birthDate?: GenealogyDate;
}

/**
 * Decode a NARA `AGE` field per `CIR0603.AGECOD.csv` and NARA Supplementary User Note 1:
 * - `0`–`120`: age in years; estimated birth year = `arrivalYear - age`
 * - `900`: `< 1 year` (0 months); estimated birth year = `arrivalYear`
 * - `901`–`912`: `1`–`12` months old; estimated birth year subtracts months across calendar boundaries
 * - `800` or malformed/blank: unknown (omits both `age` and `birthDate`)
 */
export function parseNaraAge(
  rawAge: string | undefined,
  arrivalDate: GenealogyDate | undefined,
): ParsedNaraAge {
  const trimmed = (rawAge ?? '').trim();
  if (!/^\d+$/u.test(trimmed)) return {};
  const numeric = Number(trimmed);
  if (!Number.isSafeInteger(numeric)) return {};

  const arrivalYear = arrivalDate?.year;
  const arrivalMonth = arrivalDate?.month;

  if (numeric >= 0 && numeric <= 120) {
    const estYear = arrivalYear !== undefined ? arrivalYear - numeric : undefined;
    return {
      age: String(numeric),
      ...(estYear !== undefined && {
        birthDate: { raw: String(estYear), year: estYear, status: 'estimated' },
      }),
    };
  }

  if (numeric === 900) {
    return {
      age: '< 1 year',
      ...(arrivalYear !== undefined && {
        birthDate: { raw: String(arrivalYear), year: arrivalYear, status: 'estimated' },
      }),
    };
  }

  if (numeric >= 901 && numeric <= 912) {
    const months = numeric - 900;
    let estYear: number | undefined;
    if (arrivalYear !== undefined) {
      estYear =
        arrivalMonth !== undefined
          ? Math.floor((arrivalYear * 12 + (arrivalMonth - 1) - months) / 12)
          : months === 12
            ? arrivalYear - 1
            : arrivalYear;
    }
    return {
      age: months === 1 ? '1 month' : `${months} months`,
      ...(estYear !== undefined && {
        birthDate: { raw: String(estYear), year: estYear, status: 'estimated' },
      }),
    };
  }

  // `800` (UNKNOWN) and any out-of-range/malformed numbers omit both age and birth year.
  return {};
}

interface DecodedPassage {
  passageCode?: string;
  transit?: string;
  travelCompartment?: string;
}

/** Decode composite `PASG` (`TRNCOD` char 0 + `TRVCOD` chars 1–2), preserving unmapped codes verbatim. */
function decodePassage(
  raw: string | undefined,
  transitTable: ReadonlyMap<string, string>,
  travelTable: ReadonlyMap<string, string>,
): DecodedPassage {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || !/[\p{L}\p{N}]/u.test(trimmed) || /^U+$/iu.test(trimmed)) return {};

  if (trimmed.length === 3) {
    const trnRaw = trimmed.slice(0, 1);
    const trvRaw = trimmed.slice(1);
    const transit = decodeCode(trnRaw, transitTable);
    const travelCompartment = /^U+$/iu.test(trvRaw) ? '' : decodeCode(trvRaw, travelTable);
    return {
      ...(transit && { transit }),
      ...(travelCompartment && { travelCompartment }),
    };
  }

  if (trimmed.length === 1) {
    const mapped = transitTable.get(trimmed);
    return mapped ? { transit: mapped } : { passageCode: trimmed };
  }

  if (trimmed.length === 2) {
    const mapped = travelTable.get(trimmed);
    return mapped ? { travelCompartment: mapped } : { passageCode: trimmed };
  }

  return { passageCode: trimmed };
}

/** Index both the exact manifest ID (`00041662`) and its unpadded integer form (`41662`). */
function manifestIndexTokens(mid: string): string[] {
  if (!mid) return [];
  const unpadded = /^\d+$/u.test(mid) ? mid.replace(/^0+(?=\d)/u, '') : mid;
  return [
    ...new Set([...manifestTokens(mid), ...(unpadded !== mid ? manifestTokens(unpadded) : [])]),
  ];
}

/**
 * Project one NARA passenger CSV row joined with `HDRSDAT`, `G_R_It_GenEdoc`, and `*VILCOD`.
 * Returns `undefined` when both surname and given name are blank or unknown (`"U"` / `"-"`).
 */
export function projectNaraRow(
  values: Record<string, string>,
  tables: NaraReferenceTables,
  catalogNaid: string,
): ProjectedRow | undefined {
  const mid = (values.MID ?? '').trim();
  const manifest = mid ? tables.manifests.get(mid) : undefined;
  return passengerRecord(values, tables, {
    catalogNaid,
    mid,
    villages: tables.villages,
    ship: cleanText(manifest?.ship),
    arrivalDate: manifest?.arrDate ? parseNaraArrivalDate(manifest.arrDate) : undefined,
    arrivalPort: mid ? resolveArrivalPort(mid, tables.arrivalPorts) : undefined,
    embarkationPort: decodeCode(manifest?.port, tables.embarkationPorts),
    accession: naraAccession,
  });
}

/** Project a passenger after resolving the collection’s manifest, dates and ports. */
export function passengerRecord(
  values: Record<string, string>,
  tables: NaraCodeTables,
  journey: {
    ship: string;
    mid: string;
    arrivalDate: GenealogyDate | undefined;
    arrivalPort: string | undefined;
    embarkationPort: string;
    accession: string;
    catalogNaid: string;
    villages?: ReadonlyMap<string, string>;
  },
): ProjectedRow | undefined {
  const last = cleanText(values.LN);
  const first = cleanText(values.FN);
  if (!first && !last) return undefined;
  const name = [first, last].filter(Boolean).join(' ');
  const { ship, mid, arrivalDate, arrivalPort, embarkationPort, accession, catalogNaid } = journey;

  const { age, birthDate } = parseNaraAge(values.AGE, arrivalDate);
  const sex = cleanText(values.SEX);
  const occupation = decodeCode(values.OCC, tables.occupations);
  const literacy = decodeCode(values.LITR, tables.literacy);
  const country = decodeCode(values.COUNTRY, tables.countries);
  const lastResidence = cleanText(values.LRES);
  const canonicalResidence = lastResidence
    ? journey.villages?.get(lastResidence.toUpperCase())
    : undefined;
  const destination = cleanText(values.DEST);
  const passage = decodePassage(values.PASG, tables.transit, tables.travel);

  const placeIndex = [
    wordsIndex(lastResidence, canonicalResidence ?? ''),
    ...shipTokens(ship),
    ...manifestIndexTokens(mid),
  ]
    .filter(Boolean)
    .join(' ');

  return {
    first: nameTokens(first).join(' '),
    last: surnameIndex(last),
    place: placeIndex,
    record: {
      record_type: 'passenger arrival',
      persons: [{ name, role: 'passenger' }],
      ...(arrivalDate && { event_date: arrivalDate }),
      ...(arrivalPort && { event_place: arrivalPort }),
      details: present({
        sex,
        age,
        birth_date: birthDate
          ? {
              raw: birthDate.raw,
              ...(birthDate.year !== undefined && { year: birthDate.year }),
              ...(birthDate.status !== undefined && { status: birthDate.status }),
            }
          : undefined,
        occupation,
        literacy,
        country_of_origin: country,
        last_residence: lastResidence,
        canonical_last_residence: canonicalResidence,
        destination,
        transit: passage.transit,
        travel_compartment: passage.travelCompartment,
        passage_code: passage.passageCode,
        ship,
        embarkation_port: embarkationPort,
        manifest_id: mid,
        accession,
        catalog_naid: catalogNaid,
      }),
    },
  };
}

const preparedTables = new WeakMap<MirrorStore, NaraReferenceTables>();

function createNaraHook(group: NaraGroupConfig): SourceStoreHook {
  const auxFiles = naraAuxiliaryFiles[group.id];
  return {
    auxiliaryFiles: () => auxFiles,
    async prepareFiles({ auxiliaryFiles, signal, store }) {
      const tables = await loadNaraReferenceTables(auxiliaryFiles, signal);
      preparedTables.set(store, tables);
    },
    async *readFileRows(file, chunks, { auxiliaryFiles, signal, store }) {
      let tables = preparedTables.get(store);
      if (!tables) {
        tables = await loadNaraReferenceTables(auxiliaryFiles, signal);
        preparedTables.set(store, tables);
      }
      const members = file.members;
      if (!members || members.length === 0) {
        throw new SourceIdentityError(`Zip archive ${file.name} has no declared CSV member.`);
      }
      const archive = await bufferCheckedFile(file, chunks);
      const signature = resolveNaraSignature('nara_passenger');
      for (const member of members) {
        const stream = zipMember(archive, member);
        for await (const read of csvRows(
          stream,
          { name: `${file.name}:${member}`, signature, dialect: naraCsvDialect },
          naraPassengerColumns,
          signal,
        )) {
          yield projectNaraRow(read(), tables, group.catalogNaid);
        }
      }
    },
    extraNotices: (input) =>
      input.birth_year_from !== undefined || input.birth_year_to !== undefined
        ? [
            'Birth years are estimated from the arrival date and recorded age (years or infant months), so a person may have been born one year earlier than the estimate.',
          ]
        : [],
  };
}

/** Per-source `SourceStoreHook` registrations wired by `register-sources.ts`. */
export const naraHooks: ReadonlyMap<NaraSourceId, SourceStoreHook> = new Map(
  naraGroups.map((group) => [group.id, createNaraHook(group)]),
);
