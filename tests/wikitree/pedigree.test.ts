/** @fileoverview WikiTree family and pedigree tests through the MCP contract. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findCommonAncestorsTool } from '../../src/mcp-server/tools/definitions/find-common-ancestors.tool.js';
import { getRelativesTool } from '../../src/mcp-server/tools/definitions/get-relatives.tool.js';
import { findCommonAncestorsOutput } from '../../src/services/wikitree/find-common-ancestors.js';
import { expectParity, mockWikiTree, peoplePage, person, resultText } from './fixtures.js';

beforeEach(() => {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const more = 'Maximum number of profiles (1000) reached.';

function ancestor(id: number, degrees: number, fields: Record<string, unknown> = {}) {
  return person(id, { Meta: { Degrees: degrees }, ...fields });
}

describe('genealogy_get_relatives', () => {
  it('reads a canonical family in one request without resolving it separately', async () => {
    const fetchMock = mockWikiTree((query) => {
      expect(query.get('action')).toBe('getRelatives');
      return [{ status: 0, items: [{ person: person(11, { IsRedirect: 0 }) }] }];
    });
    const result = await runToolContract(getRelativesTool, { id: 11, direction: 'family' });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({ root: { id: 11 }, people: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reads the canonical family of a merged profile before applying the requested offset', async () => {
    const fetchMock = mockWikiTree((query) => {
      const key = query.get('keys');
      if (query.get('action') === 'getPeople') {
        expect(key).toBe('Merged-1');
        return peoplePage({ 'Merged-1': { Id: 1, status: 'Redirected to 2/Fixture-2' } }, [
          person(2),
        ]);
      }
      const root =
        key === 'Merged-1'
          ? person(1, { IsRedirect: 1 })
          : person(2, { Children: [person(21), person(22), person(23, { IsLiving: 1 })] });
      return [{ status: 0, items: [{ person: root }] }];
    });
    const result = await runToolContract(getRelativesTool, {
      id: 'Merged-1',
      direction: 'family',
      offset: 1,
      limit: 1,
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      root: { id: 2 },
      people: [{ id: 22, roles: ['child'] }],
      has_more: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('withholds a merged family when the surviving root is not visible', async () => {
    const fetchMock = mockWikiTree((query) => {
      expect(query.get('keys')).toBe('Merged-1');
      return query.get('action') === 'getRelatives'
        ? [{ status: 0, items: [{ person: person(1, { IsRedirect: 1 }) }] }]
        : peoplePage({ 'Merged-1': { Id: 1, status: 'Redirected to 2/Fixture-2' } }, [
            person(2, { IsLiving: 1 }),
          ]);
    });
    const result = await runToolContract(getRelativesTool, {
      id: 'Merged-1',
      direction: 'family',
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({ found: false });
    expect(resultText(result)).not.toContain('Fixture-2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps a redirected pedigree root across upstream pages', async () => {
    const fetchMock = mockWikiTree((query) => {
      expect(query.get('ancestors')).toBe('2');
      const resolutions = { 'Merged-1': { Id: 1, status: 'Redirected to 2/Fixture-2' } };
      const root = person(2, { Father: 21 });
      return query.get('start') === '0'
        ? peoplePage(resolutions, [root, ancestor(21, 1, { Father: 22 })], more)
        : peoplePage(resolutions, [root, ancestor(22, 2)]);
    });
    const result = await runToolContract(getRelativesTool, {
      id: 'Merged-1',
      direction: 'ancestors',
      offset: 1,
      limit: 1,
      generations: 2,
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      root: { id: 2 },
      people: [{ id: 22, degrees: 2 }],
      has_more: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('stops after a verified continuation, preserving the visible prefix across offsets', async () => {
    const fetchMock = mockWikiTree((query) => {
      if (!query.has('descendants')) {
        const key = Number(query.get('keys'));
        expect([90, 91]).toContain(key);
        return peoplePage({ [key]: { Id: key } }, [person(key)]);
      }
      const start = Number(query.get('start'));
      const stride = Number(query.get('limit'));
      if (start === 0)
        return peoplePage(
          { 1: { Id: 1 } },
          [
            person(1),
            ancestor(2, 2, { Father: 6 }),
            ancestor(3, 1, { Father: 1, Mother: 90 }),
            ancestor(4, 1, { Father: 1, Mother: 91 }),
          ],
          more,
        );
      if (start === stride)
        return peoplePage({ 1: { Id: 1 } }, [ancestor(5, 1, { Father: 1, IsLiving: 1 })], more);
      if (start === 2 * stride)
        return peoplePage({ 1: { Id: 1 } }, [ancestor(6, 1, { Father: 1 })], more);
      return new Response(null, { status: 403 });
    });
    const input = { id: 1, direction: 'descendants', limit: 1 } as const;
    const first = await runToolContract(getRelativesTool, input);
    expectParity(first);
    expect(first.structuredContent).toMatchObject({
      people: [{ id: 3, mother_id: 90 }],
      has_more: true,
      next_offset: 1,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = await runToolContract(getRelativesTool, { ...input, offset: 1 });
    expectParity(second);
    expect(second.structuredContent).toMatchObject({
      people: [{ id: 4 }],
      has_more: true,
      next_offset: 2,
    });
    const third = await runToolContract(getRelativesTool, { ...input, offset: 2, limit: 1 });
    expectParity(third);
    expect(third.structuredContent).toMatchObject({
      people: [{ id: 2, father_id: 6 }],
      has_more: true,
      next_offset: 3,
    });
    expect(
      fetchMock.mock.calls.filter(([url]) => url.searchParams.has('descendants')),
    ).toHaveLength(7);
    expect(
      fetchMock.mock.calls
        .filter(([url]) => !url.searchParams.has('descendants'))
        .map(([url]) => url.searchParams.get('keys')),
    ).toEqual(['90', '91']);
  });

  it('returns a nonretryable permission error for a provider-declined traversal', async () => {
    const fetchMock = mockWikiTree(() =>
      peoplePage({ 'Fixture-7': { Id: 7, status: 'Ancestor/Descendant permission denied.' } }, [
        person(-1, { FirstName: 'Private person data' }),
      ]),
    );
    const result = await runToolContract(getRelativesTool, {
      id: 'Fixture-7',
      direction: 'descendants',
      generations: 10,
    });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.Forbidden,
          data: {
            reason: 'pedigree_permission_denied',
            retryable: false,
            recovery: { hint: expect.stringContaining('public WikiTree profile') },
          },
        },
      },
    });
    expect(resultText(result)).toContain('different starting profile');
    expect(resultText(result)).not.toContain('Private person data');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects conflicting privacy evidence for a repeated profile before publishing it', async () => {
    mockWikiTree((query) => {
      if (query.get('start') === '0')
        return peoplePage({ 1: { Id: 1 } }, [person(1), ancestor(2, 1, { Father: 1 })], more);
      return peoplePage({ 1: { Id: 1 } }, [
        ancestor(2, 1, { Father: 1, IsLiving: 1 }),
        ancestor(3, 1, { Father: 1 }),
      ]);
    });
    const result = await runToolContract(getRelativesTool, {
      id: 1,
      direction: 'descendants',
      limit: 1,
    });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: { data: { reason: 'walk_incomplete' } },
      },
    });
    expect(resultText(result)).not.toContain('Fixture-2');
  });

  it('applies a single deadline across continuation pages', async () => {
    const deadline = new AbortController();
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((ms) => (ms === 45_000 ? deadline.signal : originalTimeout(ms)));
    const fetchMock = vi.fn((url: URL, options: RequestInit) => {
      if (url.searchParams.get('start') === '0')
        return Promise.resolve(
          Response.json(peoplePage({ 21: { Id: 21 } }, [person(21), ancestor(22, 1)], more)),
        );
      deadline.abort(new DOMException('WikiTree deadline reached', 'TimeoutError'));
      return Promise.reject(options.signal?.reason);
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await runToolContract(getRelativesTool, { id: 21, direction: 'ancestors' });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.Timeout,
          data: {
            reason: 'walk_deadline',
            retryable: true,
            recovery: {
              hint: 'Retry with fewer generations to finish within the deadline.',
            },
          },
        },
      },
    });
    expect(resultText(result)).toContain('walk_deadline');
    expect(resultText(result)).toContain('fewer generations');
    expect(resultText(result)).not.toContain('Fixture-22');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(timeout.mock.calls.filter(([ms]) => ms === 45_000)).toHaveLength(1);

    // Caller abort still maps to RequestCancelled rather than walk_deadline.
    timeout.mockRestore();
    const caller = new AbortController();
    vi.stubGlobal('fetch', (_url: URL, options: RequestInit) => {
      caller.abort();
      return Promise.reject(options.signal?.reason);
    });
    const cancelled = await runToolContract(
      getRelativesTool,
      { id: 21, direction: 'ancestors' },
      { context: { signal: caller.signal } },
    );
    expect(cancelled).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
    });
  });

  it('exposes parent certainty and marriage data_status on get_relatives (#38)', async () => {
    mockWikiTree((query) => {
      if (query.get('action') === 'getPeople') {
        const keys = (query.get('keys') ?? '').split(',').map(Number);
        return peoplePage(
          Object.fromEntries(keys.map((id) => [id, { Id: id }])),
          keys.map((id) => person(id)),
        );
      }
      return [
        {
          status: 0,
          items: [
            {
              person: person(11, {
                Father: 10,
                Parents: [
                  person(10, {
                    DataStatus: { BirthDate: 'guess', DeathDate: 'certain' },
                    BirthDate: '1850-00-00',
                    DeathDate: '1920-01-01',
                  }),
                ],
                Spouses: {
                  12: {
                    marriage_date: '1880-02-03',
                    marriage_location: 'Example Parish',
                    data_status: {
                      marriage_date: 'before',
                      marriage_end_date: '',
                      marriage_location: 'guess',
                    },
                  },
                },
              }),
            },
          ],
        },
      ];
    });
    const result = await runToolContract(getRelativesTool, { id: 11, direction: 'family' });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      people: [
        { id: 10, data_status: { birth_date: 'guess' } },
        { id: 12, roles: ['spouse'] },
      ],
      marriages: [
        {
          spouse_id: 12,
          date: '1880-02-03',
          place: 'Example Parish',
          data_status: { date: 'before', place: 'guess' },
        },
      ],
    });
  });

  it('verifies a descendant’s off-walk parent and distinguishes omitted slots from explicit zeroes', async () => {
    mockWikiTree((query) => {
      if (query.get('descendants'))
        return peoplePage({ 21: { Id: 21 } }, [
          person(21, { Mother: 0 }),
          ancestor(22, 1, { Father: 21, Mother: 23 }),
        ]);
      expect(query.get('keys')).toBe('23');
      return peoplePage({ 23: { Id: 23 } }, [person(23)]);
    });
    const result = await runToolContract(getRelativesTool, { id: 21, direction: 'descendants' });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      people: [{ id: 22, father_id: 21, mother_id: 23 }],
      open_ends: [
        { child_id: 21, parent: 'father', reason: 'parent_omitted' },
        { child_id: 21, parent: 'mother', reason: 'parent_unavailable' },
      ],
    });
  });

  it('fails when a positive root resolution is missing its row', async () => {
    mockWikiTree(() => peoplePage({ 21: { Id: 21 } }, []));
    const result = await runToolContract(getRelativesTool, { id: 21, direction: 'ancestors' });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: JsonRpcErrorCode.ServiceUnavailable, data: { reason: 'walk_incomplete' } },
      },
    });
    expect(resultText(result)).toContain('walk_incomplete');
    expect(resultText(result)).toContain('fewer generations');
  });
  it('walks earlier pages before applying visible offset and excludes hidden-path branches', async () => {
    const fetchMock = mockWikiTree((query) => {
      expect(Object.fromEntries(query)).toMatchObject({
        action: 'getPeople',
        keys: '1',
        ancestors: '3',
        limit: '100',
      });
      expect(query.get('fields')).toContain('Meta');
      if (query.get('start') === '0')
        return peoplePage(
          { 1: { Id: 1 } },
          [
            person(1, { Father: 2, Mother: 901 }),
            ancestor(2, 1, { Father: 3, Mother: 0 }),
            ancestor(901, 1, { IsLiving: 1, Father: 902 }),
          ],
          more,
        );
      expect(query.get('start')).toBe('100');
      return peoplePage({ 1: { Id: 1 } }, [
        ancestor(3, 2, { Father: 4 }),
        ancestor(4, 3, { Father: 1 }),
        ancestor(902, 2),
      ]);
    });
    const input = { id: 1, direction: 'ancestors', offset: 1, limit: 1 } as const;
    const result = await runToolContract(getRelativesTool, input);
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      root: { id: 1 },
      generations: 3,
      next_offset: 2,
      has_more: true,
      total_returned: 1,
      people: [{ id: 3, degrees: 2, father_id: 4 }],
      open_ends: expect.arrayContaining([
        { child_id: 1, parent: 'mother', reason: 'parent_unavailable' },
        { child_id: 3, parent: 'mother', reason: 'parent_omitted' },
      ]),
    });
    expect(resultText(result)).not.toMatch(/901|902/);
    const last = await runToolContract(getRelativesTool, { ...input, offset: 2 });
    expectParity(last);
    expect(last.structuredContent).toMatchObject({
      people: [{ id: 4, degrees: 3 }],
      has_more: false,
      open_ends: [{ child_id: 1, parent: 'mother', reason: 'parent_unavailable' }],
    });
    const pastEnd = await runToolContract(getRelativesTool, { ...input, offset: 10, limit: 1001 });
    expectParity(pastEnd);
    expect(pastEnd.structuredContent).toMatchObject({
      limit: 1000,
      total_returned: 0,
      people: [],
      has_more: false,
    });
    expect(resultText(pastEnd)).toContain('capped at 1,000');
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it.each([true, false])(
    'classifies family fragments and suppresses excluded marriages (protected %s)',
    async (protectedMode) => {
      if (!protectedMode) vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
      const fetchMock = mockWikiTree((query) => {
        if (query.get('action') === 'getPeople') {
          expect(query.get('keys')).toBe('12,903');
          return peoplePage({ 12: { Id: 12 }, 903: { Id: 903 } }, [
            person(12),
            person(903, { IsLiving: true }),
          ]);
        }
        expect(Object.fromEntries(query)).toMatchObject({
          action: 'getRelatives',
          keys: '11',
          getParents: '1',
          getSiblings: '1',
          getSpouses: '1',
          getChildren: '1',
        });
        return [
          {
            status: 0,
            items: [
              {
                person: person(11, {
                  Siblings: [person(12)],
                  Spouses: {
                    12: {
                      marriage_date: '1880-02-03',
                      marriage_end_date: '0000-00-00',
                      marriage_location: 'Example Parish',
                    },
                    13: person(13, {
                      do_not_display: '1',
                      marriage_location: 'Suppressed marriage',
                    }),
                    903: { marriage_location: 'Living spouse marriage' },
                  },
                  Children: [person(14), person(904, { IsLiving: '1' })],
                }),
              },
            ],
          },
        ];
      });
      const input = { id: 11, direction: 'family' } as const;
      const first = await runToolContract(getRelativesTool, { ...input, limit: 1 });
      expectParity(first);
      expect(first.structuredContent).toMatchObject({
        people: [{ id: 12, roles: ['sibling', 'spouse'] }],
        marriages: [{ spouse_id: 12, date: '1880-02-03', place: 'Example Parish' }],
        has_more: true,
        next_offset: 1,
      });
      expect(resultText(first)).not.toContain('end_date');
      const second = await runToolContract(getRelativesTool, { ...input, offset: 1 });
      expectParity(second);
      expect(second.structuredContent).toMatchObject({
        people: protectedMode
          ? [{ id: 13 }, { id: 14 }]
          : [{ id: 13 }, { id: 903 }, { id: 14 }, { id: 904 }],
        marriages: protectedMode ? [] : [{ spouse_id: 903, place: 'Living spouse marriage' }],
        has_more: false,
      });
      expect(resultText(second)).not.toContain('Suppressed marriage');
      expect(fetchMock).toHaveBeenCalledTimes(protectedMode ? 4 : 2);
    },
  );

  it.each([true, false])(
    'applies privacy along a descendant chain (protected %s)',
    async (protectedMode) => {
      if (!protectedMode) vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
      mockWikiTree((query) => {
        expect(query.get('descendants')).toBe('3');
        return peoplePage({ 21: { Id: 21 } }, [
          person(21),
          ancestor(22, 1, { Father: 21 }),
          ancestor(23, 2, { Father: 22, IsLiving: 1 }),
          ancestor(24, 3, { Father: 23 }),
        ]);
      });
      const result = await runToolContract(getRelativesTool, { id: 21, direction: 'descendants' });
      expectParity(result);
      expect(result.structuredContent).toMatchObject({
        people: protectedMode
          ? [{ id: 22, degrees: 1, father_id: 21 }]
          : [
              { id: 22, degrees: 1, father_id: 21 },
              { id: 23, degrees: 2, father_id: 22 },
              { id: 24, degrees: 3, father_id: 23 },
            ],
      });
    },
  );

  it('makes a living root indistinguishable from a missing root', async () => {
    mockWikiTree((query) => [
      {
        status: 0,
        items:
          query.get('keys') === '31'
            ? [{ person: person(31, { IsLiving: 1, FirstName: 'Withheld Root' }) }]
            : [],
      },
    ]);
    const living = await runToolContract(getRelativesTool, { id: 31, direction: 'family' });
    const missing = await runToolContract(getRelativesTool, { id: 32, direction: 'family' });
    expectParity(living);
    expectParity(missing);
    expect(living).toEqual(missing);
    expect(living.structuredContent).toMatchObject({ found: false });
    expect(resultText(living)).toContain('genealogy_search_profiles');
  });

  it.each([
    ['family', 1],
    ['descendants', 11],
  ] as const)('rejects invalid %s depth before fetch', async (direction, generations) => {
    const fetchMock = mockWikiTree(() => []);
    const result = await runToolContract(getRelativesTool, { id: 1, direction, generations });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.InvalidParams } },
    });
    expect(resultText(result)).toContain('generations');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/**
 * A nephew (1) and his uncle (2) over a full binary pedigree `depth` generations above the uncle's parents.
 * The nephew's mother (4) is a daughter of the uncle's paternal grandfather, so that line sits one
 * generation closer to the nephew. Deeper ancestors take smaller IDs, scrambled within a generation, and the
 * nephew's walk arrives deepest first: neither ID order nor arrival order is combined-distance order.
 */
