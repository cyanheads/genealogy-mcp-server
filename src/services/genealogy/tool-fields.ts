/** @fileoverview Common MCP input fields and lossless source-data rendering. */
import { z } from '@cyanheads/mcp-ts-core';
import { markdownLink } from '@cyanheads/mcp-ts-core/utils';
/** Treat blank or whitespace-only string inputs from form-style clients as unset. */
export const blankAsUnset = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    schema,
  );
export const optionalText = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim() || undefined : v),
  z.string().optional(),
);
export const year = blankAsUnset(z.number().int().min(1).max(9999).optional());
export const offset = blankAsUnset(z.number().int().min(0).default(0)).describe(
  'Start at zero or pass next_offset from the previous page.',
);
export const pageLimit = (fallback = 10) =>
  blankAsUnset(z.number().int().positive().default(fallback));
export const limit = pageLimit(10).describe(
  'Results per page, 10 by default. genealogy_list_reference topic=limits lists each cap; a request above it returns the cap with a notice.',
);
export const readOnly = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: true,
};
const linkLabels = new Map([
  ['scan_url', 'Scan'],
  ['photo_url', 'Profile photo'],
  ['image_url', 'Full image'],
  ['homepage', 'Archive homepage'],
  ['metadata_url', 'Dataset metadata'],
]);
const rawFields = new Set([
  'attributes',
  'source_metadata',
  'name_parts',
  'relations',
  'place',
  'remarks',
  'facets',
]);

/** Keep the exact JSON visible and link to published citations outside the evidence block. */
export function formatData(result: unknown) {
  const json = JSON.stringify(result);
  let longest = 2;
  for (const match of json.matchAll(/`+/gu)) longest = Math.max(longest, match[0].length);
  const fence = '`'.repeat(longest + 1);
  const links = new Map<string, string>();
  function addLink(target: unknown, label: string) {
    if (typeof target !== 'string' || links.has(target) || /[\r\n\t]/u.test(target)) return;
    const url = URL.parse(target);
    if (
      url &&
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username &&
      !url.password
    )
      links.set(target, markdownLink(label, target));
  }
  function collect(value: unknown) {
    if (Array.isArray(value)) {
      for (const item of value) collect(item);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if ('url' in value) {
      addLink(
        value.url,
        'wikitree_id' in value && typeof value.wikitree_id === 'string'
          ? value.wikitree_id
          : 'Source',
      );
    }
    for (const [field, entry] of Object.entries(value)) {
      if (field === 'url') continue;
      const label = linkLabels.get(field);
      if (label) {
        addLink(entry, label);
      } else if (field === 'links' && Array.isArray(entry)) {
        for (const link of entry) addLink(link, 'Source citation');
      } else if (!rawFields.has(field)) collect(entry);
    }
  }
  collect(result);
  const citations = links.size ? `\n\n${[...links.values()].join('\n')}` : '';
  return [{ type: 'text' as const, text: `${fence}json\n${json}\n${fence}${citations}` }];
}
