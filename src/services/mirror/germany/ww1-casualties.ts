/**
 * @fileoverview German First World War casualty lists (CompGen Verlustlisten, 1914–1919) mirror module.
 * @module services/mirror/germany/ww1-casualties
 */
import type { GenealogyDate, RecordSource, SourceDescriptor } from '../../genealogy/records.js';
import { type CsvDialect, csvRows, lookupLayoutSignature } from '../csv-rows.js';
import type { FileRowsProducer, SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import { bufferCheckedFile } from '../mirror-sync.js';
import { surnameIndex } from '../name-tokens.js';
import type { ProjectedRow } from '../project-row.js';
import { dated, present, type RowReader, rowReader, wordsIndex } from '../row-reader.js';
import { zipMember } from '../zip-member.js';

const pagesMember = 'eingabe-verlustlisten-pages.csv';
const entriesMember = 'eingabe-verlustlisten.csv';

/** Reviewed SHA-256 layout signatures over JSON-encoded UTF-8 TSV headers. */
export const deWw1Layouts = {
  de_ww1_casualties: 'c3db51340409361fbbb93dd9a478f3da5de3d4591c1f481708ec66310b36e103',
  de_ww1_pages: '62811e9e786a6cc96a186c10171ff9b3ef45116cc4c0149664f2978c580908a1',
} as const;

export type DeWw1Layout = keyof typeof deWw1Layouts;

/** Unquoted UTF-8 tab-separated dialect permitting literal `"` inside values (e.g. `S.M.S. "Magdeburg"`). */
export const deWw1Dialect: CsvDialect = {
  delimiter: '\t',
  encoding: 'utf8',
  quote: null,
};

/** CSV dialects for both reviewed TSV members inside `Verlustlisten_1WK_Deutschland.zip`. */
export const deWw1Dialects: Readonly<Record<DeWw1Layout, CsvDialect>> = {
  de_ww1_casualties: deWw1Dialect,
  de_ww1_pages: deWw1Dialect,
};

/** Static source descriptor for `de_ww1_casualties` (`genealogy_list_reference` and `docs/sources.md`). */
export const deWw1Source: SourceDescriptor = {
  id: 'de_ww1_casualties',
  access: 'mirror',
  country: ['DE'],
  kind: 'casualty list',
  publisher: 'CompGen (Verein für Computergenealogie)',
  url: 'https://zenodo.org/records/18330751',
  metadata_url: 'https://zenodo.org/api/records/18330751',
  year_from: 1914,
  year_to: 1919,
  searchable_year_from: 1914,
  searchable_year_to: 1919,
  source_rows: 8_551_758,
  count_date: '2026-01-21',
  as_of: '2026-01-21',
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
    'the recorded place (Ort), typically birthplace or home town with district (Sennheim, Berlin, Groß Lindenau, Königsberg)',
  description:
    'German First World War casualty lists (Verlustlisten des Ersten Weltkrieges, 1914–1919) covering the Prussian, Bavarian, Saxon and Württemberg armies, the Imperial Navy and colonial troops, indexed by CompGen and published under CC0 1.0 on Zenodo (doi:10.5281/zenodo.18330751, snapshot 2025-10-14). Entries give casualty status, rank, unit, place (Ort), issue, list, page scan link and birth date where printed. Years are the issue publication date; the first 19 issues (pages 1–106) carried no date, so a year filter leaves them out. Birth dates are absent before late 1916 and omit the year from August 1917 into 1918. Names and places match both the printed spelling and inline {korr.: ...} corrections.',
};

/** Reviewed MirrorFile shape for `de_ww1_casualties`, compatible with `MirrorFile` once registered in `layoutSignatures`. */
export type DeWw1File = Omit<MirrorFile, 'layout'> & {
  readonly layout: 'de_ww1_casualties';
};

/** Reviewed Zenodo CC0 archive carrying both page scan metadata and casualty rows. */
export const deWw1Files: readonly DeWw1File[] = [
  {
    source: 'de_ww1_casualties',
    item: 'https://zenodo.org/records/18330751/files/',
    page: 'https://zenodo.org/records/18330751',
    name: 'Verlustlisten_1WK_Deutschland.zip',
    date: '2026-01-21',
    bytes: 311_841_722,
    md5: '55b4797eabbeb1478d694fb52517487b',
    layout: 'de_ww1_casualties',
    members: [pagesMember, entriesMember],
  },
];

/**
 * Source traits for `mirror-provider.ts`.
 * `pageLimit: 800` keeps a full page under 1 MiB of `content[]` text even for dense 1916–1919 rows
 * (~1,199 bytes/row measured with `details.publisher`, `details.release`, and distinct page scan URLs;
 * `Math.floor(1_048_576 / 1199 / 100) * 100 = 800`).
 */
export const deWw1Traits: Pick<
  RecordSource,
  'pageLimit' | 'group' | 'window' | 'historical' | 'sparseBirthYears'
> = {
  pageLimit: 800,
  group: 'military',
  window: 'lifetime',
  historical: false,
  sparseBirthYears: true,
};

const entryColumns = [
  'page',
  'lastname',
  'firstname',
  'Ausgabe',
  'Datum',
  'Ort',
  'Liste',
  'Reg. o.ä.',
  'Status',
  'GOV-Id',
  'Dienstgrad',
  'Bemerk.',
  'Geburtsdatum',
  'id',
] as const;

type EntryColumn = (typeof entryColumns)[number];

const entryColumnSet: ReadonlySet<string> = new Set(entryColumns);
const pageColumnSet: ReadonlySet<string> = new Set(['name', 'url']);

const statusLabels = new Map<string, string>([
  ['verwundet', 'wounded'],
  ['tot', 'dead'],
  ['vermisst', 'missing'],
  ['vermißt', 'missing'],
  ['gefangen', 'captured'],
  ['zurückgekehrt', 'returned'],
]);

const pageRemarkFlags = new Set(['on', 'ja']);
const unassignedRankPattern = /^xx\s*-\s*nicht\s+in\s+der\s+auswahl$/iu;

/** Matches CompGen DES undeletable-duplicate markers (`nicht löschbare Dublette`, `Ehem. Doublette, nicht löschbar!`). */
const duplicateMarkerPattern =
  /(?:nicht\s+l[öo]schbar\p{L}*\s+d(?:u|ou)blette|d(?:u|ou)blette[^a-zA-Z0-9]*nicht\s+l[öo]schbar)/iu;

const correctionTag = /\{korr\.?:?\s*([^}]*)\}/giu;
const precededCorrection = /\S+\s+\{korr\.?:?\s*([^}]*)\}/giu;
const midWordCorrection = /\p{L}\{korr\.?:?\s*[^}]*\}/iu;
const scanPathPattern = /^\/verlustlisten\/(?:[^/\s]+\/)*[^/\s]+\.(?:jpeg|jpg|png)$/iu;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * Validate a CompGen Verlustlisten scan URL from `eingabe-verlustlisten-pages.csv`.
 * Accepts HTTPS `.jpeg`, `.jpg`, and `.png` paths under `https://files.genealogy.net/verlustlisten/`.
 */
