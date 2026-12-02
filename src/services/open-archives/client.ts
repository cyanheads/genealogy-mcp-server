/** @fileoverview Keyless Open Archives v1.1 JSON transport and provider error envelopes. */
import { z } from '@cyanheads/mcp-ts-core';
import {
  invalidParams,
  McpError,
  notFound,
  serviceUnavailable,
} from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { requestJsonResponse } from '../genealogy/upstream.js';

const pacer = createPacer({
  name: 'openarchieven',
  minStartGapMs: 275,
  maxConcurrent: 3,
  maxQueueDepth: 64,
});
const errorEnvelope = z.object({
  error_code: z.coerce.number().int(),
  error_description: z.string().optional(),
});
type Route =
  | 'records/search'
  | 'records/show'
  | 'transcriptions/search'
  | 'transcriptions/show'
  | 'stats/archives'
  | 'stats/sources';
export function archiveJson(
  route: Route,
  params: Record<string, string | number | undefined>,
  signal: AbortSignal,
): Promise<unknown> {
  return archiveReply(route, params, signal).then((reply) => reply.body);
}
export async function archiveReply(
  route: Route,
  params: Record<string, string | number | undefined>,
  signal: AbortSignal,
) {
  const url = new URL(`https://api.openarchieven.nl/1.1/${route}.json`);
  for (const [key, v] of Object.entries(params))
    if (v !== undefined) url.searchParams.set(key, String(v));
  try {
    const reply = await requestJsonResponse(url, pacer, signal, 'Open Archives');
    const error = errorEnvelope.safeParse(reply.body);
    if (!error.success) return reply;
    const code = error.data.error_code;
    if (code === 52)
      throw serviceUnavailable('Open Archives is temporarily unavailable.', {
        reason: 'upstream_unavailable',
      });
    const reason =
      code === 1 ? 'unknown_reference_value' : code === 50 ? 'page_out_of_range' : 'invalid_query';
    throw invalidParams('Open Archives rejected the request.', { reason, provider_code: code });
  } catch (e) {
    if (
      e instanceof McpError &&
      (route === 'records/show' || route === 'transcriptions/show') &&
      [404, 410].includes(Number(e.data?.status))
    )
      throw notFound('No record for this identifier.', { reason: 'not_found' });
    throw e;
  }
}
export function publicUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined;
  const u = new URL(value);
  return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password
    ? value
    : undefined;
}
