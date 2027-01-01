/**
 * @fileoverview Parse one reviewed CSV document into its selected, decoded columns.
 * @module services/mirror/csv-rows
 */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parse } from 'csv-parse';
import { SourceIdentityError, TransientSourceError } from './download.js';
import type { MirrorLayout } from './mirror-sources.js';

let registeredLayoutSignatures: Readonly<Record<string, string>> = Object.create(null);

/** Bind the live `layoutSignatures` object so `csvRows` resolves reviewed headers without an import cycle. */
export function bindLayoutSignatures(signatures: Readonly<Record<string, string>>): void {
  registeredLayoutSignatures = signatures;
}

/** Look up a bound layout signature by name, if registered. */
export function lookupLayoutSignature(layout: string): string | undefined {
  return Object.hasOwn(registeredLayoutSignatures, layout)
    ? registeredLayoutSignatures[layout]
    : undefined;
}

/** How a layout departs from comma-separated UTF-8 with standard quoting. */
export interface CsvDialect {
  /** Fixed column names for a headerless CSV (enforces exact column count on every row). */
  columns?: readonly string[];
  delimiter?: ',' | ';' | '\t';
  /**
   * Field text decoding after Latin-1 byte-preserving CSV parsing. Defaults to `'utf8'`.
   * `'windows-1252-utf8-repair'` repairs embedded UTF-8 byte runs while keeping isolated
   * Windows-1252 high bytes (scoped strictly to `se_death`).
   */
  encoding?: 'utf8' | 'latin1' | 'windows-1252' | 'mixed' | 'windows-1252-utf8-repair';
  /** Sheffield exports escape a double quote with a backslash instead of doubling it. */
  escape?: '\\';
  /** Quoted fields that hold unescaped quotes (`relax_quotes: true` in csv-parse). */
  looseQuotes?: boolean;
  /** Set to `null` or `false` for unquoted TSV/CSV where `"` is always a literal character. */
  quote?: string | null | false;
  /** A last line that states the number of rows, which has to match the rows read. */
  rowCount?: RegExp;
  /** Unquoted Vermont-style rows: literal interior quotes, optional trailing blank, rejects leading `"`. */
  unquoted?: boolean;
}

const swedish: CsvDialect = { delimiter: ';', encoding: 'windows-1252' };
const dialects = new Map<string, CsvDialect>(
  Object.entries<CsvDialect>({
    african_names: { rowCount: /^The number of total records: (\d+)$/u },
    hi_bride: { encoding: 'mixed' },
    hi_death: { encoding: 'mixed' },
    hi_groom: { encoding: 'mixed' },
    mn_2019: { encoding: 'windows-1252' },
    mn_modern: { encoding: 'windows-1252' },
    nsw_estate: { encoding: 'windows-1252' },
    se_death: { delimiter: ';', encoding: 'windows-1252-utf8-repair' },
    se_seafarer_enrolment: swedish,
    se_seafarer_voyage: swedish,
    se_soldier: { ...swedish, looseQuotes: true },
    vt: { unquoted: true },
  }),
);