export function parseWw1ScanUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return undefined;
  const parsed = URL.parse(trimmed);
  if (
    parsed?.origin !== 'https://files.genealogy.net' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !scanPathPattern.test(parsed.pathname)
  ) {
    return undefined;
  }
  return parsed.href;
}

/**
 * Parse a Verlustliste issue publication date (`Datum`, ISO `YYYY-MM-DD`, 1914–1919).
 * Returns `undefined` for empty or `"null"` cells (Ausgaben 1–19 / pages 1–106 carried no date),
 * and `{ raw }` only when text is present but outside calendar bounds.
 */
export function parseWw1PublicationDate(raw: string): GenealogyDate | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null' || !/[\p{L}\p{N}]/u.test(trimmed)) {
    return undefined;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(trimmed);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (year >= 1914 && year <= 1925 && isValidCalendarDate(year, month, day)) {
      return { raw: trimmed, year, month, day };
    }
  }
  return { raw: trimmed };
}

/**
 * Parse `Geburtsdatum` without fabricating missing years.
 *
 * - `D.M.YY`: `<= 05` resolves to `1900 + YY`; `>= 40` resolves to `1800 + YY`; ambiguous `06..39` stays `{ raw }` only.
 * - `D.M.YYYY` (or ISO `YYYY-MM-DD`): accepted within `1820..1910` after calendar validation.
 * - Yearless `D.M.` (or `D.M`): preserves `month` and `day` with no `year`.
 * - Malformed or out-of-range strings stay `{ raw }` only.
 */
