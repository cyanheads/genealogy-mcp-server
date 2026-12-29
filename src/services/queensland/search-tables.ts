/**
 * @fileoverview Search every table of a Queensland State Archives source with one SQL query to the
 * Queensland open data portal.
 * @module services/queensland/search-tables
 */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, McpError, serializationError } from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { requiredWords, surnameSpacings } from '../genealogy/name-folding.js';
import {
  birthYearRange,
  cutoffNotice,
  estimatedBirthNotice,
  toRecordPage,
  undatedFilterNotice,
  yearRangeText,
} from '../genealogy/record-page.js';
import type {
  GenealogyDate,
  GenealogyRecord,
  RecordPage,
  RecordQuery,
} from '../genealogy/records.js';
import { readPartialDate } from '../genealogy/source-date.js';
import { requestJson } from '../genealogy/upstream.js';
import { type Columns, portal, type Table, type TableGroup, tableGroups } from './tables.js';

const pacer = createPacer({
  name: portal,
  maxConcurrent: 3,
  minStartGapMs: 50,
  maxQueueDepth: 100,
});

const rowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
type Row = z.infer<typeof rowSchema>;
/** `t` is the table's position in its group, `r` the whole row as JSON text and `n` the match count. */
const replySchema = z.object({
  result: z.object({
    records: z.array(z.object({ t: z.number(), r: z.string(), n: z.number() })),
  }),
});
const countSchema = z.object({
  result: z.object({ records: z.tuple([z.object({ n: z.number() })]) }),
});

const layoutChanged = () =>
  serializationError(`${portal} changed the layout of a Queensland State Archives index.`, {
    reason: 'invalid_response',
    retryable: false,
  });

/**
 * Whole words as a Postgres pattern, whatever stands between them. Folded words hold letters and digits
 * only, which need no escape.
 */
const anyGap = (words: string) => words.replaceAll(' ', '\\W*');
const phrase = (words: string) => `\\m${anyGap(words)}\\M`;
/** A surname in any spacing: `O'Brien` finds `O'BRIEN`, `OBRIEN` and `O BRIEN`. */
const surnamePattern = (surname: string) =>
  `\\m(${[...new Set(surnameSpacings(surname).map(anyGap))].join('|')})\\M`;

/** Text without apostrophes and the accents these indexes use. The patterns ignore case. */
const plain = (column: string) => `translate(${column},'ÄÅÉÖØÜ\`''’','AAEOOU')`;
const matches = (column: string, pattern: string) => `${plain(column)} ~* '${pattern}'`;

/** What introduces another name of the person in the notes: `or SMYTH`, `alias John SMITH`, `see SMYTHE`. */
const alias = '\\m(or|alias|see|nee)\\M';

/** Column `o` marks entries under the surname itself, which come before those that only note it. */
function nameQuery({ first_name: first, last_name: last }: RecordQuery) {
  if (!last) return { indexed: 'true', where: matches('g', phrase(requiredWords(first ?? ''))) };
  const surname = surnamePattern(last);
  const indexed = matches('l', surname);
  if (!first) return { indexed, where: `(o OR ${matches('m', `${alias}.*${surname}`)})` };
  const given = phrase(requiredWords(first));
  const where = `(${matches('g', given)} AND (o OR ${matches('m', `${alias}\\W+${surname}`)}) OR ${matches('m', `${alias}.*${given}.*${surname}`)})`;
  return { indexed, where };
}

const fourDigits = (year: number) => String(Math.min(9999, Math.max(0, year))).padStart(4, '0');

/** Years are compared as four-digit text. Blank or missing years sort out or evaluate NULL. */
function yearClause(
  { year_from: from, year_to: to }: RecordQuery,
  cutoff: number | undefined,
  spans: boolean,
) {
  if (from === undefined && to === undefined && cutoff === undefined) return [];
  const first = fourDigits(from ?? 0);
  const last = fourDigits(Math.min(to ?? 9999, cutoff ?? 9999));
  if (!spans) return [`y BETWEEN '${first}' AND '${last}'`];
  return [
    `y<='${last}' AND z>='${first}'${cutoff === undefined ? '' : ` AND z<='${fourDigits(cutoff)}'`}`,
  ];
}

/** Someone aged `a` in year `y` was born in year `y - a` or the one before. */
function birthClause({ birth_year_from: from, birth_year_to: to }: RecordQuery) {
  if (from === undefined && to === undefined) return [];
  return [
    `CASE WHEN a ~ '^\\d{1,3}$' AND y ~ '^\\d{4}$' THEN y::int-a::int END BETWEEN ${from ?? 0} AND ${(to ?? 9999) + 1}`,
  ];
}

const text = (column: string) => `"${column}"::text`;
/** The first four-digit number of a text or date column, or NULL when none is present. */
const yearOf = (column: string) =>
  `CASE WHEN ${text(column)} ~ '\\d{4}' THEN regexp_replace(${text(column)},'^.*?(\\d{4}).*$','\\1') END`;

