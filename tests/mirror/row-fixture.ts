/** @fileoverview Project single rows the way an import does, and read the index text they produce. */
import { expect } from 'vitest';
import type { Layout } from '../../src/services/mirror/mirror-sources.js';
import { allowedColumns, projectRow } from '../../src/services/mirror/project-row.js';

/** Project a row with every column the layout allows present, most of them blank. */
export function read(layout: Layout, fields: Record<string, string>, cutoff?: number) {
  const columns = allowedColumns(layout);
  for (const name of Object.keys(fields)) expect(columns).toContain(name);
  const blank = Object.fromEntries([...columns].map((name) => [name, '']));
  return projectRow(layout, 'unused', { ...blank, ...fields }, cutoff);
}

/** Index tokens as readable words. A ship's words are listed like any other. */
export const words = (tokens = '') =>
  tokens
    .split(' ')
    .map((token) => Buffer.from(token.replace(/^s/u, ''), 'hex').toString())
    .join(' ');
