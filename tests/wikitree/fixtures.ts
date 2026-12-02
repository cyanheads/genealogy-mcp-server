/** @fileoverview Synthetic WikiTree HTTP fixtures and MCP result assertions. */

import { expect, vi } from 'vitest';

export function mockWikiTree(reply: (query: URLSearchParams) => unknown) {
  const fetchMock = vi.fn((input: URL) => {
    expect(input.origin + input.pathname).toBe('https://api.wikitree.com/api.php');
    expect(input.searchParams.get('appId')).toBe('genealogy-mcp-server');
    const response = reply(input.searchParams);
    return Promise.resolve(response instanceof Response ? response : Response.json(response));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export function person(Id: number, fields: Record<string, unknown> = {}) {
  return { Id, Name: `Fixture-${Id}`, IsLiving: 0, Privacy: 60, ...fields };
}

export function peoplePage(
  resultByKey: Record<string, { Id?: number; status?: string }>,
  people: unknown[],
  status = '',
) {
  return [{ status, resultByKey, people }];
}

export function resultText(result: { content: { type: string; text?: string | undefined }[] }) {
  return result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
}

export function expectParity(
  result: Parameters<typeof resultText>[0] & {
    structuredContent?: unknown;
    isError?: boolean | undefined;
  },
) {
  expect(result.isError, resultText(result)).not.toBe(true);
  const text = resultText(result);
  const json = /^\x60\x60\x60json\n([\s\S]*?)\n\x60\x60\x60(?:\n|$)/.exec(text)?.[1];
  expect(json).toBeDefined();
  expect(JSON.parse(json ?? '')).toEqual(JSON.parse(JSON.stringify(result.structuredContent)));
}
