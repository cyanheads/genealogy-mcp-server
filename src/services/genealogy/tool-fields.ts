/** @fileoverview Common MCP input fields and lossless source-data rendering. */
import { z } from '@cyanheads/mcp-ts-core';
export const optionalText = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim() || undefined : v),
  z.string().optional(),
);
export const year = z.number().int().min(1).max(9999).optional();
export const offset = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe('Zero-based position of the first result.');
export const limit = z
  .number()
  .int()
  .positive()
  .default(10)
  .describe('Requested number of results. Source limits appear in genealogy_list_reference.');
export const readOnly = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: true,
};
export function formatData(result: unknown) {
  const json = JSON.stringify(result, null, 2);
  const longest = Array.from(json.matchAll(/`+/gu)).reduce(
    (max, m) => Math.max(max, m[0].length),
    2,
  );
  const fence = '`'.repeat(longest + 1);
  return [{ type: 'text' as const, text: `${fence}json\n${json}\n${fence}` }];
}
