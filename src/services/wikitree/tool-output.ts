/** src/services/wikitree/tool-output.ts — WikiTree call deadline and faithful text rendering. */

import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';

/** Bound the full WikiTree operation, including quota waits and all continuation pages. */
export function wikiTreeDeadline(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
}

/** Preserve all source fields as JSON and provide navigable WikiTree citations. */
export function formatWikiTree(result: object) {
  const links = new Map<string, string>();
  const pending: unknown[] = [result];
  while (pending.length) {
    const item = pending.pop();
    if (Array.isArray(item)) {
      pending.push(...item);
    } else if (item && typeof item === 'object') {
      if ('url' in item && typeof item.url === 'string') {
        const label =
          'wikitree_id' in item && typeof item.wikitree_id === 'string'
            ? item.wikitree_id
            : 'WikiTree';
        links.set(item.url, label);
      }
      pending.push(...Object.values(item));
    }
  }
  const cites = [...links].map(([url, label]) => `[${escapeMarkdownInline(label)}](<${url}>)`);
  return [
    {
      type: 'text' as const,
      text: `\`\`\`json\n${JSON.stringify(result, null, 2)}\n\`\`\`${cites.length ? `\n\n${cites.join('\n')}` : ''}`,
    },
  ];
}
