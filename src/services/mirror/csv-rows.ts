/**
 * @fileoverview Parse one reviewed CSV document into its selected, decoded columns.
 * @module services/mirror/csv-rows
 */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parse } from 'csv-parse';
import { SourceIdentityError, TransientSourceError } from './download.js';
import { type Layout, layoutSignatures } from './mirror-sources.js';

/** How a layout departs from comma-separated UTF-8 with standard quoting. */
interface Dialect {
  delimiter?: ';';
  /** `windows-1252` for every field, or `mixed` when only some fields fail as UTF-8. */
  encoding?: 'windows-1252' | 'mixed';
  /** Quoted fields that hold unescaped quotes. Such a field keeps its outer quotes for the row reader. */
  looseQuotes?: boolean;
  /** A last line that states the number of rows, which has to match the rows read. */
  rowCount?: RegExp;
  /** Unquoted rows that hold literal quotes and can end in one extra blank field. */
  unquoted?: boolean;
}

const swedish: Dialect = { delimiter: ';', encoding: 'windows-1252' };
const dialects: Partial<Record<Layout, Dialect>> = {
  african_names: { rowCount: /^The number of total records: (\d+)$/u },
  hi_bride: { encoding: 'mixed' },
  hi_death: { encoding: 'mixed' },
  hi_groom: { encoding: 'mixed' },
  mn_modern: { encoding: 'windows-1252' },
  nsw_estate: { encoding: 'windows-1252' },
  se_death: swedish,
  se_seafarer_enrolment: swedish,
  se_seafarer_voyage: swedish,
  se_soldier: { ...swedish, looseQuotes: true },
  vt: { unquoted: true },
};

const utf8 = new TextDecoder('utf-8', { fatal: true });
const windows1252 = new TextDecoder('windows-1252');

/** Restore a field read as Latin-1, which keeps every original byte. */
function decode(field: string, encoding: Dialect['encoding'], name: string): string {
  if (!/[^\p{ASCII}]/u.test(field)) return field;
  const bytes = Buffer.from(field, 'latin1');
  if (encoding === 'windows-1252') return windows1252.decode(bytes);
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

/**
 * Yield one reader per data row, in file order, after checking the reviewed header. A reader decodes the
 * allowed columns only when called, so a resumed import can skip rows cheaply. `name` appears in errors.
 */
export async function* csvRows(
  chunks: AsyncIterable<Uint8Array>,
  { layout, name }: { layout: Layout; name: string },
  allowed: ReadonlySet<string>,
  signal: AbortSignal,
): AsyncGenerator<() => Record<string, string>> {
  const {
    delimiter,
    encoding,
    looseQuotes = false,
    rowCount,
    unquoted = false,
  } = dialects[layout] ?? {};
  const parser = parse({
    encoding: 'latin1',
    max_record_size: 1024 * 1024,
    skip_empty_lines: true,
    relax_column_count: unquoted || rowCount !== undefined,
    relax_quotes: looseQuotes,
    ...(delimiter && { delimiter }),
    ...(unquoted && { quote: false }),
  });
  const stream = Readable.from(withoutByteOrderMark(chunks));
  // The pipeline's rejection is consumed immediately and inspected after iteration.
  const transfer = pipeline(stream, parser, { signal }).then(
    () => ({}),
    (error: unknown) => ({ error }),
  );
  let columns: Array<{ name: string; position: number }> | undefined;
  let width = 0;
  let rows = 0;
  let stated: number | undefined;
  try {
    for await (const row of parser as AsyncIterable<string[]>) {
      signal.throwIfAborted();
      if (!columns) {
        const signature = createHash('sha256').update(JSON.stringify(row)).digest('hex');
        if (signature !== layoutSignatures[layout])
          throw new SourceIdentityError(`CSV header changed for ${name}.`);
        columns = row.flatMap((heading, position) =>
          allowed.has(heading) ? [{ name: heading, position }] : [],
        );
        width = row.length;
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
