/**
 * @fileoverview How one Socrata dataset maps to a record source.
 * @module services/socrata/index-definition
 */
import type { RecordSource } from '../genealogy/records.js';
import type { ReadDate } from '../genealogy/source-date.js';
import type { Row } from './socrata-row.js';

/** A person whose name is split across columns. */
export interface Party {
  first: string;
  last: string;
  middle?: string;
  role: string;
  suffix?: string;
  /** Set when the surname column holds several names or notes, so any whole word or phrase in it matches. */
  wholeWords?: true;
}
/**
 * A person whose whole name is in one column. A searched party is written surname first, with or
 * without a comma after the surname. A relative is shown as published.
 */
export interface WholeName {
  name: string;
  role: string;
}
/**
 * A published column, the detail key it is returned under, and how its text is rewritten. A rewrite
 * that returns undefined leaves the field out.
 */
type Detail =
  | string
  | readonly [
      column: string,
      key: string,
      rewrite?: (value: string) => string | string[] | undefined,
    ];

/** Estimates a birth year from an age at an event. */
interface AgeRule {
  /** Whole years of age in a row, or undefined when the row states none. */
  read(row: Row): number | undefined;
  /** SoQL numbers for the age and the event year, null where unknown. Omit when rows are filtered here. */
  sql?: { age: string; year: string };
  /** The year the person had that age. */
  year(row: Row): number | undefined;
}

interface IndexBase extends Pick<RecordSource, 'pageLimit' | 'region' | 'sparseBirthYears'> {
  age?: AgeRule;
  /** A US text date of birth. */
  birthDate?: string;
  /** Free-text birthplace columns, filtered with birth_place. */
  birthPlaces?: string[];
  catalogueYears?: [number, number];
  /** Date the row count was read. Defaults to the first release's count. */
  countDate?: string;
  /** ISO 3166-1 alpha-2 code of the country the records come from. */
  country: string;
  dataset: string;
  date: string;
  /** Other columns `readDate` needs. */
  dateColumns?: string[];
  description: string;
  detail: readonly Detail[];
  /** Columns shown as the event place. Defaults to `places`; an empty list shows none. */
  eventPlaces?: string[];
  /** Year the records start. An earlier year in the data is a typing error and matches no year filter. */
  firstYear?: number;
  /** SoQL that leaves out rows another source covers or the dataset repeats. */
  fixedFilter?: string;
  /** Discovery group for a kind that is not a vital or probate record. */
  group?: RecordSource['group'];
  id: string;
  kind: string;
  nycVital?: true;
  observedRows: number;
  parties: readonly (Party | WholeName)[];
  placeFilter?: string;
  /** Set to match a place as whole words in any place column. Other sources need an equal value. */
  placeMatch?: 'words';
  places: string[];
  /** Other spellings of a place that the source uses. */
  placeVariants?: (place: string) => string[];
  portal: string;
  protectedEvent?: true;
  publisher: string;
  /** People named in the row beside the parties. They are shown, not searched. */
  relatives?: readonly (Party | WholeName)[];
  searchableYears?: [number, number];
  /** Event window for a kind that is not a vital record. */
  window?: RecordSource['window'];
  /**
   * Set when people born within 100 years are withheld by their estimated birth year, for records of
   * people who may be living. Rows without an age are withheld with them.
   */
  withholdByBirth?: true;
  /** Whether a row may name a living person, for a source where most rows cannot. */
  withholdRow?: (row: Row, cutoff: number) => boolean;
}
/** The portal filters event years with a SoQL expression. */
interface PortalYears {
  numericYear?: true;
  /** Reads the displayed date where the default reading does not fit the columns. */
  readDate?: (row: Row) => ReadDate | undefined;
  rowYears?: never;
  year: string;
}
/** Dates are free text, so every row matching the name is read and its year is filtered here. */
interface RowYears {
  numericYear?: never;
  readDate: (row: Row) => ReadDate | undefined;
  rowYears: true;
  /** A SoQL expression that already rules out most rows outside the requested years. */
  year?: string;
}
/** One dataset: its columns, coverage, and the source rules it passes to the shared record search. */
export type Index = IndexBase & (PortalYears | RowYears);

/** The columns a detail entry reads and the key it is returned under. */
export function detailField(detail: Detail) {
  if (typeof detail === 'string') return { column: detail, key: detail, rewrite: undefined };
  const [column, key, rewrite] = detail;
  return { column, key, rewrite };
}
