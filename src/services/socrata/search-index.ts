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
const metadataTtlMs = 86_400_000;
const metadataTimeoutMs = 3_000;
const metadataCache = new Map<string, { fetched: number; asOf: string }>();
const metadataInFlight = new Map<string, Promise<string | undefined>>();
const metadataSchema = z.object({ rowsUpdatedAt: z.number().finite().positive() });

const rowSchema = z.array(
  z.record(
    z.string(),
    z.union([z.string(), z.object({ url: z.string(), description: z.string().optional() })]),
  ),
);
const countSchema = z.tuple([z.object({ matches: z.string().regex(/^\d+$/) })]);
type Row = z.infer<typeof rowSchema>[number];
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Read `rowsUpdatedAt` from a Socrata view metadata URL, cached 24h per dataset. Runs outside the
 * search pacer with its own 3s timeout and no retry, coalescing concurrent reads without letting
 * one caller's abort fail another. Never caches failures.
 */
export async function datasetAsOf(index: Index, signal: AbortSignal): Promise<string | undefined> {
  signal.throwIfAborted();
  const cached = metadataCache.get(index.id);
  if (cached && Date.now() - cached.fetched < metadataTtlMs) return cached.asOf;
  let pending = metadataInFlight.get(index.id);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await fetch(new URL(datasetMetadataUrl(index)), {
          signal: AbortSignal.timeout(metadataTimeoutMs),
          redirect: 'manual',
          headers: {
            Accept: 'application/json',
            'User-Agent':
              'genealogy-mcp-server (https://github.com/cyanheads/genealogy-mcp-server)',
          },
        });
        if (!res.ok) {
          await res.body?.cancel();
          return cached?.asOf;
        }
        const parsed = metadataSchema.safeParse(await res.json());
        if (!parsed.success) return cached?.asOf;
        const asOf = new Date(parsed.data.rowsUpdatedAt * 1000).toISOString().slice(0, 10);
        metadataCache.set(index.id, { fetched: Date.now(), asOf });
        return asOf;
      } catch {
        return cached?.asOf;
      } finally {
        metadataInFlight.delete(index.id);
      }
    })();
    metadataInFlight.set(index.id, pending);
  }
  return await new Promise<string | undefined>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/** Resolve the live or cached `as_of` date for a Socrata source ID. */
