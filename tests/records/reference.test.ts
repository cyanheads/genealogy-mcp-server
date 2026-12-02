/** @fileoverview Reference responses and last-good cache behavior through MCP. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { expectParity, mockFetch, resultText } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('retains last-good reference entries during an outage after cache expiry', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const retrievedAt = new Date();
  let available = true;
  const fetch = mockFetch((url) => {
    expect(url.href).toBe('https://api.openarchieven.nl/1.1/stats/archives.json');
    return available
      ? [
          {
            archive_code: 'abc',
            name: 'Fixture Archive',
            isilcode: null,
            homepage: 'https://example.org/',
          },
        ]
      : { error_code: 52, error_description: 'Untrusted provider text' };
  });
  const first = await runToolContract(listReferenceTool, { topic: 'archives' });
  available = false;
  expectParity(first);
  expect(first.structuredContent).toMatchObject({
    as_of: retrievedAt.toISOString(),
    data: [{ code: 'abc', name: 'Fixture Archive', homepage: 'https://example.org/' }],
    notices: [],
  });
  const fresh = await runToolContract(listReferenceTool, { topic: 'archives' });
  expectParity(fresh);
  expect(fresh.structuredContent).toEqual(first.structuredContent);
  expect(fetch).toHaveBeenCalledTimes(1);
  vi.setSystemTime(retrievedAt.getTime() + 86_401_000);
  const stale = await runToolContract(listReferenceTool, { topic: 'archives' });
  expectParity(stale);
  const { data, as_of } = listReferenceTool.output.parse(first.structuredContent);
  expect(stale.structuredContent).toMatchObject({ as_of, data });
  expect(resultText(stale)).toContain('last successful response');
  expect(resultText(stale)).not.toContain('Untrusted provider text');
  expect(fetch).toHaveBeenCalledTimes(2);
});
