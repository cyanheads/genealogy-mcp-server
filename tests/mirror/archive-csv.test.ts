/** @fileoverview Publisher-specific escape conventions must not change ordinary mirror CSVs. */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { type CsvDialect, csvRows } from '../../src/services/mirror/csv-rows.js';

async function readMark(field: string, dialect?: CsvDialect) {
  const signature = createHash('sha256').update('["marks","prison"]').digest('hex');
  const rows = csvRows(
    Readable.from([Buffer.from(`marks,prison\n${field},Clerkenwell\n`)]),
    { name: 'marks.csv', signature, ...(dialect && { dialect }) },
    new Set(['marks', 'prison']),
    new AbortController().signal,
  );
  const result = [];
  for await (const read of rows) result.push(read());
  return result;
}

it('preserves literal backslashes and doubled quotes on standard exports', async () => {
  expect(await readMark('"A\\B, ""initials"""')).toEqual([
    { marks: 'A\\B, "initials"', prison: 'Clerkenwell' },
  ]);
  await expect(readMark('"bad \\"mark\\""')).rejects.toThrow('Could not decode reviewed CSV rows');
});

it('keeps quoted marks and the next column distinct on escaped Sheffield exports', async () => {
  expect(await readMark('"scar \\"A, B\\""', { escape: '\\' })).toEqual([
    { marks: 'scar "A, B"', prison: 'Clerkenwell' },
  ]);
});
