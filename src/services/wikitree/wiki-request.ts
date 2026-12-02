/** src/services/wikitree/wiki-request.ts — Shared public WikiTree transport, quota and call deadline. */

import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { requestJson } from '../genealogy/upstream.js';

const pacer = createPacer({
  name: 'wikitree',
  maxConcurrent: 4,
  maxQueueDepth: 128,
  limits: [
    { requests: 180, perMs: 60_000 },
    { requests: 3_600, perMs: 3_600_000 },
  ],
  cooldown: { baseMs: 1_000, maxMs: 30_000 },
});

/** Bound the full WikiTree operation, including quota waits and all continuation pages. */
export function wikiTreeDeadline(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
}

/** Read an API action with the fixed application identity. */
export function wikiRequest(
  action: string,
  parameters: Record<string, string>,
  signal: AbortSignal,
) {
  const url = new URL('https://api.wikitree.com/api.php');
  url.search = new URLSearchParams({
    action,
    appId: 'genealogy-mcp-server',
    ...parameters,
  }).toString();
  return requestJson(url, pacer, signal, 'WikiTree');
}