export function parseWw1BirthDate(raw: string): GenealogyDate | undefined {
  const trimmed = raw.trim();
  if (!trimmed || !/[\p{L}\p{N}]/u.test(trimmed)) return undefined;

  const full = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/u.exec(trimmed);
  if (full) {
    const day = Number(full[1]);
    const month = Number(full[2]);
    const year = Number(full[3]);
    if (year >= 1820 && year <= 1910 && isValidCalendarDate(year, month, day)) {
      return { raw: trimmed, year, month, day };
    }
    return { raw: trimmed };
  }

  const twoDigit = /^(\d{1,2})\.(\d{1,2})\.(\d{2})$/u.exec(trimmed);
  if (twoDigit) {
    const day = Number(twoDigit[1]);
    const month = Number(twoDigit[2]);
    const yy = Number(twoDigit[3]);
    const year = yy <= 5 ? 1900 + yy : yy >= 40 ? 1800 + yy : undefined;
    if (year !== undefined && isValidCalendarDate(year, month, day)) {
      return { raw: trimmed, year, month, day };
    }
    return { raw: trimmed };
  }

  const yearless = /^(\d{1,2})\.(\d{1,2})\.?$/u.exec(trimmed);
  if (yearless) {
    const day = Number(yearless[1]);
    const month = Number(yearless[2]);
    // Check day against a leap year (2000) so `29.2.` is accepted while `31.2.` stays raw.
    if (isValidCalendarDate(2000, month, day)) {
      return { raw: trimmed, month, day };
    }
    return { raw: trimmed };
  }

  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(trimmed);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (year >= 1820 && year <= 1910 && isValidCalendarDate(year, month, day)) {
      return { raw: trimmed, year, month, day };
    }
    return { raw: trimmed };
  }

  const yearOnly = /^(\d{4})$/u.exec(trimmed);
  if (yearOnly) {
    const year = Number(yearOnly[1]);
    if (year >= 1820 && year <= 1910) return { raw: trimmed, year };
    return { raw: trimmed };
  }

  return { raw: trimmed };
}

/**
 * Expand a printed German name or place into indexable spelling variants: the printed text with
 * `{korr.: ...}` markers removed, the corrected spelling(s), and `ß -> ss` equivalents. Never indexes
 * the literal `korr` tag.
 */
function textVariants(text: string): string[] {
  const variants = new Set<string>();
  const add = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    variants.add(trimmed);
    if (/[ßẞ]/u.test(trimmed)) variants.add(trimmed.replace(/[ßẞ]/gu, 'ss'));
  };

  if (!text.includes('{')) {
    add(text);
    return [...variants];
  }

  const hasMidWord = midWordCorrection.test(text);
  const printed = text
    .replace(correctionTag, hasMidWord ? '' : ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  add(printed);

  if (hasMidWord) {
    add(text.replace(correctionTag, '$1').replace(/\s+/gu, ' '));
  } else {
    add(text.replace(precededCorrection, '$1').replace(correctionTag, ' ').replace(/\s+/gu, ' '));
    for (const match of text.matchAll(correctionTag)) {
      if (match[1]) add(match[1]);
    }
  }

  return [...variants];
}

function surnameVariantsIndex(surname: string): string {
  const tokens = textVariants(surname).flatMap((variant) => surnameIndex(variant).split(' '));
  return [...new Set(tokens)].filter(Boolean).join(' ');
}

function cleanField(values: Record<string, string>, column: EntryColumn): string {
  const text = (values[column] ?? '').trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : '';
}

/**
 * Project one `eingabe-verlustlisten.csv` row into a `ProjectedRow`.
 * Drops unnamed entries and CompGen DES undeletable-duplicate rows (`nicht löschbare Dublette`).
 */
