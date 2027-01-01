/**
 * @fileoverview Search one group of Public Record Office Victoria series through its Solr API.
 * @module services/prov/search-series
 */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, serializationError } from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import {
  commaParts,
  spacedWords,
  surnameMatcher,
  surnameSpacings,
} from '../genealogy/name-folding.js';
import {
  birthYearRange,
  cutoffNotice,
  estimatedBirthNotice,
  recordedBirthNotice,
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
import { allSeries, type Series, seriesUrl } from './series.js';
import { trialFields, trialReader } from './trial-brief.js';

const host = 'api.prov.vic.gov.au';
const pacer = createPacer({ name: host, maxConcurrent: 3, minStartGapMs: 50, maxQueueDepth: 100 });

/** Surname, given names, residence and occupation of the batches without labels. */
const numbered = {
  family_name: 'description.a1_description_2',
  given_name: 'description.a1_description_3',
  residence: 'description.a1_description_4',
  occupation: 'description.a1_description_5',
} as const;

const docSchema = z.record(z.string(), z.unknown());
const replySchema = z.object({
  response: z.object({ numFound: z.number().int().nonnegative(), docs: z.array(docSchema) }),
});
type Doc = z.infer<typeof docSchema>;

/** A field equal to one of several phrases. Phrases hold only folded letters, digits and spaces. */
const phrases = (field: string, values: readonly string[]) =>
  `${field}:(${values.map((value) => `"${value}"`).join(' OR ')})`;

function nameClause(series: Series, { first_name: first, last_name: last }: RecordQuery) {
  const party = (surname: string, given: string) =>
    [last && phrases(surname, surnameSpacings(last)), first && phrases(given, [spacedWords(first)])]
      .filter(Boolean)
      .join(' AND ');
  if (series.source.descriptor.id === 'vic_criminal_trials')
    return `category:Item AND (${trialFields.map((field) => `(${party(field, field)})`).join(' OR ')})`;
  return `(${[
    party('family_name', 'given_name'),
    ...(series.alias ? [party(series.alias, series.alias)] : []),
    // `blue slip` and `see also` cards have no given-name field.
    ...(series.unlabeled
      ? [`${party(numbered.family_name, numbered.given_name)} AND ${numbered.given_name}:*`]
      : []),
  ]
    .map((clause) => `(${clause})`)
    .join(' OR ')})`;
}

function placeClause(series: Series, place: string) {
  const fields = [...series.places, ...(series.unlabeled ? [numbered.residence] : [])];
  return commaParts(place).map(
    (part) => `(${fields.map((field) => phrases(field, [spacedWords(part)])).join(' OR ')})`,
  );
}

/** Text dates start with the year, so `1886` through `1886-99` covers `1886`, `1886-05` and `1886-05-01`. */
const textYears = (field: string, from: number | string, to: number | string) =>
  `${field}:[${from} TO ${to}-99]`;

/** Undated files are stored as running from 1753 to 3000, which would match every range. */
const undatedStart = 1753;

function yearClause(series: Series, from?: number, to?: number, cutoff?: number) {
  if (from === undefined && to === undefined && cutoff === undefined) return [];
  const last = cutoff === undefined ? to : Math.min(to ?? cutoff, cutoff);
  const span = [
    `date_range:[${from ?? '*'} TO ${last ?? '*'}]`,
    `NOT start_dt:${undatedStart}`,
    // Someone in a volume that runs past the cutoff can belong to its later years.
    ...(cutoff === undefined ? [] : [`end_dt:[* TO ${cutoff}]`]),
    ...series.dates.map((field) => `NOT ${field}:*`),
  ].join(' AND ');
  return [
    `(${[...series.dates.map((field) => textYears(field, from ?? 0, last ?? 9999)), `(${span})`].join(' OR ')})`,
  ];
}

/**
 * Passengers whose age allows a birth in the range. A person aged `n` was born `n` or `n + 1` years
 * before. Ages are text, so two-digit ages take a range for each year of travel, and `??` keeps a
 * `5` out of `49` to `54`. Each single-digit age, and `I` for an infant, takes one span of years.
 * Spaces mean OR. The archive refuses an address over about 7,700 characters, so clauses stay short.
 */
function ageClause(series: Series, age: NonNullable<Series['age']>, input: RecordQuery) {
  const { year_from: firstCovered = 0, year_to: lastCovered = 0 } = series.source.descriptor;
  const bornFrom = input.birth_year_from ?? 0;
  const bornTo = input.birth_year_to ?? lastCovered;
  const first = Math.max(firstCovered, input.year_from ?? 0, bornFrom);
  const last = Math.min(lastCovered, input.year_to ?? lastCovered, bornTo + 100);
  const travelled = (from: number, to: number) =>
    series.dates.includes(age.year)
      ? textYears(age.year, from, to)
      : `${age.year}:${from === to ? from : `[${from} TO ${to}]`}`;
  const young = Array.from({ length: 10 }, (_, years) => years).flatMap((years) => {
    const from = Math.max(first, bornFrom + years);
    const to = Math.min(last, bornTo + years + 1);
    const written = years ? years : '(0 I)';
    return from <= to ? `(${age.field}:${written} AND ${travelled(from, to)})` : [];
  });
  // Neighboring years with the same ages share a clause, so a wide range needs only a few.
  const older = new Map<string, readonly [from: number, to: number]>();
  for (let year = Math.max(first, bornFrom + 10); year <= last; year++) {
    const youngest = Math.max(10, year - bornTo - 1);
    const oldest = Math.min(99, year - bornFrom);
    if (youngest > oldest) continue;
    const ages = `[${youngest} TO ${oldest}]`;
    older.set(ages, [older.get(ages)?.[0] ?? year, year]);
  }
  const olderClauses = [...older].map(
    ([ages, [from, to]]) => `(${travelled(from, to)} AND ${age.field}:${ages})`,
  );
  const clauses = [
    ...young,
    ...(older.size ? [`(${age.field}:?? AND (${olderClauses.join(' ')}))`] : []),
  ];
  // No year of travel fits, so nothing can match.
  return clauses.length ? `(${clauses.join(' ')})` : `${age.field}:none`;
}

function birthClause(series: Series, input: RecordQuery) {
  const { birth_year_from: from, birth_year_to: to } = input;
  if (from === undefined && to === undefined) return [];
  if (series.age) return [ageClause(series, series.age, input)];
  return series.birthDate ? [textYears(series.birthDate, from ?? 0, to ?? 9999)] : [];
}

/** The texts of a field. The archive writes a comma inside a note as `@@@@`, and a dash for a blank. */
function texts(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap((entry) => {
    if (typeof entry !== 'string') return [];
    const shown = entry.replaceAll('@@@@', ',').replace(/\s+/gu, ' ').trim();
    return /[\p{L}\p{N}]/u.test(shown) ? [shown] : [];
  });
}

const firstText = (doc: Doc, field: string) => texts(doc[field])[0];

/** A given name such as `---- MRS` holds a title only. */
const withoutDashes = (name: string | undefined) =>
  name?.replace(/-{2,}/gu, '').trim() || undefined;

/** `1941-03-27T00:00:00Z`, `1895-08` or `1863`. Passenger lists write a month as its first day. */
function readDate(raw: string, monthOnly: boolean): GenealogyDate {
  const stated = raw.replace(/T.*$/u, '');
  const text = monthOnly ? stated.replace(/^(\d{4}-\d{2})-01$/u, '$1') : stated;
  return readPartialDate(text);
}

/** The span of a volume or file, `[1924 TO 1925]`, as `1924 to 1925`. */
function readSpan(raw: string): GenealogyDate | undefined {
  const span = /^\[(\S+) TO (\S+)\]$/u.exec(raw);
  if (!span) return readDate(raw, false);
  const [, from = '', to = ''] = span;
  if (from.startsWith(String(undatedStart))) return;
  return from === to
    ? readDate(from, false)
    : { raw: `${from} to ${to}`, status: 'span of the file or volume' };
}

function eventDate(series: Series, doc: Doc): GenealogyDate | undefined {
  for (const field of series.dates) {
    const raw = firstText(doc, field);
    if (raw) return readDate(raw, series.ship !== undefined);
  }
  const grant = firstText(doc, 'date_range.date_of_grant');
  if (grant) return readDate(grant, false);
  const death = firstText(doc, 'date_range.date_of_death');
  if (death) return { ...readDate(death, false), status: 'date of death, no grant date recorded' };
  const span = firstText(doc, 'date_range');
  return span ? readSpan(span) : undefined;
}

/** Labels shown elsewhere in the record, such as the parts of a passenger's date. */
const hiddenLabels = new Set([
  'aggregate',
  'arrival_date',
  'arrival_month',
  'arrival_year',
  'date_of_arrival',
  'date_of_departure',
  'departure_month',
  'departure_year',
  'family_name',
  'filename',
  'given_name',
  'location_of_hearing',
  'month_on_film',
  'to_whom_committed',
  'year_on_film',
]);

function details(series: Series, doc: Doc, event: GenealogyDate | undefined) {
  const found: GenealogyRecord['details'] = {
    publisher: series.source.descriptor.publisher,
    citation: firstText(doc, 'citation') ?? '',
  };
  const title = firstText(doc, 'is_part_of_series.title');
  if (title) found.series = title;
  for (const [field, value] of Object.entries(doc)) {
    const label = /^(?:(?:sams\.)?description|date_range)\.(.+)$/u.exec(field)?.[1]?.toLowerCase();
    if (!label || hiddenLabels.has(label) || /^(?:a1_description|not_described)/u.test(label))
      continue;
    const [only, ...more] = texts(value).map((text) =>
      field.startsWith('date_range.') ? (readSpan(text)?.raw ?? text) : text,
    );
    if (only !== undefined) found[label] = more.length ? [only, ...more] : only;
  }
  if (series.unlabeled && !doc.family_name)
    for (const label of ['residence', 'occupation'] as const) {
      const value = firstText(doc, numbered[label]);
      if (value) found[label] = value;
    }
  const age = series.age && firstText(doc, series.age.field);
  if (age && /^\d{1,2}$/u.test(age) && event?.year)
    found.estimated_birth_year = yearRangeText(birthYearRange(event.year, Number(age)));
  const thumbnail = firstText(doc, 'iiif-thumbnail');
  if (thumbnail) found.page_image = thumbnail.replace('/full/!200,200/', '/full/!1600,1600/');
  const manifest = firstText(doc, 'iiif-manifest');
  if (manifest)
    found.digital_copy = `https://cart.cp.prov.vic.gov.au/showdigitalcopy.php?manifest=${manifest}`;
  return found;
}

function toRecord(series: Series, doc: Doc): GenealogyRecord {
  const labeled = doc.family_name !== undefined || !series.unlabeled;
  const name = [
    withoutDashes(firstText(doc, labeled ? 'given_name' : numbered.given_name)),
    withoutDashes(firstText(doc, labeled ? 'family_name' : numbered.family_name)),
  ]
    .filter(Boolean)
    .join(' ');
  const event = eventDate(series, doc);
  return {
    record_type: series.source.descriptor.kind,
    persons: [
      { name, role: series.role },
      ...texts(doc['description.to_whom_committed']).map((grantee) => ({
        name: grantee,
        role: 'granted administration',
      })),
    ],
    event_date: event,
    event_place: firstText(doc, 'description.location_of_hearing'),
    details: details(series, doc, event),
    url: seriesUrl(firstText(doc, 'series_id') ?? ''),
  };
}

/** Whether a record states the surname itself, not another word with the same stem. */
function statesSurname(series: Series, doc: Doc, surname: string) {
  const matches = surnameMatcher(surname);
  return ['family_name', numbered.family_name, series.alias ?? ''].some((field) =>
    texts(doc[field]).some(matches),
  );
}

/** Trial descriptions can mix several people. Count and page the matching files after reading names. */
async function trialPage(
  input: RecordQuery,
  url: URL,
  series: Series,
  notices: string[],
  signal: AbortSignal,
) {
  const read = trialReader(input);
  const records: GenealogyRecord[] = [];
  let total = 0;
  let at = 0;
  let ambiguous = false;
  for (;;) {
    url.searchParams.set('start', String(at));
    url.searchParams.set('rows', String(series.source.pageLimit));
    const { response } = replySchema.parse(await requestJson(url, pacer, signal, host));
    for (const doc of response.docs) {
      const date = eventDate(series, doc);
      const detail = details(series, doc, date);
      for (const [key, value] of Object.entries(doc)) {
        if (!key.startsWith('description.a1_description_')) continue;
        const values = texts(value);
        const first = values[0];
        if (first) detail[key.slice('description.'.length)] = values.length === 1 ? first : values;
      }
      const persons = read(firstText(doc, trialFields[0]), firstText(doc, trialFields[1]), detail);
      if (!persons) continue;
      if (total++ < input.offset || records.length >= input.limit) continue;
      if (!persons.length) ambiguous = true;
      records.push({
        record_type: series.source.descriptor.kind,
        persons,
        event_date: date,
        details: detail,
        url: series.source.descriptor.url,
      });
    }
    at += response.docs.length;
    if (at >= response.numFound) break;
    if (!response.docs.length)
      throw serializationError('PROV returned an incomplete trial index page.', {
        reason: 'invalid_response',
      });
  }
  if (ambiguous)
    notices.push(
      'Some descriptions list names without separators. Check the original text in details before identifying an accused person.',
    );
  return toRecordPage(input, { total, records, notices, asOf: undefined });
}

/** Search one series or group of series, respecting the active visibility window. */
export async function searchSeries(
  input: RecordQuery,
  signal: AbortSignal,
  cutoff: number | undefined,
): Promise<RecordPage> {
  const series = allSeries.find(({ source }) => source.descriptor.id === input.source);
  if (!series) throw invalidParams('Unknown Public Record Office Victoria source.');
  const url = new URL(`https://${host}/search/query`);
  // Every value is folded text or a constant, so brackets and colons can stay unescaped and short.
  url.search = Object.entries({
    wt: 'json',
    q: [
      `series_id:(${series.numbers.join(' OR ')})`,
      nameClause(series, input),
      ...(input.place ? placeClause(series, input.place) : []),
      ...(input.ship && series.ship ? [phrases(series.ship, [spacedWords(input.ship)])] : []),
      ...yearClause(series, input.year_from, input.year_to, cutoff),
      ...birthClause(series, input),
    ].join(' AND '),
    fl: 'series_id,family_name,given_name,citation,date_range,date_range.*,description.*,sams.description.*,is_part_of_series.title,iiif-manifest,iiif-thumbnail',
    sort: 'citation_sort asc,_id asc',
    start: String(input.offset),
    rows: String(input.limit),
  })
    .map(([key, value]) => `${key}=${value.replaceAll(' ', '+')}`)
    .join('&');
  const byBirth = input.birth_year_from !== undefined || input.birth_year_to !== undefined;
  const notices: string[] = [];
  if (cutoff !== undefined) notices.push(cutoffNotice(cutoff));
  if (input.year_from !== undefined || input.year_to !== undefined)
    notices.push(undatedFilterNotice);
  if (byBirth) notices.push(series.age ? estimatedBirthNotice : recordedBirthNotice);
  if (input.source === 'vic_criminal_trials') return trialPage(input, url, series, notices, signal);
  const { response } = replySchema.parse(await requestJson(url, pacer, signal, host));
  const { last_name: last } = input;
  if (last && response.docs.some((doc) => !statesSurname(series, doc, last)))
    notices.push(
      'The archive also matches surnames with the same word stem, such as William for Williams. Check the surname of each record.',
    );
  return toRecordPage(input, {
    total: response.numFound,
    records: response.docs.map((doc) => toRecord(series, doc)),
    asOf: undefined,
    notices,
  });
}