/** The rows of every table under short common names. Only filtered columns are selected, to keep the address short. */
function unionOf(group: TableGroup, input: RecordQuery, spans: boolean) {
  const byShip = input.ship !== undefined;
  const byBirth = input.birth_year_from !== undefined || input.birth_year_to !== undefined;
  const optional = (column: string | undefined) => (column ? text(column) : 'NULL');
  return group.tables
    .map(({ id, columns }, position) => {
      const { age, given, notes, ship, span, surname, year, yearFrom } = columns;
      const startYear = span
        ? `coalesce(${yearOf(span[0])},${yearOf(span[1])})`
        : yearFrom
          ? yearOf(yearFrom)
          : optional(year);
      const endYear = span
        ? `coalesce(${yearOf(span[1])},${yearOf(span[0])})`
        : yearFrom
          ? yearOf(yearFrom)
          : optional(year);
      const selected = [
        `${position} t`,
        '_id',
        `${text(surname)} l`,
        `${text(given)} g`,
        `${optional(notes)} m`,
        `${startYear} y`,
        ...(spans ? [`${endYear} z`] : []),
        ...(byShip ? [`${optional(ship)} s`] : []),
        ...(byBirth ? [`${optional(age)} a`] : []),
        'row_to_json(x) r',
      ];
      return `SELECT ${selected.join(',')} FROM "${id}" x`;
    })
    .join(' UNION ALL ');
}

/** The portal refuses addresses over 8,192 characters, so only what would change the query is escaped. */
function queryUrl(sql: string) {
  const url = new URL(`https://${portal}/api/3/action/datastore_search_sql`);
  url.search = `sql=${sql.replaceAll('%', '%25').replaceAll('+', '%2B').replaceAll('&', '%26').replaceAll(' ', '+')}`;
  return url;
}

/** Run a query. The portal answers one that names a missing column with 409, a missing table with 404. */
async function runQuery(sql: string, signal: AbortSignal) {
  try {
    return await requestJson(queryUrl(sql), pacer, signal, portal);
  } catch (error) {
    if (error instanceof McpError && (error.data?.status === 409 || error.data?.status === 404))
      throw layoutChanged();
    throw error;
  }
}

/** The text of a mapped column. Throws when the table no longer has it. */
function cell(row: Row, column: string) {
  const value = row[column];
  if (value === undefined) throw layoutChanged();
  return String(value ?? '')
    .replace(/\s+/gu, ' ')
    .trim();
}
const optionalCell = (row: Row, column: string | undefined) =>
  column === undefined ? '' : cell(row, column);