function mockSharedPedigree(depth: number) {
  const level = (position: number) => 31 - Math.clz32(position);
  const id = (position: number) =>
    (depth - level(position) + 1) * 10_000 + ((position * 3) % 2 ** level(position));
  const parents = (position: number) =>
    level(position) < depth ? { Father: id(2 * position), Mother: id(2 * position + 1) } : {};
  const viaMother = (position: number) =>
    level(position) >= 2 && position >> (level(position) - 2) === 4;
  // Heap positions above the uncle: 2 and 3 are his parents, 2p and 2p + 1 are p's parents.
  const core = Array.from({ length: 2 ** (depth + 1) - 2 }, (_, index) => index + 2);
  const rows = new Map<string, unknown[]>([
    [
      '1',
      [
        person(1, { Father: 3, Mother: 4 }),
        ancestor(3, 1, { Father: id(2), Mother: id(3) }),
        ancestor(4, 1, { Father: id(4), Mother: 5 }),
        ancestor(5, 2),
        ...[...core]
          .reverse()
          .map((p) => ancestor(id(p), viaMother(p) ? level(p) : level(p) + 1, parents(p))),
      ],
    ],
    [
      '2',
      [
        person(2, { Father: id(2), Mother: id(3) }),
        ...core.map((p) => ancestor(id(p), level(p), parents(p))),
      ],
    ],
  ]);
  return mockWikiTree((query) => {
    expect(query.get('ancestors')).toBe(String(depth + 1));
    const key = query.get('keys') ?? '';
    const walk = rows.get(key);
    expect(walk).toBeDefined();
    const start = Number(query.get('start'));
    const stride = Number(query.get('limit'));
    return peoplePage(
      { [key]: { Id: Number(key) } },
      walk?.slice(start, start + stride) ?? [],
      start + stride < (walk?.length ?? 0) ? more : '',
    );
  });
}

