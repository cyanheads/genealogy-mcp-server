/** @fileoverview Provider-boundary fixtures and records contract assertions. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';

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

/** Search through the tool and return its page, after checking that both result surfaces agree. */
export async function search(input: Record<string, unknown> & { source: string }) {
  const result = await runToolContract(searchRecordsTool, input);
  expectParity(result);
  return searchRecordsTool.output.parse(result.structuredContent);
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