export function projectWw1Row(
  values: Record<string, string>,
  pageUrls?: ReadonlyMap<string, string>,
): ProjectedRow | undefined {
  const firstname = cleanField(values, 'firstname');
  const lastname = cleanField(values, 'lastname');
  const rawRank = cleanField(values, 'Dienstgrad');
  const rawRemark = cleanField(values, 'Bemerk.');
  const ort = cleanField(values, 'Ort');
  const unit = cleanField(values, 'Reg. o.ä.');

  if (
    duplicateMarkerPattern.test(lastname) ||
    duplicateMarkerPattern.test(firstname) ||
    duplicateMarkerPattern.test(rawRank) ||
    duplicateMarkerPattern.test(rawRemark) ||
    duplicateMarkerPattern.test(ort) ||
    duplicateMarkerPattern.test(unit)
  ) {
    return undefined;
  }

  if (!firstname && !lastname) return undefined;

  const eventDate = parseWw1PublicationDate(values.Datum ?? '');
  const birthDate = parseWw1BirthDate(values.Geburtsdatum ?? '');
  const rawStatus = cleanField(values, 'Status');
  const status = statusLabels.get(rawStatus.toLowerCase()) ?? rawStatus;
  const rank = unassignedRankPattern.test(rawRank) ? '' : rawRank;
  const page = cleanField(values, 'page');
  const url = page ? pageUrls?.get(page) : undefined;
  const isRemarkFlag = pageRemarkFlags.has(rawRemark.toLowerCase());

  return {
    first: wordsIndex(...textVariants(firstname)),
    last: surnameVariantsIndex(lastname),
    place: wordsIndex(...textVariants(ort)),
    record: {
      record_type: 'casualty list',
      persons: [{ name: [firstname, lastname].filter(Boolean).join(' '), role: 'soldier' }],
      ...(eventDate && { event_date: eventDate }),
      ...(ort && { event_place: ort }),
      ...(url && { url }),
      details: present({
        date_refers_to: eventDate ? 'publication date' : undefined,
        birth_date: dated(birthDate),
        status,
        rank,
        unit,
        issue: cleanField(values, 'Ausgabe'),
        list: cleanField(values, 'Liste'),
        page,
        gov_id: cleanField(values, 'GOV-Id'),
        page_remarks: isRemarkFlag ? true : undefined,
        remarks: isRemarkFlag ? undefined : rawRemark,
        entry_id: cleanField(values, 'id'),
      }),
    },
  };
}

/** Standalone `RowReader` for `de_ww1_casualties` (declares reviewed columns for `allowedColumns`). */
export const deWw1Reader: RowReader = rowReader(entryColumns, (read) => {
  const values: Record<string, string> = Object.create(null);
  for (const column of entryColumns) values[column] = read(column);
  return projectWw1Row(values);
});

async function* readFileRows(
  file: MirrorFile,
  chunks: AsyncIterable<Uint8Array>,
  { signal }: Parameters<FileRowsProducer>[2],
): AsyncGenerator<ProjectedRow | undefined> {
  const signatureFor = (layout: DeWw1Layout): string =>
    lookupLayoutSignature(layout) ?? deWw1Layouts[layout];

  const archive = await bufferCheckedFile(file, chunks);
  signal.throwIfAborted();

  const pageUrls = new Map<string, string>();
  for await (const read of csvRows(
    zipMember(archive, pagesMember),
    {
      name: pagesMember,
      signature: signatureFor('de_ww1_pages'),
      dialect: deWw1Dialect,
    },
    pageColumnSet,
    signal,
  )) {
    const row = read();
    const page = row.name?.trim();
    const url = row.url ? parseWw1ScanUrl(row.url) : undefined;
    if (page && url) pageUrls.set(page, url);
  }

  for await (const read of csvRows(
    zipMember(archive, entriesMember),
    {
      name: entriesMember,
      signature: signatureFor('de_ww1_casualties'),
      dialect: deWw1Dialect,
    },
    entryColumnSet,
    signal,
  )) {
    yield projectWw1Row(read(), pageUrls);
  }
}

/** Store sync hook for `de_ww1_casualties` (`registerSourceHook('de_ww1_casualties', deWw1Hook)`). */
export const deWw1Hook: SourceStoreHook = {
  readFileRows,
};