/** mockSharedPedigree(4) by combined distance, then ID: 2/1, 2/2, 3/2, 3/3, 4/3, 4/4, 5/4. */
const sharedOrder = [
  40000, 40001, 30000, 30001, 30002, 30003, 20000, 20003, 20001, 20002, 20004, 20005, 20006, 20007,
  10000, 10003, 10006, 10009, 10001, 10002, 10004, 10005, 10007, 10008, 10010, 10011, 10012, 10013,
  10014, 10015,
];
const omittedParents = (ids: number[]) =>
  ids.flatMap((child_id) => [
    { child_id, parent: 'father', reason: 'parent_omitted' },
    { child_id, parent: 'mother', reason: 'parent_omitted' },
  ]);
/** Open ends of mockSharedPedigree(4) at five generations, in 0.3.0 order. */
const sharedOpenEndsA = omittedParents([5, 10009, 10006, 10003, 10000]);
const sharedOpenEndsB = omittedParents([
  10000, 10003, 10006, 10009, 10012, 10015, 10002, 10005, 10008, 10011, 10014, 10001, 10004, 10007,
  10010, 10013,
]);
const sharedNearest = [
  { id: 40000, generations_from_a: 2, generations_from_b: 1 },
  { id: 40001, generations_from_a: 2, generations_from_b: 1 },
];

