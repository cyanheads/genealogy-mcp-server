/** @fileoverview Archival identifiers shared by record reads, profile matching and citations. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { getRecordTool } from '../../src/mcp-server/tools/definitions/get-record.tool.js';
import { matchProfilesTool } from '../../src/mcp-server/tools/definitions/match-profiles.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { extractBiographyCitations } from '../../src/services/genealogy/match-records.js';
import { expectInvalid, expectParity, mockFetch } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('preserves bare, escaped, trailing-slash and Swedish biography citations', () => {
  const citations = extractBiographyCitations(
    'ABC:A1. [https://openarch.nl/show.php?archive=bhi&amp;identifier=B2 source] https://www.openarchieven.be/xyz:C3/fr/. https://data.riksarkivet.se/register/Case',
  );
  expect(citations.oaIds).toEqual(new Set(['abc:a1', 'bhi:b2', 'xyz:c3']));
  expect(citations.raIds).toEqual(new Set(['Case']));
});

it.each(['se_births', 'se_marriages'])(
  'keeps a %s search rejection separate from register IDs',
  async (source) => {
    mockFetch((url) =>
      source === 'se_marriages' && !url.searchParams.has('brides_name')
        ? { totalHits: 0, items: [] }
        : new Response(null, { status: 400 }),
    );
    expectInvalid(
      await runToolContract(searchRecordsTool, { source, last_name: 'Nilsson' }),
      'HTTP 400',
      'upstream_rejected',
    );
  },
);

it('reads and cites older record links using only the Open Archives API', async () => {
  const fetch = mockFetch(() => ({ Source: {} }));
  for (const record_id of [
    'http://openarch.nl/AbC:Case/en',
    'https://www.openarchieven.nl/AbC%3ACase',
    'https://openarch.nl/%41bC%3aCase/en',
    'https://www.openarch.nl/show.php?identifier=Case&archive=AbC&lang=en',
    'https://openarchieven.nl/show.php?archive=AbC&identifier=Case',
    'http://openarchieven.eu/AbC:Case/de',
    'https://openarchieven.be/AbC:Case',
  ]) {
    const result = await runToolContract(getRecordTool, { record_id });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      record_id: 'abc:Case',
      url: 'https://www.openarchieven.nl/abc:Case',
    });
    expect(extractBiographyCitations(record_id).oaIds).toContain('abc:case');
  }
  const matched = await runToolContract(matchProfilesTool, {
    record_id: 'https://openarch.nl/show.php?archive=AbC&identifier=Case',
  });
  expectParity(matched);
  expect(matched.structuredContent).toMatchObject({
    record_id: 'abc:Case',
    record: { url: 'https://www.openarchieven.nl/abc:Case' },
  });
  expect(fetch.mock.calls.map(([url]) => url.href)).toEqual(
    Array(8).fill(
      'https://api.openarchieven.nl/1.1/records/show.json?archive=abc&identifier=Case&lang=nl',
    ),
  );
});

it('rejects incomplete and ambiguous record links before requesting a record', async () => {
  const fetch = mockFetch(() => ({ Source: {} }));
  for (const record_id of [
    'https://openarch.nl/show.php?identifier=Case',
    'https://www.openarch.nl/show.php?archive=abc&identifier=Case&identifier=Other',
    'http://user@openarch.nl/abc:Case',
    'https://openarch.nl.example/abc:Case',
    'https://openarch.nl/abc:Case/es',
    'https://openarch.nl/abc:Case/en/extra',
    'https://openarch.nl/abc%3ACase%2Fwrong',
    'https://openarch.nl/abc%253ACase',
    'https://openarch.nl/abc%3ACase%ZZ',
  ]) {
    expectInvalid(
      await runToolContract(getRecordTool, { record_id }),
      'canonical URL',
      'invalid_identifier',
    );
    expect(extractBiographyCitations(record_id).oaIds.size).toBe(0);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('explains refused register IDs on both archival readers', async () => {
  mockFetch(() => new Response(null, { status: 400 }));
  const results = [
    await runToolContract(getRecordTool, { record_id: 'riksarkivet:ZZZZ' }),
    await runToolContract(matchProfilesTool, {
      record_id: 'https://data.riksarkivet.se/register/ZZZZ',
    }),
  ];
  for (const result of results) {
    expectInvalid(result, 'Copy record_id', 'invalid_identifier');
    expect(result.structuredContent).toMatchObject({
      error: {
        data: { retryable: false, recovery: { hint: expect.stringContaining('se_births') } },
      },
    });
  }
});