export function socrataAsOf(sourceId: string, signal: AbortSignal): Promise<string | undefined> {
  const index = indexes.find((entry) => entry.id === sourceId);
  return index ? datasetAsOf(index, signal) : Promise.resolve(undefined);
}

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
const nonNfdLatin: ReadonlyArray<readonly [RegExp, string]> = [
  [/Ø/gu, 'O'],
  [/ø/gu, 'o'],
  [/Ł/gu, 'L'],
  [/ł/gu, 'l'],
  [/[ĐÐ]/gu, 'D'],
  [/[đð]/gu, 'd'],
  [/Æ/gu, 'AE'],
  [/æ/gu, 'ae'],
  [/Œ/gu, 'OE'],
  [/œ/gu, 'oe'],
  [/Þ/gu, 'TH'],
  [/þ/gu, 'th'],
  [/ß/gu, 'ss'],
];
function foldLatin(value: string): string {
  let out = value;
  for (const [pattern, replacement] of nonNfdLatin) out = out.replace(pattern, replacement);
  return out.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
}
function foldSurname(value: string): string {
  return foldLatin(value).replace(/['’`\-.,\s]/gu, '');
}
const surnameSuffixes = ['JR', 'SR', 'II', 'III', 'IV'] as const;
const suffixPatterns = ['% JR', '% JR.', '% SR', '% SR.', '% II', '% III', '% IV'] as const;

function foldSurnameColumn(column: string) {
  return `replace(replace(replace(replace(replace(replace(replace(unaccent(upper(${column})),'''',''),'’',''),'\`',''),'-',''),'.',''),',',''),' ','')`;
}

function matchesSurname(column: string, surname: string) {
  const trimmed = surname.trim();
  const folded = foldSurname(trimmed);
  if (!folded) return matches(column, trimmed);
  const fCol = foldSurnameColumn(column);
  const targets = [folded, ...surnameSuffixes.map((s) => `${folded}${s}`)].map(literal).join(', ');
  const suffixEnds = suffixPatterns
    .map((pat) => `upper(${column}) like ${literal(pat)}`)
    .join(' OR ');
  const base = `(${fCol} in (${targets}) AND (${fCol} = ${literal(folded)} OR ${suffixEnds}))`;
  const rawUpper = trimmed.toUpperCase();
  if (rawUpper !== foldLatin(trimmed))
    return `(${base} OR upper(${column}) = ${literal(rawUpper)})`;
  return base;
}

function givenNameClause(normalized: string, value: string) {
  const term = literal(`${value} `);
  // SoQL starts_with treats percent and underscore in its argument as wildcards.
  return `(${normalized} = ${literal(value)} OR substring(${normalized},1,length(${term})) = ${term})`;
}

function matchesGivenName(column: string, name: string) {
  const trimmed = name.trim();
  const folded = foldLatin(trimmed.replace(/[’‘]/gu, "'"));
  const rawUpper = trimmed.toUpperCase();
  const normalized = `upper(trim(${column}))`;
  const primary = givenNameClause(normalized, folded);
  if (rawUpper !== folded) return `(${primary} OR ${givenNameClause(normalized, rawUpper)})`;
  return primary;
}

function fourDigitYearPredicate(expr: string, lo: string, hi: string) {
  const digits = [1, 2, 3, 4]
    .map((n) => `substring(${expr},${n},1) between '0' and '9'`)
    .join(' AND ');
  return `(${expr} between ${literal(lo)} and ${literal(hi)} AND ${digits})`;
}

function birthDateYearPredicate(column: string, lo: string, hi: string) {
  const trimmed = `trim(${column})`;
  return `((length(${trimmed}) = 10 AND ${fourDigitYearPredicate(`substring(${trimmed},7,4)`, lo, hi)}) OR (length(${trimmed}) = 7 AND ${fourDigitYearPredicate(`substring(${trimmed},4,4)`, lo, hi)}) OR (length(${trimmed}) = 4 AND ${fourDigitYearPredicate(trimmed, lo, hi)}))`;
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
    // NYC publishes unpadded surnames; folding handles apostrophes, spaces, punctuation, accents, and suffixes.
    const parties = index.parties.map((p) =>
      [
        input.first_name && matchesGivenName(p.first, input.first_name),
        input.last_name &&
          matchesSurname(index.nycVital ? p.last : `trim(${p.last})`, input.last_name),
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
    const trimmed = place.trim();
    const stateCode =
      index.id === 'va_gravesites' ? usStateCodes.get(trimmed.toUpperCase()) : undefined;
    const places = index.places.map((col) =>
      matches(col, col === 'state' ? (stateCode ?? trimmed) : trimmed),
    );
    if (index.id === 'va_gravesites') {
      const comma = trimmed.lastIndexOf(',');
      if (comma > 0) {
        const cityPart = trimmed.slice(0, comma).trim();
        const tailPart = trimmed.slice(comma + 1).trim();
        if (cityPart && tailPart) {
          const tailState = usStateCodes.get(tailPart.toUpperCase()) ?? tailPart;
          places.push(`(${matches('city', cityPart)} AND ${matches('state', tailState)})`);
        }
      }
    }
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
  if (
    index.birthDate &&
    (input.birth_year_from !== undefined || input.birth_year_to !== undefined)
  ) {
    const bLo = String(input.birth_year_from ?? 1).padStart(4, '0');
    const bHi = String(input.birth_year_to ?? 9999).padStart(4, '0');
    parts.push(birthDateYearPredicate(index.birthDate, bLo, bHi));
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
  if (index.birthDate && (input.birth_year_from !== undefined || input.birth_year_to !== undefined))
    notices.push('Birth-year filtering excludes index rows without a recorded birth year.');
  const where = predicate(index, input, input.year_from, upper);
  const columns = new Set(
    index.parties.flatMap((p) =>
      [p.first, p.middle, p.last, p.suffix].filter((c): c is string => Boolean(c)),
    ),
  );
  for (const c of [index.date, ...index.places, ...index.detail]) columns.add(c);
  // Read dataset metadata alongside search on its own timeout and outside the search pacer.
  const asOfPromise = datasetAsOf(index, signal).catch(() => undefined);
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
  const asOf = await asOfPromise;
  if (!rows.length)
    notices.push(
      total
        ? 'Offset is past the last visible match. Restart at offset 0.'
        : 'No matching entries in this index. Try a wider year range or fewer name or place filters.',
    );
  const next = input.offset + rows.length;
  const hasMore = rows.length > 0 && next < total;
  return {
    source: index.id,
    offset: input.offset,
    limit,
    ...(asOf !== undefined && { as_of: asOf }),
    total,
    records: rows.map((row) => normalize(index, row, protectedMode)),
    has_more: hasMore,
    next_offset: hasMore ? next : undefined,
    notices,
  };
}