/** Register a CSV dialect for a mirror layout. */
export function registerCsvDialect(layout: string, dialect: CsvDialect): void {
  dialects.set(layout, dialect);
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
const windows1252 = new TextDecoder('windows-1252');

/** Exact inverse of WHATWG Windows-1252 decoding for single-byte code points. */
const cp1252Reverse = new Map<number, number>();
for (let byte = 0; byte < 256; byte++) {
  const ch = windows1252.decode(Uint8Array.of(byte));
  if (ch.length === 1) cp1252Reverse.set(ch.charCodeAt(0), byte);
}

/** Length (2–4) of a valid RFC 3629 multi-byte UTF-8 sequence at `i`, or `0` if invalid. */
function utf8SequenceLength(bytes: Uint8Array, i: number): number {
  const b0 = bytes[i];
  if (b0 === undefined || b0 < 0xc2) return 0;
  const len = bytes.length;
  if (b0 <= 0xdf) {
    return i + 1 < len && ((bytes[i + 1] ?? 0) & 0xc0) === 0x80 ? 2 : 0;
  }
  if (b0 <= 0xef) {
    if (i + 2 >= len) return 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    if ((b2 & 0xc0) !== 0x80) return 0;
    if (b0 === 0xe0) return b1 >= 0xa0 && b1 <= 0xbf ? 3 : 0;
    if (b0 === 0xed) return b1 >= 0x80 && b1 <= 0x9f ? 3 : 0;
    return (b1 & 0xc0) === 0x80 ? 3 : 0;
  }
  if (b0 <= 0xf4) {
    if (i + 3 >= len) return 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const b3 = bytes[i + 3] ?? 0;
    if ((b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return 0;
    if (b0 === 0xf0) return b1 >= 0x90 && b1 <= 0xbf ? 4 : 0;
    if (b0 === 0xf4) return b1 >= 0x80 && b1 <= 0x8f ? 4 : 0;
    return (b1 & 0xc0) === 0x80 ? 4 : 0;
  }
  return 0;
}

const maxUtf8RepairPasses = 3;

/**
 * Decode Windows-1252 bytes while repairing embedded valid 2–4 byte UTF-8 runs in linear time,
 * iterating up to `maxUtf8RepairPasses` on each UTF-8 run until fixed point so double-encoded
 * sequences (`TijrÃƒÂ©n` -> `Tijrén`) repair without disturbing isolated CP1252 bytes (`Öÿamåla`).
 */
export function repairWindows1252Utf8Runs(bytes: Uint8Array, depth = 0): string {
  if (depth >= maxUtf8RepairPasses) return windows1252.decode(bytes);
  const parts: string[] = [];
  let plainStart = 0;
  let foundUtf8 = false;
  for (let i = 0; i < bytes.length; ) {
    const seqLen = utf8SequenceLength(bytes, i);
    if (seqLen === 0) {
      i++;
      continue;
    }
    foundUtf8 = true;
    if (i > plainStart) parts.push(windows1252.decode(bytes.subarray(plainStart, i)));
    let runEnd = i + seqLen;
    while (runEnd < bytes.length) {
      const nextLen = utf8SequenceLength(bytes, runEnd);
      if (nextLen === 0) break;
      runEnd += nextLen;
    }
    const decoded = utf8.decode(bytes.subarray(i, runEnd));
    if (depth + 1 < maxUtf8RepairPasses && decoded.length >= 2) {
      // Only re-scan contiguous CP1252-mappable code units from the decoded UTF-8 run.
      const pending: number[] = [];
      const flushPending = () => {
        if (pending.length === 0) return;
        parts.push(
          pending.length >= 2
            ? repairWindows1252Utf8Runs(Uint8Array.from(pending), depth + 1)
            : windows1252.decode(Uint8Array.from(pending)),
        );
        pending.length = 0;
      };
      for (const ch of decoded) {
        const mapped = ch.length === 1 ? cp1252Reverse.get(ch.charCodeAt(0)) : undefined;
        if (mapped !== undefined) {
          pending.push(mapped);
        } else {
          flushPending();
          parts.push(ch);
        }
      }
      flushPending();
    } else {
      parts.push(decoded);
    }
    i = runEnd;
    plainStart = runEnd;
  }
  if (!foundUtf8) return windows1252.decode(bytes);
  if (plainStart < bytes.length) parts.push(windows1252.decode(bytes.subarray(plainStart)));
  return parts.join('');
}

/** Restore a field read as Latin-1, which keeps every original byte. */
function decode(field: string, encoding: CsvDialect['encoding'], name: string): string {
  if (!/[^\p{ASCII}]/u.test(field)) return field;
  if (encoding === 'latin1') return field;
  const bytes = Buffer.from(field, 'latin1');
  if (encoding === 'windows-1252') return windows1252.decode(bytes);
  if (encoding === 'windows-1252-utf8-repair') return repairWindows1252Utf8Runs(bytes);
  try {
    return utf8.decode(bytes);
  } catch {
    if (encoding === 'mixed') return windows1252.decode(bytes);
    throw new SourceIdentityError(`Invalid text encoding in ${name}.`);
  }
}

const byteOrderMark = Buffer.from([0xef, 0xbb, 0xbf]);

/** Drop a UTF-8 byte order mark, even one split across chunks, before the parser looks for quotes. */
async function* withoutByteOrderMark(chunks: AsyncIterable<Uint8Array>) {
  let head: Buffer | undefined = Buffer.alloc(0);
  for await (const chunk of chunks) {
    if (!head) {
      yield chunk;
      continue;
    }
    head = Buffer.concat([head, chunk]);
    if (head.length < byteOrderMark.length) continue;
    yield head.subarray(head.indexOf(byteOrderMark) === 0 ? byteOrderMark.length : 0);
    head = undefined;
  }
  if (head?.length) yield head;
}

export interface CsvRowsOptions {
  /** Override the CSV dialect instead of looking up `layout`. */
  dialect?: CsvDialect;
  /** Registered layout name (supplies default dialect and expected header SHA-256). */
  layout?: MirrorLayout | string;
  /** File name shown in identity and parse errors. */
  name: string;
  /** Expected SHA-256 of JSON.stringify(decodedHeadings) when not using a registered `layout`. */
  signature?: string;
}

/**
 * Yield one reader per data row, in file order, after checking the reviewed header (or enforcing fixed
 * columns for a headerless file). A reader decodes the allowed columns only when called, so a resumed
 * import can skip rows cheaply. `name` appears in errors.
 *
 * Always feeds `csv-parse` through a Node `Readable` (never a Bun Web stream) so Bun and Node behave
 * identically.
 */
export async function* csvRows(
  chunks: AsyncIterable<Uint8Array>,
  { dialect: customDialect, layout, name, signature: customSignature }: CsvRowsOptions,
  allowed: ReadonlySet<string>,
  signal: AbortSignal,
): AsyncGenerator<() => Record<string, string>> {
  const {
    columns: fixedColumns,
    delimiter,
    encoding,
    escape: quoteEscape,
    looseQuotes = false,
    quote,
    rowCount,
    unquoted = false,
  } = customDialect ?? (layout !== undefined ? dialects.get(layout) : undefined) ?? {};
  const expectedSignature =
    customSignature ?? (layout !== undefined ? lookupLayoutSignature(layout) : undefined);
  const disableQuotes = unquoted || quote === null || quote === false;
  const parser = parse({
    encoding: 'latin1',
    max_record_size: 1024 * 1024,
    skip_empty_lines: true,
    relax_column_count: unquoted || rowCount !== undefined,
    relax_quotes: looseQuotes,
    ...(quoteEscape && { escape: quoteEscape }),
    ...(delimiter && { delimiter }),
    ...(disableQuotes ? { quote: false } : quote !== undefined ? { quote } : {}),
  });
  const stream = Readable.from(withoutByteOrderMark(chunks));
  // The pipeline's rejection is consumed immediately and inspected after iteration.
  const transfer = pipeline(stream, parser, { signal }).then(
    () => ({}),
    (error: unknown) => ({ error }),
  );
  let columns: Array<{ name: string; position: number }> | undefined = fixedColumns?.flatMap(
    (heading, position) => (allowed.has(heading) ? [{ name: heading, position }] : []),
  );
  let width = fixedColumns?.length ?? 0;
  let rows = 0;
  let stated: number | undefined;
  try {
    for await (const row of parser as AsyncIterable<string[]>) {
      signal.throwIfAborted();
      if (!columns) {
        const headings = row.map((heading) => decode(heading, encoding, name));
        const signature = createHash('sha256').update(JSON.stringify(headings)).digest('hex');
        if (!expectedSignature || signature !== expectedSignature)
          throw new SourceIdentityError(`CSV header changed for ${name}.`);
        columns = headings.flatMap((heading, position) =>
          allowed.has(heading) ? [{ name: heading, position }] : [],
        );
        width = headings.length;
        continue;
      }
      const count = row.length === 1 && rowCount?.exec(row[0] ?? '')?.[1];
      if (count) {
        stated = Number(count);
        continue;
      }
      rows++;
      if (row.length !== width && !(unquoted && row.length === width + 1 && row[width] === '')) {
        throw new SourceIdentityError(`Unexpected CSV column count for ${name}.`);
      }
      if (unquoted && row.some((field) => field.trimStart().startsWith('"')))
        throw new SourceIdentityError(`Unexpected quoted CSV field in ${name}.`);
      const selected = columns;
      yield () => {
        const values: Record<string, string> = Object.create(null);
        for (const { name: heading, position } of selected)
          values[heading] = decode(row[position] ?? '', encoding, name);
        return values;
      };
    }
    const outcome = await transfer;
    if ('error' in outcome) throw outcome.error;
    if (!columns) throw new SourceIdentityError(`CSV header is missing for ${name}.`);
    if (fixedColumns && rows === 0)
      throw new SourceIdentityError(`CSV header is missing for ${name}.`);
    if (rowCount && stated !== rows)
      throw new SourceIdentityError(`The stated row count did not match for ${name}.`);
  } catch (err) {
    signal.throwIfAborted();
    if (err instanceof SourceIdentityError || err instanceof TransientSourceError) throw err;
    // CSV errors can contain a source field or record. Preserve neither message nor cause.
    throw new SourceIdentityError(`Could not decode reviewed CSV rows for ${name}.`);
  } finally {
    parser.destroy();
    stream.destroy();
    await transfer;
  }
}
