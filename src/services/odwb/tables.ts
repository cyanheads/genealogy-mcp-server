/**
 * @fileoverview The Walloon open data tables that hold people, and how a row of each one reads.
 * @module services/odwb/tables
 */
import { z } from '@cyanheads/mcp-ts-core';
import {
  type GenealogyRecord,
  type RecordSource,
  vitalGroup,
  vitalWindow,
} from '../genealogy/records.js';
import { type FrenchDate, readFrenchDate } from './french-date.js';

export const portal = 'www.odwb.be';

interface TablePerson {
  given: string | undefined;
  role: string;
  /** The name as shown, when the source holds it in one column. */
  shown?: string;
  surname: string | undefined;
}

/** One row, read into the parts a search compares and a record shows. */
export interface Entry {
  birth?: FrenchDate | undefined;
  birthPlace?: string | undefined;
  date?: FrenchDate | undefined;
  details: Record<string, GenealogyRecord['details'][string] | undefined>;
  eventPlace?: string | undefined;
  people: TablePerson[];
  /** Texts a place filter compares. */
  places: (string | undefined)[];
}

export interface Table {
  birthPlaceColumn?: string;
  dataset: string;
  /** Surname and given-name columns of each person a name can match. One column can hold both. */
  nameColumns: readonly (readonly [surname: string, given: string])[];
  placeColumns: readonly string[];
  /** Read the portal's rows. Rows that must never be shown are dropped. */
  read(body: unknown): Entry[];
  source: RecordSource;
}

/** Spreadsheet errors and `Vide` (empty) stand for a missing value. */
const text = z
  .string()
  .nullish()
  .transform((value) => {
    const shown = value?.replace(/\s+/gu, ' ').trim();
    return !shown || shown === '#NAME?' || shown === 'Vide' || /^[?_, ]+$/u.test(shown)
      ? undefined
      : shown;
  });
/** `Non cité`: the register states no place. */
const place = text.transform((value) =>
  value && /^non\s?(?:cité|connu)/iu.test(value) ? undefined : value,
);
const reference = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((value) => (value === null || value === undefined ? undefined : String(value).trim()));

const rows = <Shape extends z.ZodRawShape>(shape: Shape) => z.array(z.object(shape));

const thisYear = new Date().getUTCFullYear();
/** The oldest plausible entry is a birth of 1370. Earlier years in the tables are typing errors. */
const seneffeYears = [1350, thisYear] as const;
/** `0000` stands for no date. */
const readSeneffe = (raw: string | undefined) =>
  raw === undefined || /^0+$/u.test(raw) ? undefined : readFrenchDate(raw, seneffeYears);

const datasetUrl = (dataset: string) => `https://${portal}/explore/dataset/${dataset}/`;
export const metadataUrl = (dataset: string) =>
  `https://${portal}/api/explore/v2.1/catalog/datasets/${dataset}`;

type TableDefinition = Omit<Table, 'source'> &
  Pick<RecordSource, 'historical' | 'pageLimit' | 'region'> & {
    description: string;
    id: string;
    kind: string;
    placeFilter: string;
    publisher: string;
    rows: number;
    years: readonly [from: number, to: number];
  };

function defineTable(entry: TableDefinition): Table {
  const { dataset, nameColumns, birthPlaceColumn, placeColumns, read } = entry;
  return {
    dataset,
    nameColumns,
    placeColumns,
    read,
    ...(birthPlaceColumn && { birthPlaceColumn }),
    source: {
      group: vitalGroup(entry.kind),
      window: vitalWindow(entry.kind),
      historical: entry.historical,
      pageLimit: entry.pageLimit,
      region: entry.region,
      descriptor: {
        id: entry.id,
        kind: entry.kind,
        country: ['BE'],
        year_from: entry.years[0],
        year_to: entry.years[1],
        publisher: entry.publisher,
        source_rows: entry.rows,
        count_date: '2026-12-26',
        metadata_url: metadataUrl(dataset),
        url: datasetUrl(dataset),
        access: 'live',
        filters: [
          'first_name',
          'last_name',
          'year_from',
          'year_to',
          'place',
          ...(birthPlaceColumn ? ['birth_year_from', 'birth_year_to', 'birth_place'] : []),
        ],
        place_filter: entry.placeFilter,
        description: entry.description,
      },
    },
  };
}

