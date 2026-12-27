/** @fileoverview Paced, bounded reads that keep personal search parameters out of errors and logs. */
import {
  JsonRpcErrorCode,
  McpError,
  serializationError,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import { type Pacer, withRetry } from '@cyanheads/mcp-ts-core/utils';

/**
 * A `Retry-After` header, delay or HTTP date, as the whole seconds `withRetry` and the error text
 * read from `data.retryAfter`. A date rounds up so a retry never lands early, and a past one is 0.
 * Any other text is dropped, so arbitrary header content never reaches an error.
 */
function retryAdvice(value: string | null): number | undefined {
  if (value === null) return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toUTCString() !== value) return undefined;
  return Math.max(0, Math.ceil((date.getTime() - Date.now()) / 1000));
}

export const unavailableHint = 'The source did not answer. Retry in a minute.';
export const rateLimitedHint = 'Wait a minute and retry the request.';

/**
 * Run an operation under an overall call deadline, typing its expiry without catching caller aborts
 * or overwriting an already-typed `McpError` with a declared reason (such as `mirror_timeout`).
 */
export async function withCallDeadline<T>(
  callerSignal: AbortSignal,
  ms: number,
  message: string,
  options: { reason: string; recovery: string },
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = AbortSignal.any([callerSignal, AbortSignal.timeout(ms)]);
  try {
    return await task(deadline);
  } catch (error) {
    if (error instanceof McpError && typeof error.data?.reason === 'string') throw error;
    if (
      !callerSignal.aborted &&
      deadline.aborted &&
      deadline.reason instanceof DOMException &&
      deadline.reason.name === 'TimeoutError'
    ) {
      throw timeout(
        message,
        { reason: options.reason, retryable: true, recovery: { hint: options.recovery } },
        { cause: error },
      );
    }
    throw error;
  }
}

/** HTTP status is retained for provider-specific misses without echoing URLs or upstream bodies. */
export function requestJson(
  url: URL,
  pacer: Pacer,
  signal: AbortSignal,
  provider: string,
  inspectBody?: (body: unknown) => void,
): Promise<unknown> {
  return requestJsonResponse(url, pacer, signal, provider, inspectBody).then((reply) => reply.body);
}

export async function requestJsonResponse(
  url: URL,
  pacer: Pacer,
  signal: AbortSignal,
  provider: string,
  inspectBody?: (body: unknown) => void,
) {
  try {
    return await withRetry(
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
                const next = location ? URL.parse(location, target) : null;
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
                  ...(reason === 'upstream_unavailable' && {
                    recovery: { hint: unavailableHint },
                  }),
                });
              }
              body = await response.text();
              let parsed: unknown;
              try {
                parsed = JSON.parse(body) as unknown;
              } catch {
                throw serializationError(`${provider} returned invalid JSON.`, {
                  reason: 'invalid_response',
                  retryable: false,
                });
              }
              inspectBody?.(parsed);
              return { body: parsed, url: target };
            } catch (error) {
              activeSignal.throwIfAborted();
              if (error instanceof McpError) throw error;
              throw serviceUnavailable(`${provider} could not complete the request.`, {
                reason: 'upstream_unavailable',
                retryable: true,
                recovery: { hint: unavailableHint },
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
  } catch (error) {
    if (error instanceof McpError && error.data?.reason === 'retry_deadline_exceeded') {
      throw new McpError(
        error.code,
        error.message,
        {
          ...error.data,
          retryable: true,
          recovery: { hint: unavailableHint },
        },
        { cause: error },
      );
    }
    throw error;
  }
}
