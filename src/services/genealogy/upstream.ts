/** @fileoverview Paced, bounded reads that keep personal search parameters out of errors and logs. */
import {
  JsonRpcErrorCode,
  McpError,
  serializationError,
  serviceUnavailable,
} from '@cyanheads/mcp-ts-core/errors';
import { type Pacer, withRetry } from '@cyanheads/mcp-ts-core/utils';

/** Error details may carry a delay or an HTTP date supplied by the provider. */
function retryAdvice(value: string | null): string | undefined {
  if (value === null) return undefined;
  if (/^\d+$/.test(value)) return Number.isSafeInteger(Number(value)) ? value : undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toUTCString() === value ? value : undefined;
}

/** HTTP status is retained for provider-specific misses without echoing URLs or upstream bodies. */
export function requestJson(
  url: URL,
  pacer: Pacer,
  signal: AbortSignal,
  provider: string,
): Promise<unknown> {
  return requestJsonResponse(url, pacer, signal, provider).then((reply) => reply.body);
}

export function requestJsonResponse(url: URL, pacer: Pacer, signal: AbortSignal, provider: string) {
  return withRetry(
    ({ signal: attemptSignal }) =>
      pacer.run(
        async (activeSignal) => {
          const io = AbortSignal.any([activeSignal, AbortSignal.timeout(12_000)]);
          let response: Response;
          let body: string;
          try {
            const options: RequestInit = {
              signal: io,
              redirect: 'manual',
              headers: {
                Accept: 'application/json',
                'Accept-Language': 'en',
                'User-Agent':
                  'genealogy-mcp-server (https://github.com/cyanheads/genealogy-mcp-server)',
              },
            };
            let target = url;
            for (let redirects = 0; ; redirects++) {
              response = await fetch(target, options);
              if (![301, 302, 303, 307, 308].includes(response.status)) break;
              await response.body?.cancel();
              const location = response.headers.get('location');
              const next =
                location && URL.canParse(location, target) ? new URL(location, target) : undefined;
              if (
                !next ||
                redirects >= 4 ||
                url.origin !== 'https://api.openarchieven.nl' ||
                url.pathname !== '/1.1/records/show.json' ||
                next.origin !== url.origin ||
                next.pathname !== url.pathname ||
                next.username ||
                next.password ||
                !/^[a-z0-9_-]+$/iu.test(next.searchParams.get('archive') ?? '') ||
                !/^[a-z0-9._~-]+$/iu.test(next.searchParams.get('identifier') ?? '')
              ) {
                throw serializationError('Provider returned an unsupported redirect.', {
                  reason: 'invalid_response',
                  retryable: false,
                });
              }
              target = next;
            }
            if (!response.ok) {
              await response.body?.cancel();
              const status = response.status;
              const retryable = [408, 429, 500, 502, 503, 504].includes(status);
              const reason =
                status === 429
                  ? 'rate_limited'
                  : retryable
                    ? 'upstream_unavailable'
                    : 'upstream_rejected';
              const code =
                status === 429
                  ? JsonRpcErrorCode.RateLimited
                  : retryable
                    ? JsonRpcErrorCode.ServiceUnavailable
                    : status === 404 || status === 410
                      ? JsonRpcErrorCode.NotFound
                      : JsonRpcErrorCode.InvalidParams;
              throw new McpError(code, `${provider} returned HTTP ${status}.`, {
                status,
                reason,
                retryable,
                retryAfter: retryAdvice(response.headers.get('retry-after')),
              });
            }
            body = await response.text();
            try {
              return { body: JSON.parse(body) as unknown, url: target };
            } catch {
              throw serializationError(`${provider} returned invalid JSON.`, {
                reason: 'invalid_response',
                retryable: false,
              });
            }
          } catch (error) {
            activeSignal.throwIfAborted();
            if (error instanceof McpError) throw error;
            throw serviceUnavailable(`${provider} could not complete the request.`, {
              reason: 'upstream_unavailable',
              retryable: true,
            });
          }
        },
        { signal: attemptSignal },
      ),
    {
      signal,
      operation: provider,
      maxRetries: 2,
      baseDelayMs: 400,
      maxDelayMs: 4000,
      deadlineMs: 35_000,
    },
  );
}
