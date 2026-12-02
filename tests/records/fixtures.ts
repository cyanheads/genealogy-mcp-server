/** @fileoverview Provider-boundary fixtures and records contract assertions. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { expect, vi } from 'vitest';

type Result = {
  content: { type: string; text?: string | undefined }[];
  structuredContent?: unknown;
  isError?: boolean | undefined;
};

export function mockFetch(reply: (url: URL) => unknown) {
  const fetch = vi.fn((url: URL) => {
    const response = reply(url);
    return Promise.resolve(response instanceof Response ? response : Response.json(response));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

export function resultText(result: Result) {
  return result.content.map((block) => block.text ?? '').join('\n');
}

export function expectParity(result: Result) {
  const text = resultText(result);
  expect(result.isError, text).not.toBe(true);
  const markdown = /^(`{3,})json\n([\s\S]*?)\n\1(?:\n|$)/u.exec(text);
  expect(JSON.parse(markdown?.[2] ?? '')).toEqual(
    JSON.parse(JSON.stringify(result.structuredContent)),
  );
}

export function expectInvalid(result: Result, message: string, reason?: string) {
  expect(result).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.InvalidParams,
        ...(reason && { data: { reason } }),
      },
    },
  });
  expect(resultText(result)).toContain(message);
  if (reason) expect(resultText(result)).toContain(reason);
}
