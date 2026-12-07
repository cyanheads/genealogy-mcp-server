/** @fileoverview Query the publishing portal with a fixed projection and the same predicate for count and page. */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, serializationError } from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '../../config/server-config.js';
import type {
  GenealogyDate,
  GenealogyRecord,
  RecordPage,
  RecordQuery,
} from '../genealogy/records.js';
import { requestJson } from '../genealogy/upstream.js';
import { datasetMetadataUrl, type Index, indexes } from './indexes.js';
import { usStateCodes } from './us-state-codes.js';

const pacers = new Map(
  [...new Set(indexes.map((index) => index.portal))].map((portal) => [
    portal,
    createPacer({ name: portal, maxConcurrent: 3, minStartGapMs: 50, maxQueueDepth: 100 }),
  ]),
);
const rowSchema = z.array(
  z.record(
    z.string(),
    z.union([z.string(), z.object({ url: z.string(), description: z.string().optional() })]),
  ),
);
const countSchema = z.tuple([z.object({ matches: z.string().regex(/^\d+$/) })]);
type Row = z.infer<typeof rowSchema>[number];
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function cell(row: Row, column: string): string | undefined {
  const value = row[column];
  return typeof value === 'string' ? value.trim() || undefined : value?.url;
}
function literal(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}
function matches(column: string, value: string) {
  return `upper(${column}) = ${literal(value.trim().toUpperCase())}`;
}
function matchesGivenName(column: string, name: string) {
  const value = name.trim().toUpperCase();
  const normalized = `upper(trim(${column}))`;
  const term = literal(`${value} `);
  // SoQL starts_with treats percent and underscore in its argument as wildcards.
  return `(${normalized} = ${literal(value)} OR substring(${normalized},1,length(${term})) = ${term})`;
}
function dateValue(index: Index, row: Row): GenealogyDate | undefined {
  const raw = cell(row, index.date);
  if (!raw) return undefined;
  const yearMatch =
    index.date === 'year' || /^\d{4}(?:-|$)/u.test(raw)
      ? /^(\d{4})(?:-|$)/u.exec(raw)
      : /(\d{4})$/u.exec(raw);
  const year = yearMatch && Number(yearMatch[1]) > 0 ? Number(yearMatch[1]) : undefined;
  const iso = /^\d{4}-(\d{2})-(\d{2})/u.exec(raw);
  const us = /^(\d{1,2})\/(\d{1,2})\/\d{4}$/u.exec(raw);
  const monthRaw = iso?.[1] ?? us?.[1] ?? cell(row, 'month');
  const dayRaw = iso?.[2] ?? us?.[2] ?? cell(row, 'day');
  const month = monthRaw
    ? Number(monthRaw) || months.indexOf(monthRaw.toLowerCase().slice(0, 3)) + 1
    : undefined;
  const day = dayRaw ? Number(dayRaw) : undefined;
  return {
    raw: index.date === 'year' ? [raw, monthRaw, dayRaw].filter(Boolean).join(' ') : raw,
    year,
    month: month && month <= 12 ? month : undefined,
    day: day && day <= 31 ? day : undefined,
  };
}
function normalize(index: Index, row: Row, protectedMode: boolean): GenealogyRecord {
  const details: GenealogyRecord['details'] = {
    publisher: index.publisher,
    dataset: index.dataset,
    metadata_url: datasetMetadataUrl(index),
    ...(index.portal === 'data.cityofnewyork.us' && {
      transformation: 'Fields projected and normalized from the published NYC index.',
    }),
  };
  for (const column of index.detail) {
    if (protectedMode && column.startsWith('v_') && cell(row, 'relationship') !== 'Veteran (Self)')
      continue;
    const value = row[column];
    if (typeof value === 'string') details[column] = value;
    else if (value)
      details[column] = value.description
        ? { url: value.url, description: value.description }
        : { url: value.url };
  }
  const persons = index.parties.flatMap((party) => {
    const name = [party.first, party.middle, party.last, party.suffix]
      .flatMap((col) => (col ? (cell(row, col) ?? []) : []))
      .join(' ');
    return name ? [{ name, role: party.role }] : [];
  });
  return {
    record_type: index.kind,
    persons,
    event_date: dateValue(index, row),
    event_place: index.places.flatMap((col) => cell(row, col) ?? []).join(', ') || undefined,
    details,
    url: `https://${index.portal}/d/${index.dataset}`,
  };
}
function read(index: Index, params: Record<string, string>, signal: AbortSignal) {
  const url = new URL(`https://${index.portal}/resource/${index.dataset}.json`);
  url.search = new URLSearchParams(params).toString();
  const pacer = pacers.get(index.portal);
  if (!pacer) throw new Error('Missing Socrata portal pacer.');
  return requestJson(url, pacer, signal, index.portal);
}
function predicate(
  index: Index,
  input: RecordQuery,
  lower: number | undefined,
  upper: number | undefined,
) {
  const parts: string[] = [];
  if (input.first_name || input.last_name) {
    // NYC publishes unpadded surnames. Trimming those columns prevents indexed lookups.
    const parties = index.parties.map((p) =>
      [
        input.first_name && matchesGivenName(p.first, input.first_name),
        input.last_name && matches(index.nycVital ? p.last : `trim(${p.last})`, input.last_name),
      ]
        .filter(Boolean)
        .join(' AND '),
    );
    parts.push(`(${parties.map((p) => `(${p})`).join(' OR ')})`);
  }
  if (input.certificate_number) parts.push(`number = ${literal(input.certificate_number)}`);
  if (input.soundex) parts.push(matches('soundex', input.soundex));
  const place = input.place;
  if (place) {
    const stateCode =
      index.id === 'va_gravesites' ? usStateCodes.get(place.trim().toUpperCase()) : undefined;
    const places = index.places.map((col) =>
      matches(col, col === 'state' ? (stateCode ?? place) : place),
    );
    parts.push(`(${places.join(' OR ')})`);
  }
  if (lower !== undefined || upper !== undefined) {
    const lo = String(lower ?? 1).padStart(4, '0'),
      hi = String(upper ?? 9999).padStart(4, '0');
    parts.push(
      `${index.year} between ${index.numericYear ? lo : literal(lo)} and ${index.numericYear ? hi : literal(hi)}`,
    );
    if (!index.numericYear)
      for (let n = 1; n <= 4; n++)
        parts.push(`substring(${index.year},${n},1) between '0' and '9'`);
  }
  return parts.join(' AND ');
}
/** Names, place and page size arrive validated against this index's descriptor by the shared record search. */
export async function searchIndex(
  input: RecordQuery,
  signal: AbortSignal,
  cutoff: number | undefined,
): Promise<RecordPage> {
  const index = indexes.find((i) => i.id === input.source);
  if (!index) throw invalidParams('Unknown government record index.');
  const protectedMode = getServerConfig().withholdLiving;
  const upper = cutoff === undefined ? input.year_to : Math.min(input.year_to ?? cutoff, cutoff);
  const limit = input.limit;
  const notices: string[] = [];
  if (cutoff !== undefined)
    notices.push(`Historical privacy filtering includes known event years through ${cutoff}.`);
  const base = { source: index.id, offset: input.offset, limit, as_of: index.asOf };
  const where = predicate(index, input, input.year_from, upper);
  const columns = new Set(
    index.parties.flatMap((p) =>
      [p.first, p.middle, p.last, p.suffix].filter((c): c is string => Boolean(c)),
    ),
  );
  for (const c of [index.date, ...index.places, ...index.detail]) columns.add(c);
  // A failed read ends the search, so it also stops the concurrent read instead of leaving it retrying.
  const abandon = new AbortController();
  const reads = AbortSignal.any([signal, abandon.signal]);
  const page = (offset: number, take: number) =>
    read(
      index,
      {
        $select: [...columns].join(','),
        $where: where,
        $order: ':id',
        $limit: String(take),
        $offset: String(offset),
      },
      reads,
    ).then((x) => rowSchema.parse(x));
  let total: number;
  let rows: Row[];
  if (index.id === 'ct_divorces' && (input.year_from !== undefined || upper !== undefined)) {
    // Free-text dates can contain several competing years. Count and page only unambiguous rows.
    rows = [];
    total = 0;
    for (let upstreamOffset = 0; ; upstreamOffset += 1000) {
      const batch = await page(upstreamOffset, 1000);
      for (const row of batch) {
        const date = cell(row, index.date);
        const years = date?.match(/\b\d{4}\b/gu) ?? [];
        if (years.length !== 1 || !years[0] || !date?.endsWith(years[0])) continue;
        if (total >= input.offset && rows.length < limit) rows.push(row);
        total++;
      }
      if (batch.length < 1000) break;
    }
  } else {
    const [counts, results] = await Promise.all([
      read(index, { $select: 'count(*) as matches', $where: where }, reads),
      page(input.offset, limit),
    ]).finally(() => abandon.abort());
    total = Number(countSchema.parse(counts)[0].matches);
    if (!Number.isSafeInteger(total))
      throw serializationError('Index count exceeds the supported integer range.');
    rows = results;
  }
  if (!rows.length)
    notices.push(
      total
        ? 'Offset is past the last visible match. Restart at offset 0.'
        : 'No matching entries in this index. Try a wider year range or fewer name or place filters.',
    );
  const next = input.offset + rows.length;
  const hasMore = rows.length > 0 && next < total;
  return {
    ...base,
    total,
    records: rows.map((row) => normalize(index, row, protectedMode)),
    has_more: hasMore,
    next_offset: hasMore ? next : undefined,
    notices,
  };
}