const wallonia = ['WALLONIA', 'WALLONIE'];
const seneffe = {
  region: wallonia,
  publisher: 'Commune de Seneffe, from the Cercle de Généalogie de Seneffe',
  placeFilter: 'whole words of the town as the index spells it, in French',
};

const particles = new Set('de du des la le les van von der den ten ter dit dite ou née'.split(' '));
/** `Pierre François de QUINTART`: given names, then the surname in capitals with its particles. */
export function splitSpouse(name: string): Pick<TablePerson, 'given' | 'surname'> {
  const words = name.split(' ');
  let start = words.findIndex((word) => /^\p{Lu}[\p{Lu}'’()-]+$/u.test(word));
  if (start < 0) start = words.length - 1;
  while (start > 0 && particles.has(words[start - 1] ?? '')) start--;
  return {
    given: words.slice(0, start).join(' ') || undefined,
    surname: words.slice(start).join(' '),
  };
}

const birthRow = rows({
  references: reference,
  nom: text,
  prenom: text,
  date: text,
  lieu: place,
});
const deathRow = rows({
  reference,
  nom: text,
  prenoms: text,
  an: text,
  lieu_de_deces: place,
});
const marriageRow = rows({
  reference,
  nom: text,
  prenoms: text,
  nom_et_prenoms_du_conjoint: text,
  an: text,
  lieu_du_mariage: place,
});
const burialRow = rows({
  gid: reference,
  nom: text,
  prenom: text,
  cimetiere: text,
  emplacement: text,
  d_naiss: text,
  lieu_naiss: text,
  d_deces: text,
  lieu_deces: text,
  d_inhume: text,
  geo_point_2d: z.object({ lat: z.number(), lon: z.number() }).nullish(),
});

/** `00/00/0000` stands for no date. */
const readBurial = (raw: string | undefined) =>
  raw === undefined || raw.endsWith('/0000')
    ? undefined
    : readFrenchDate(raw, [1700, thisYear + 1]);

type Burial = z.infer<typeof burialRow>[number];

/** The burial date, or the date of death when no burial date is recorded. Years cover both. */
function burialDate(row: Burial): FrenchDate | undefined {
  const burial = readBurial(row.d_inhume);
  const death = readBurial(row.d_deces);
  if (!burial)
    return (
      death && {
        ...death,
        date: { ...death.date, status: 'date of death, no burial date recorded' },
      }
    );
  const years = [burial.years, death?.years].flatMap((range) => range ?? []);
  return years.length
    ? { date: burial.date, years: [Math.min(...years), Math.max(...years)] }
    : burial;
}

export const tables: readonly Table[] = [
  defineTable({
    dataset: 'genealogie-naissances-seneffe',
    historical: true,
    pageLimit: 1900,
    ...seneffe,
    id: 'be_seneffe_births',
    kind: 'birth',
    rows: 194787,
    years: [1370, 2004],
    description:
      'Births in Seneffe and neighboring towns of Hainaut and Walloon Brabant, mostly 1650–1920 and usually dated by year alone. A year filter also matches entries dated before, after or about a year in the range.',
    nameColumns: [['nom', 'prenom']],
    placeColumns: ['lieu'],
    read: (body) =>
      birthRow.parse(body).map((row) => ({
        people: [{ role: 'child', given: row.prenom, surname: row.nom }],
        date: readSeneffe(row.date),
        eventPlace: row.lieu,
        places: [row.lieu],
        details: { reference: row.references },
      })),
  }),
  defineTable({
    dataset: 'genealogie-deces-seneffe',
    pageLimit: 1900,
    ...seneffe,
    id: 'be_seneffe_deaths',
    kind: 'death',
    rows: 46849,
    years: [1422, 2008],
    description:
      'Deaths in Seneffe and neighboring towns of Hainaut and Walloon Brabant, mostly 1770–1930 and usually dated by year alone. A year filter also matches entries dated before, after or about a year in the range.',
    nameColumns: [['nom', 'prenoms']],
    placeColumns: ['lieu_de_deces'],
    read: (body) =>
      deathRow.parse(body).map((row) => ({
        people: [{ role: 'deceased', given: row.prenoms, surname: row.nom }],
        date: readSeneffe(row.an),
        eventPlace: row.lieu_de_deces,
        places: [row.lieu_de_deces],
        details: { reference: row.reference },
      })),
  }),
  defineTable({
    dataset: 'genealogie-mariages-seneffe',
    historical: true,
    pageLimit: 1600,
    ...seneffe,
    id: 'be_seneffe_marriages',
    kind: 'marriage',
    rows: 36753,
    years: [1378, 2004],
    description:
      'Marriages in Seneffe and neighboring towns of Hainaut and Walloon Brabant, mostly 1680–1925 and dated by year. A name matches either spouse. The table lists most marriages once under each spouse, and a search returns such a pair as one record. About 1,360 rows name a couple without a date.',
    nameColumns: [
      ['nom', 'prenoms'],
      ['nom_et_prenoms_du_conjoint', 'nom_et_prenoms_du_conjoint'],
    ],
    placeColumns: ['lieu_du_mariage'],
    read: (body) =>
      marriageRow.parse(body).map((row) => {
        const spouse = row.nom_et_prenoms_du_conjoint;
        const undated = row.an === 'Couple';
        return {
          people: [
            { role: 'spouse', given: row.prenoms, surname: row.nom },
            ...(spouse ? [{ role: 'spouse', shown: spouse, ...splitSpouse(spouse) }] : []),
          ],
          date: undated ? undefined : readSeneffe(row.an),
          eventPlace: row.lieu_du_mariage,
          places: [row.lieu_du_mariage],
          details: {
            reference: row.reference,
            ...(undated && { note: 'Listed as a couple, without a marriage date.' }),
          },
        };
      }),
  }),
  defineTable({
    dataset: 'namur-cimetieres-defunts',
    pageLimit: 1300,
    region: ['NAMUR', ...wallonia],
    id: 'be_namur_burials',
    kind: 'burial',
    rows: 57142,
    years: [1829, thisYear],
    publisher: 'Ville de Namur',
    placeFilter: 'whole words of the cemetery or the place of death, in French',
    description:
      'Burials in the 30 cemeteries of the city of Namur, mostly from the 1900s on, with the plot and its coordinates. About two thirds state a birth date. A year filter matches the year of burial or death. Plots recorded without either date are left out.',
    nameColumns: [['nom', 'prenom']],
    placeColumns: ['cimetiere', 'lieu_deces'],
    birthPlaceColumn: 'lieu_naiss',
    read: (body) =>
      burialRow.parse(body).flatMap((row) => {
        const date = burialDate(row);
        // A plot without a death or burial date can be reserved by a living person.
        if (!date) return [];
        const birth = readBurial(row.d_naiss);
        return [
          {
            people: [{ role: 'deceased', given: row.prenom, surname: row.nom }],
            date,
            birth,
            birthPlace: row.lieu_naiss,
            eventPlace: row.cimetiere,
            places: [row.cimetiere, row.lieu_deces],
            details: {
              birth_date: birth && row.d_naiss,
              birth_place: row.lieu_naiss,
              death_date: readBurial(row.d_deces) && row.d_deces,
              death_place: row.lieu_deces,
              plot: row.emplacement,
              grave_location: row.geo_point_2d
                ? { lat: row.geo_point_2d.lat, lon: row.geo_point_2d.lon }
                : undefined,
              gid: row.gid,
            },
          },
        ];
      }),
  }),
];
