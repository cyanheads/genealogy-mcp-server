/** src/services/wikitree/wiki-request.ts — Shared public WikiTree transport, quota and call deadline. */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { requestJson, unavailableHint, withCallDeadline } from '../genealogy/upstream.js';

const wikiTreeDeadlineMs = 45_000;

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
  return AbortSignal.any([signal, AbortSignal.timeout(wikiTreeDeadlineMs)]);
}

/** Run a WikiTree call under the shared 45-second deadline, typing its expiry without catching caller aborts. */
export function withWikiTreeDeadline<T>(
  callerSignal: AbortSignal,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return withCallDeadline(
    callerSignal,
    wikiTreeDeadlineMs,
    'The WikiTree request reached its 45-second deadline before completing.',
    { reason: 'upstream_timeout', recovery: unavailableHint },
    task,
  );
}

/** Run a pedigree walk under the shared 45-second deadline, typing its expiry without catching caller aborts. */
export function withWalkDeadline<T>(
  callerSignal: AbortSignal,
  recovery: string,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return withCallDeadline(
    callerSignal,
    wikiTreeDeadlineMs,
    'The WikiTree pedigree walk reached its 45-second deadline before completing.',
    { reason: 'walk_deadline', recovery },
    task,
  );
}

function checkQuotaReply(body: unknown) {
  if (
    Array.isArray(body) &&
    body.length === 1 &&
    body[0] !== null &&
    typeof body[0] === 'object' &&
    !Array.isArray(body[0]) &&
    (body[0] as Record<string, unknown>).status === 'Limit exceeded.'
  ) {
    throw new McpError(JsonRpcErrorCode.RateLimited, 'WikiTree rate limit exceeded.', {
      reason: 'rate_limited',
      retryable: true,
    });
  }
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
  return requestJson(url, pacer, signal, 'WikiTree', checkQuotaReply);
}