/** `1886/08/03`, `1939-05-28T00:00:00`, `1901-09-17 00:00:00` or `28/05/1939`, day first. */
function readDate(raw: string): GenealogyDate {
  const stated = raw.replace(/[T ]00:00:00$/u, '');
  const dayFirst = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(stated);
  const [, day = '', month = '', year = ''] = dayFirst ?? [];
  const iso = dayFirst
    ? `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
    : stated.replaceAll('/', '-');
  return { ...readPartialDate(iso), raw: stated };
}

/** The event date with the year the index files it under, which is the year a search filters on. */
function eventDate(row: Row, columns: Columns): GenealogyDate | undefined {
  const indexed = optionalCell(row, columns.year);
  const extracted = /(\d{4})/u.exec(optionalCell(row, columns.yearFrom))?.[1];
  const yearText = /^\d{4}$/u.test(indexed) ? indexed : extracted;
  const year = yearText ? Number(yearText) : undefined;
  const raw = optionalCell(row, columns.date);
  if (!raw)
    return year === undefined || yearText === undefined ? undefined : { raw: yearText, year };
  const date = readDate(raw);
  if (year === undefined || date.year === year) return date;
  return { raw: date.raw, year, status: `indexed under ${year}` };
}

/** The dates of a file. Whole years come as 1 January to 31 December, or as 1 January twice. */
function fileDate(
  row: Row,
  [startColumn, endColumn]: NonNullable<Columns['span']>,
): GenealogyDate | undefined {
  const startRaw = cell(row, startColumn);
  const endRaw = cell(row, endColumn);
  if (!startRaw && !endRaw) return undefined;
  if (!startRaw) return readDate(endRaw);
  if (!endRaw) return readDate(startRaw);
  const start = readDate(startRaw);
  const end = readDate(endRaw);
  const wholeYears =
    start.month === 1 && start.day === 1 && (end.day === 1 ? end.month === 1 : end.month === 12);
  const [from, to] = wholeYears ? [String(start.year), String(end.year)] : [start.raw, end.raw];
  if (from === to) return wholeYears ? { raw: from, year: start.year } : start;
  return {
    raw: `${from} to ${to}`,
    ...(start.year !== undefined && start.year === end.year && { year: start.year }),
    status: 'span of the file or volume',
  };
}

/** Columns shown elsewhere in the record, or the same text in every row of a table. */
const hiddenLabels = new Set([
  'description',
  'did_number',
  'digital_image_id',
  'full_text',
  'id',
  'index_description',
  'item_id',
  'new_pr_id',
  'prev_item_id',
  'qsa_item_id',
  'year',
]);

/** `QSA Ref` as `archive_reference`, `Dept No` as `dept_number`, `Mfilm No` or `M/film no` as `microfilm`. */
function labelOf(column: string) {
  const label = column
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '_')
    .replace(/^_|_$/gu, '');
  if (label === 'qsa_ref') return 'archive_reference';
  if (label === 'series_id') return 'series';
  if (label === 'index_name') return 'index';
  return label
    .replace(/^m(?:icro|_)?film(?:_no)?/u, 'microfilm')
    .replace(/(?<![a-z])no$/u, 'number');
}

function details(group: TableGroup, { columns }: Table, row: Row, event?: GenealogyDate) {
  const found: GenealogyRecord['details'] = { publisher: group.source.descriptor.publisher };
  const mapped = new Set<string>(
    [
      columns.date,
      columns.given,
      columns.image,
      columns.link,
      columns.role,
      columns.surname,
      ...(columns.span ?? []),
    ].filter((column) => column !== undefined),
  );
  for (const column of Object.keys(row)) {
    const label = labelOf(column);
    if (mapped.has(column) || hiddenLabels.has(label)) continue;
    const value = cell(row, column);
    if (value) found[label] = label === 'series' && /^\d+$/u.test(value) ? `S${value}` : value;
  }
  const age = optionalCell(row, columns.age);
  if (/^\d{1,3}$/u.test(age) && event?.year)
    found.estimated_birth_year = yearRangeText(birthYearRange(event.year, Number(age)));
  const image = optionalCell(row, columns.image);
  if (URL.canParse(image)) found.page_image = image;
  return found;
}

function toRecord(group: TableGroup, table: Table, row: Row): GenealogyRecord {
  const { columns, place } = table;
  const { descriptor } = group.source;
  const event = columns.span ? fileDate(row, columns.span) : eventDate(row, columns);
  if (event && columns.date === 'Date of Conviction') event.status = 'date of conviction';
  const item =
    /(\d+)$/u.exec(cell(row, columns.link))?.[1] ??
    (row['Item ID'] !== undefined ? /(\d+)$/u.exec(cell(row, 'Item ID'))?.[1] : undefined);
  const name = [cell(row, columns.given), cell(row, columns.surname)].filter(Boolean).join(' ');
  return {
    record_type: table.recordType ?? descriptor.kind,
    persons: [{ name, role: optionalCell(row, columns.role).toLowerCase() || group.role }],
    event_date: event,
    event_place: typeof place === 'object' ? cell(row, place.column) || undefined : place,
    details: details(group, table, row, event),
    url: item ? `https://www.archivessearch.qld.gov.au/items/ITM${item}` : descriptor.url,
  };
}

function readRow(json: string) {
  try {
    return rowSchema.parse(JSON.parse(json));
  } catch {
    throw layoutChanged();
  }
}

/** Page and count come from one query over every table. */
export async function searchTables(
  input: RecordQuery,
  signal: AbortSignal,
  cutoff: number | undefined,
): Promise<RecordPage> {
  const group = tableGroups.find(({ source }) => source.descriptor.id === input.source);
  if (!group) throw invalidParams('Unknown Queensland State Archives source.');
  const spans = group.tables.some(({ columns }) => columns.span);
  const name = nameQuery(input);
  const birth = birthClause(input);
  const from = `FROM (SELECT *,${name.indexed} o FROM (${unionOf(group, input, spans)}) u) q WHERE ${[
    name.where,
    ...yearClause(input, cutoff, spans),
    ...(input.ship ? [matches('s', phrase(requiredWords(input.ship)))] : []),
    ...birth,
  ].join(' AND ')}`;
  const reply = replySchema.parse(
    await runQuery(
      `SELECT t,_id,r,count(*) OVER() n ${from} ORDER BY o DESC NULLS LAST,t,_id LIMIT ${input.limit} OFFSET ${input.offset}`,
      signal,
    ),
  );
  const { records } = reply.result;
  // Rows carry the count, so a page past the last match needs its own.
  const total =
    records[0]?.n ??
    (input.offset
      ? countSchema.parse(await runQuery(`SELECT count(*) n ${from}`, signal)).result.records[0].n
      : 0);
  const notices: string[] = [];
  if (cutoff !== undefined) notices.push(cutoffNotice(cutoff));
  if (input.year_from !== undefined || input.year_to !== undefined)
    notices.push(undatedFilterNotice);
  if (birth.length) notices.push(estimatedBirthNotice);
  return toRecordPage(input, {
    total,
    records: records.map(({ t, r }) => {
      const table = group.tables[t];
      if (!table) throw layoutChanged();
      return toRecord(group, table, readRow(r));
    }),
    asOf: undefined,
    notices,
  });
}