/** The structured result as a client receives it: keys holding undefined do not survive JSON. */
function comparison(result: Awaited<ReturnType<typeof runToolContract>>) {
  expectParity(result);
  return findCommonAncestorsOutput.parse(JSON.parse(JSON.stringify(result.structuredContent)));
}
const ids = (rows: { id: number }[] | undefined) => rows?.map((row) => row.id);

describe('genealogy_find_common_ancestors', () => {
  it.each([
    { a: 11, b: 21, distances: [1, 0] },
    { a: 21, b: 11, distances: [0, 1] },
  ])('reports the direct-line root ($a versus $b)', async ({ a, b, distances }) => {
    mockWikiTree((query) =>
      query.get('keys') === '11'
        ? peoplePage({ 11: { Id: 11 } }, [
            person(11, { Father: 21 }),
            ancestor(21, 1, { Father: 31 }),
            ancestor(31, 2),
          ])
        : peoplePage({ 21: { Id: 21 } }, [person(21, { Father: 31 }), ancestor(31, 1)]),
    );
    const result = await runToolContract(findCommonAncestorsTool, { a, b, generations: 2 });
    expectParity(result);
    const direct = { id: 21, generations_from_a: distances[0], generations_from_b: distances[1] };
    expect(result.structuredContent).toMatchObject({
      common: [direct, { id: 31 }],
      nearest: [direct],
    });
    const page = comparison(result);
    expect(page).toMatchObject({ common_total: 2, has_more: false });
    expect(page).not.toHaveProperty('next_offset');
  });

  it('recognizes one canonical starting profile from different keys', async () => {
    mockWikiTree((query) => {
      const key = query.get('keys') ?? '';
      return peoplePage({ [key]: { Id: 21 } }, [person(21, { Father: 31 }), ancestor(31, 1)]);
    });
    const result = await runToolContract(findCommonAncestorsTool, { a: 'Fixture-21', b: 21 });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      a: { id: 21 },
      b: { id: 21 },
      same_profile: true,
      common: [],
      nearest: [],
      searched_a: 1,
      searched_b: 1,
    });
    const page = comparison(result);
    expect(page).toMatchObject({
      common_total: 0,
      has_more: false,
      open_end_count_a: 3,
      open_end_count_b: 3,
    });
    for (const absent of ['open_ends_a', 'open_ends_b', 'next_offset', 'guidance', 'notices'])
      expect(page).not.toHaveProperty(absent);
    const offsetPage = await runToolContract(findCommonAncestorsTool, {
      a: 'Fixture-21',
      b: 21,
      offset: 5,
    });
    expectParity(offsetPage);
    expect(offsetPage.structuredContent).toMatchObject({ same_profile: true, common: [] });
    expect(comparison(offsetPage)).not.toHaveProperty('notices');
    expect(resultText(offsetPage)).not.toContain('No shared ancestors at offset');
  });
  it('keeps the typed denial from the second walk when cancelling the first walk', async () => {
    vi.stubGlobal('fetch', (url: URL, options: RequestInit) => {
      if (url.searchParams.get('keys') === '42') {
        return Promise.resolve(
          Response.json(
            peoplePage(
              {
                42: { Id: 42, status: 'Ancestor/Descendant permission denied.' },
              },
              [],
            ),
          ),
        );
      }
      const signal = options.signal;
      return new Promise<Response>((_, reject) => {
        if (signal?.aborted) reject(signal.reason);
        else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const result = await runToolContract(findCommonAncestorsTool, { a: 41, b: 42 });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.Forbidden,
          data: { reason: 'pedigree_permission_denied', retryable: false },
        },
      },
    });
    expect(resultText(result)).toContain('different starting profile');
  });

  it('excludes a shared visible ancestor reached only through a hidden profile on one side', async () => {
    mockWikiTree((query) => {
      if (query.get('keys') === '41') {
        return peoplePage({ 41: { Id: 41 } }, [
          person(41, { Father: 905 }),
          ancestor(905, 1, { IsLiving: 1, Father: 43 }),
          ancestor(43, 2),
        ]);
      }
      expect(query.get('keys')).toBe('42');
      return peoplePage({ 42: { Id: 42 } }, [person(42, { Father: 43 }), ancestor(43, 1)]);
    });
    const result = await runToolContract(findCommonAncestorsTool, {
      a: 41,
      b: 42,
      include_open_ends: true,
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      common: [],
      nearest: [],
      searched_a: 0,
      searched_b: 1,
      open_ends_a: expect.arrayContaining([
        { child_id: 41, parent: 'father', reason: 'parent_unavailable' },
      ]),
    });
    expect(result.structuredContent).toMatchObject({
      common_total: 0,
      open_end_count_a: 2,
      open_end_count_b: 3,
    });
    expect(resultText(result)).not.toMatch(/905|Fixture-43/);
  });

  it('gives the same guidance for missing and withheld roots and rejects an invalid generation bound', async () => {
    const fetchMock = mockWikiTree((query) => {
      const id = Number(query.get('keys'));
      if (id === 92) return peoplePage({ 92: { status: 'Profile not found' } }, []);
      return peoplePage({ [id]: { Id: id } }, [person(id, { IsLiving: id === 91 ? 1 : 0 })]);
    });
    const living = await runToolContract(findCommonAncestorsTool, { a: 91, b: 93 });
    const missing = await runToolContract(findCommonAncestorsTool, { a: 92, b: 93 });
    expectParity(living);
    expectParity(missing);
    expect(living).toEqual(missing);
    expect(living.structuredContent).toMatchObject({ found: false });
    expect(resultText(living)).toContain('genealogy_search_profiles');
    expect(living.structuredContent).toEqual({
      source: 'wikitree',
      found: false,
      guidance:
        'Use genealogy_search_profiles to find a visible profile and its current WikiTree ID.',
    });
    const invalid = await runToolContract(findCommonAncestorsTool, {
      a: 91,
      b: 93,
      generations: 26,
    });
    expect(invalid).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
      },
    });
    expect(resultText(invalid)).toContain('generations');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each([true, false])(
    'uses shortest paths across duplicate ancestry and returns all nearest ties (protected %s)',
    async (protectedMode) => {
      if (!protectedMode) vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
      const fetchMock = mockWikiTree((query) => {
        expect(query.get('ancestors')).toBe('4');
        const key = Number(query.get('keys'));
        if (key === 51 && query.get('start') === '0')
          return peoplePage(
            { 51: { Id: 51 } },
            [
              person(51, { Father: 61, Mother: 63 }),
              ancestor(61, 3, { Father: 62 }),
              ancestor(63, 1, { Father: 61, Mother: 64 }),
              ancestor(62, 2, { Father: 65 }),
            ],
            more,
          );
        if (key === 51) {
          expect(query.get('start')).toBe('1000');
          return peoplePage({ 51: { Id: 51 } }, [
            ancestor(61, 1, { Father: 62 }),
            ancestor(64, 2),
            ancestor(65, 3),
          ]);
        }
        expect(key).toBe(52);
        return peoplePage({ 52: { Id: 52 } }, [
          person(52, { Father: 62, Mother: 66 }),
          ancestor(62, 1, { Father: 65 }),
          ancestor(65, 2),
          ancestor(66, 1, { Father: 61 }),
          ancestor(61, 2, { Father: 62 }),
        ]);
      });
      const result = await runToolContract(findCommonAncestorsTool, {
        a: 51,
        b: 52,
        generations: 4,
      });
      expectParity(result);
      const nearest = [
        { id: 61, generations_from_a: 1, generations_from_b: 2 },
        { id: 62, generations_from_a: 2, generations_from_b: 1 },
      ];
      expect(result.structuredContent).toMatchObject({
        a: { id: 51 },
        b: { id: 52 },
        generations: 4,
        searched_a: 5,
        searched_b: 4,
        common: [...nearest, { id: 65, generations_from_a: 3, generations_from_b: 2 }],
        nearest,
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    },
  );

  it('reports empty intersection with scope and next steps', async () => {
    mockWikiTree((query) => {
      const id = Number(query.get('keys'));
      return peoplePage({ [id]: { Id: id } }, [person(id)]);
    });
    const result = await runToolContract(findCommonAncestorsTool, { a: 71, b: 72 });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      common: [],
      nearest: [],
      generations: 10,
      searched_a: 0,
      searched_b: 0,
    });
    expect(resultText(result)).toContain('genealogy_get_relatives');
    const page = comparison(result);
    expect(page).toMatchObject({ common_total: 0, has_more: false });
    expect(page).not.toHaveProperty('notices');
  });

  it('orders every shared ancestor by combined distance, then numeric ID, with open-end lists on request', async () => {
    mockSharedPedigree(4);
    const result = comparison(
      await runToolContract(findCommonAncestorsTool, {
        a: 1,
        b: 2,
        generations: 5,
        limit: 2000,
        include_open_ends: true,
      }),
    );
    expect(ids(result.common)).toEqual(sharedOrder);
    expect(result).toMatchObject({
      searched_a: 33,
      searched_b: 30,
      nearest: sharedNearest,
      open_ends_a: sharedOpenEndsA,
      open_ends_b: sharedOpenEndsB,
    });
    expect(result.common?.slice(2, 4)).toMatchObject([
      { id: 30000, generations_from_a: 2, generations_from_b: 2 },
      { id: 30001, generations_from_a: 3, generations_from_b: 2 },
    ]);
    expect(result).not.toHaveProperty('notices');
  });

  it('pages shared ancestors from next_offset to a last page, keeping nearest complete and open ends counted', async () => {
    const fetchMock = mockSharedPedigree(4);
    const input = { a: 1, b: 2, generations: 5 };
    const first = comparison(await runToolContract(findCommonAncestorsTool, input));
    expect(first).toMatchObject({
      offset: 0,
      limit: 25,
      common_total: 30,
      has_more: true,
      next_offset: 25,
      nearest: sharedNearest,
      open_end_count_a: 10,
      open_end_count_b: 32,
    });
    expect(ids(first.common)).toEqual(sharedOrder.slice(0, 25));
    for (const absent of ['open_ends_a', 'open_ends_b', 'notices', 'guidance'])
      expect(first).not.toHaveProperty(absent);

    const second = comparison(
      await runToolContract(findCommonAncestorsTool, { ...input, offset: first.next_offset }),
    );
    expect(second).toMatchObject({
      offset: 25,
      common_total: 30,
      has_more: false,
      nearest: sharedNearest,
    });
    expect(ids(second.common)).toEqual([10011, 10012, 10013, 10014, 10015]);
    expect(second).not.toHaveProperty('next_offset');

    const whole = comparison(
      await runToolContract(findCommonAncestorsTool, { ...input, limit: 2000 }),
    );
    expect([...(first.common ?? []), ...(second.common ?? [])]).toEqual(whole.common);
    // Every page repeats both single-request walks.
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('serves the last row, then reports an offset past the end without claiming no shared ancestors', async () => {
    mockSharedPedigree(4);
    const input = { a: 1, b: 2, generations: 5 };
    const last = comparison(
      await runToolContract(findCommonAncestorsTool, {
        ...input,
        offset: 29,
        include_open_ends: true,
      }),
    );
    expect(last).toMatchObject({
      common: [{ id: 10015, generations_from_a: 5, generations_from_b: 4 }],
      common_total: 30,
      has_more: false,
      open_end_count_a: 10,
      open_end_count_b: 32,
      open_ends_a: sharedOpenEndsA,
      open_ends_b: sharedOpenEndsB,
    });
    for (const absent of ['next_offset', 'notices']) expect(last).not.toHaveProperty(absent);

    const fullLast = comparison(
      await runToolContract(findCommonAncestorsTool, { ...input, offset: 25, limit: 5 }),
    );
    expect(ids(fullLast.common)).toEqual([10011, 10012, 10013, 10014, 10015]);
    expect(fullLast).toMatchObject({ limit: 5, has_more: false });
    expect(fullLast).not.toHaveProperty('next_offset');

    const pastEndResult = await runToolContract(findCommonAncestorsTool, { ...input, offset: 30 });
    const pastEnd = comparison(pastEndResult);
    expect(pastEnd).toMatchObject({
      offset: 30,
      common: [],
      common_total: 30,
      has_more: false,
      nearest: sharedNearest,
      notices: ['No shared ancestors at offset 30; common_total is 30.'],
    });
    for (const absent of ['next_offset', 'guidance']) expect(pastEnd).not.toHaveProperty(absent);
    expect(resultText(pastEndResult)).toContain('common_total is 30');

    const both = comparison(
      await runToolContract(findCommonAncestorsTool, { ...input, offset: 5000, limit: 3000 }),
    );
    expect(both).toMatchObject({
      limit: 2000,
      common: [],
      notices: [
        'The requested page size was capped at 2,000 shared ancestors.',
        'No shared ancestors at offset 5000; common_total is 30.',
      ],
    });
  });

  it('caps a page at 2,000 shared ancestors and continues across every page', async () => {
    const fetchMock = mockSharedPedigree(11);
    const input = { a: 1, b: 2, generations: 12, limit: 3000 };
    const capNotice = ['The requested page size was capped at 2,000 shared ancestors.'];
    const first = comparison(await runToolContract(findCommonAncestorsTool, input));
    expect(first).toMatchObject({
      limit: 2000,
      common_total: 4094,
      has_more: true,
      next_offset: 2000,
      notices: capNotice,
      nearest: [
        { id: 110000, generations_from_a: 2, generations_from_b: 1 },
        { id: 110001, generations_from_a: 2, generations_from_b: 1 },
      ],
    });
    expect(first.common).toHaveLength(2000);
    expect(first.common?.[1999]).toMatchObject({
      id: 20977,
      generations_from_a: 11,
      generations_from_b: 10,
    });

    const second = comparison(
      await runToolContract(findCommonAncestorsTool, { ...input, offset: first.next_offset }),
    );
    expect(second).toMatchObject({ offset: 2000, next_offset: 4000, notices: capNotice });
    expect(second.common).toHaveLength(2000);
    expect(second.common?.[0]).toMatchObject({ id: 20978 });
    expect(second.common?.[1999]).toMatchObject({ id: 11953 });

    const third = comparison(
      await runToolContract(findCommonAncestorsTool, { ...input, offset: second.next_offset }),
    );
    expect(third).toMatchObject({ offset: 4000, has_more: false, notices: capNotice });
    expect(third).not.toHaveProperty('next_offset');
    expect(third.common).toHaveLength(94);
    expect(third.common?.[0]).toMatchObject({ id: 11954 });
    expect(third.common?.at(-1)).toMatchObject({
      id: 12047,
      generations_from_a: 12,
      generations_from_b: 11,
    });

    const all = [...(first.common ?? []), ...(second.common ?? []), ...(third.common ?? [])];
    expect(new Set(ids(all)).size).toBe(4094);
    // Distance-major keys: with unique IDs, a sorted sequence is strictly ordered with no overlap or gap.
    const keys = all.map((row) => (row.generations_from_a + row.generations_from_b) * 1e6 + row.id);
    expect(keys).toEqual([...keys].sort((left, right) => left - right));
    // Five upstream pages per walk, two walks per call, three calls.
    expect(fetchMock).toHaveBeenCalledTimes(30);
  });

  it.each([
    [{ limit: 0 }, 'limit'],
    [{ offset: -1 }, 'offset'],
  ])('rejects %o before fetch', async (bounds, field) => {
    const fetchMock = mockWikiTree(() => []);
    const result = await runToolContract(findCommonAncestorsTool, { a: 1, b: 2, ...bounds });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
      },
    });
    expect(resultText(result)).toContain(`${field}: Too small`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails an incomplete walk without exposing provider data', async () => {
    mockWikiTree((query) => {
      if (query.get('start') === '1000') return peoplePage({ 81: { Id: 81 } }, [], more);
      return peoplePage(
        { 81: { Id: 81 } },
        [person(81, { FirstName: 'Undelivered Record' })],
        more,
      );
    });
    const result = await runToolContract(findCommonAncestorsTool, {
      a: 81,
      b: '00081',
      generations: 3,
    });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: JsonRpcErrorCode.ServiceUnavailable, data: { reason: 'walk_incomplete' } },
      },
    });
    expect(resultText(result)).toContain('fewer generations');
    expect(JSON.stringify(result)).not.toContain('Undelivered Record');
  });

  it('reports walk_deadline with exact recovery when find_common_ancestors exceeds 45s (#30)', async () => {
    const deadline = new AbortController();
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
      ms === 45_000 ? deadline.signal : originalTimeout(ms),
    );
    vi.stubGlobal('fetch', (_url: URL, options: RequestInit) => {
      deadline.abort(new DOMException('WikiTree deadline reached', 'TimeoutError'));
      return Promise.reject(options.signal?.reason);
    });
    const result = await runToolContract(findCommonAncestorsTool, { a: 1, b: 2, generations: 15 });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.Timeout,
          data: {
            reason: 'walk_deadline',
            retryable: true,
            recovery: {
              hint: 'Retry with fewer generations, or read one branch with genealogy_get_relatives.',
            },
          },
        },
      },
    });
  });

  it('builds deterministic line_from_a and line_from_b on nearest rows with link_status, and omits them on common (#43, #38)', async () => {
    // Diamond pedigree on a (1 -> father 2 and mother 3, both -> father 4) and direct link from b (5 -> mother 4).
    mockWikiTree((query) => {
      const key = query.get('keys');
      if (key === '1') {
        return peoplePage({ 1: { Id: 1 } }, [
          person(1, { Father: 2, Mother: 3, DataStatus: { Father: 30, Mother: 20 } }),
          ancestor(2, 1, { Father: 4, DataStatus: { Father: '10' } }),
          ancestor(3, 1, { Father: 4, DataStatus: { Father: 20 } }),
          ancestor(4, 2, { Father: 6 }),
          ancestor(6, 3),
        ]);
      }
      if (key === '2') {
        return peoplePage({ 2: { Id: 2 } }, [
          person(2, { Father: 4, DataStatus: { Father: '10' } }),
          ancestor(4, 1, { Father: 6 }),
          ancestor(6, 2),
        ]);
      }
      return peoplePage({ 5: { Id: 5 } }, [
        person(5, { Mother: 4, DataStatus: { Mother: 5 } }),
        ancestor(4, 1, { Father: 6 }),
        ancestor(6, 2),
      ]);
    });
    const result = comparison(
      await runToolContract(findCommonAncestorsTool, { a: 1, b: 5, generations: 4 }),
    );
    // Father-before-mother tie-breaking picks 1 -> 2 -> 4 over 1 -> 3 -> 4.
    expect(result.nearest).toMatchObject([
      {
        id: 4,
        generations_from_a: 2,
        generations_from_b: 1,
        line_from_a: [
          { id: 2, wikitree_id: 'Fixture-2', link: 'father', link_status: 'confirmed_with_dna' },
          { id: 4, wikitree_id: 'Fixture-4', link: 'father', link_status: 'uncertain' },
        ],
        line_from_b: [
          { id: 4, wikitree_id: 'Fixture-4', link: 'mother', link_status: 'non_biological' },
        ],
      },
    ]);
    // Common rows do not carry descent lines.
    expect(result.common?.[0]).not.toHaveProperty('line_from_a');
    expect(result.common?.[0]).not.toHaveProperty('line_from_b');
    // Direct-line ancestor has empty line [] for distance 0.
    const direct = comparison(
      await runToolContract(findCommonAncestorsTool, { a: 1, b: 2, generations: 4 }),
    );
    expect(direct.nearest).toMatchObject([
      {
        id: 2,
        generations_from_a: 1,
        generations_from_b: 0,
        line_from_a: [{ id: 2, link: 'father', link_status: 'confirmed_with_dna' }],
        line_from_b: [],
      },
    ]);

    // When opt-out upstream Meta.Degrees has no publishable parent chain of that exact length, line is omitted with a notice.
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
    mockWikiTree((query) => {
      const key = query.get('keys');
      return key === '1'
        ? peoplePage({ 1: { Id: 1 } }, [person(1), ancestor(99, 2)])
        : peoplePage({ 2: { Id: 2 } }, [person(2, { Father: 99 }), ancestor(99, 1)]);
    });
    const unlinked = comparison(
      await runToolContract(findCommonAncestorsTool, { a: 1, b: 2, generations: 4 }),
    );
    expect(unlinked.nearest?.[0]).toMatchObject({
      id: 99,
      generations_from_a: 2,
      generations_from_b: 1,
      line_from_b: [{ id: 99, link: 'father' }],
    });
    expect(unlinked.nearest?.[0]).not.toHaveProperty('line_from_a');
    expect(unlinked.notices).toContain(
      'One or more lines of descent could not be shown because the connecting parent links are not publishable at that distance.',
    );
  });
});
