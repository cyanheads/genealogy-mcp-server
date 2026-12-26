/** src/services/wikitree/wiki-request.ts — Shared public WikiTree transport, quota and call deadline. */

import { JsonRpcErrorCode, McpError, timeout } from '@cyanheads/mcp-ts-core/errors';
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

/** Run a pedigree walk under the shared 45-second deadline, typing its expiry without catching caller aborts. */
export async function withWalkDeadline<T>(
  callerSignal: AbortSignal,
  recovery: string,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = wikiTreeDeadline(callerSignal);
  try {
    return await task(deadline);
  } catch (error) {
    if (
      !callerSignal.aborted &&
      deadline.aborted &&
      deadline.reason instanceof DOMException &&
      deadline.reason.name === 'TimeoutError'
    ) {
      throw timeout(
        'The WikiTree pedigree walk reached its 45-second deadline before completing.',
        { reason: 'walk_deadline', retryable: true, recovery: { hint: recovery } },
        { cause: error },
      );
    }
    throw error;
  }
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
