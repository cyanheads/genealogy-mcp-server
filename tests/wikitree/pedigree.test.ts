/** @fileoverview WikiTree family and pedigree tests through the MCP contract. */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
  it('returns identical immediate family for explicit depth one and omitted depth', async () => {
    mockWikiTree(() => [
      { status: 0, items: [{ person: person(1, { Children: [person(5), person(6)] }) }] },
    ]);
    const input = { id: 1, direction: 'family', offset: 1, limit: 1 } as const;
    const one = await runToolContract(getRelativesTool, { ...input, generations: 1 });
    expectParity(one);
    expect(one.structuredContent).toMatchObject({ people: [{ id: 6, roles: ['child'] }] });
    expect(one.structuredContent).toEqual(
      (await runToolContract(getRelativesTool, input)).structuredContent,
    );
  });

  it.each(['ancestors', 'descendants'] as const)(
    'verifies earlier %s only when a late redirected root is visible',
    async (direction) => {
      const resolved = { 'Merged-1': { Id: 1, status: 'Redirected to 2/Fixture-2' } };
      let living = 0;
      const fetch = mockWikiTree((q) => {
        const start = Number(q.get('start'));
        if (!start)
          return peoplePage(
            resolved,
            [ancestor(5, 1, { Father: direction === 'descendants' ? 2 : undefined })],
            more,
          );
        if (start === 100)
          return peoplePage(
            resolved,
            [ancestor(6, 1, { Father: direction === 'descendants' ? 2 : undefined })],
            more,
          );
        if (start === 200)
          return peoplePage(
            resolved,
            [
              person(2, {
                IsLiving: living,
                ...(direction === 'ancestors' ? { Father: 5, Mother: 6 } : {}),
              }),
            ],
            more,
          );
        return peoplePage(resolved, [ancestor(7, 2)]);
      });
      const input = { id: 'Merged-1', direction, limit: 1 };
      const first = await runToolContract(getRelativesTool, input);
      expectParity(first);
      expect(first.structuredContent).toMatchObject({
        root: { id: 2 },
        people: [{ id: 5 }],
        next_offset: 1,
      });
      expect(fetch).toHaveBeenCalledTimes(3);
      const second = await runToolContract(getRelativesTool, { ...input, offset: 1 });
      expectParity(second);
      expect(second.structuredContent).toMatchObject({ people: [{ id: 6 }], has_more: false });
      living = 1;
      const hidden = await runToolContract(getRelativesTool, input);
      expectParity(hidden);
      expect(hidden.structuredContent).toMatchObject({ found: false });
      expect(resultText(hidden)).not.toContain('Fixture-5');
    },
  );

  it('rejects a changed resolution while waiting for the root', async () => {
    mockWikiTree((q) =>
      q.get('start') === '0'
        ? peoplePage({ 1: { Id: 1 } }, [ancestor(7, 1)], more)
        : peoplePage({ 1: { Id: 2 } }, [person(2)]),
    );
    expect(
      resultText(await runToolContract(getRelativesTool, { id: 1, direction: 'ancestors' })),
    ).toContain('walk_incomplete');
  });

  it('finds the shared father when both roots arrive on the final page', async () => {
    mockWikiTree((q) => {
      const id = Number(q.get('keys'));
      const resolution = { [id]: { Id: id } };
      return q.get('start') === '0'
        ? peoplePage(resolution, [ancestor(10, 1)], more)
        : peoplePage(resolution, [person(id, { Father: 10 })]);
    });
    const result = await runToolContract(findCommonAncestorsTool, { a: 1, b: 2, generations: 1 });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({ common: [{ id: 10 }] });
  });
  it('states the policy independently of hidden relatives and combines page notices', async () => {
    mockWikiTree((query) =>
      query.get('action') === 'getPeople'
        ? peoplePage({ '1': { Id: 1 } }, [ancestor(1, 0)])
        : [
            {
              status: 0,
              items: [
                {
                  person: person(Number(query.get('keys')), {
                    Children: query.get('keys') === '2' ? [person(9, { IsLiving: 1 })] : [],
                  }),
                },
              ],
            },
          ],
    );
    const read = async (
      direction: Parameters<typeof getRelativesTool.handler>[0]['direction'],
      offset = 0,
      id = 1,
    ) => {
      const result = await runToolContract(getRelativesTool, {
        id,
        direction,
        offset,
        limit: offset ? 1001 : 1,
      });
      expectParity(result);
      return getRelativesTool.output.parse(result.structuredContent).notices;
    };
    const warning = await read('family');
    expect(warning).toEqual([expect.stringContaining('living')]);
    expect(await read('family', 0, 2)).toEqual(warning);
    expect(await read('descendants')).toEqual(warning);
    expect(await read('ancestors')).toBeUndefined();
    expect(await read('ancestors', 3)).toEqual([
      expect.stringContaining('1,000'),
      expect.stringContaining('offset 0'),
    ]);
    expect(await read('family', 3)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('living'),
        expect.stringContaining('offset 0'),
        expect.stringContaining('1,000'),
      ]),
    );
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
    expect(await read('family')).toBeUndefined();
    expect(await read('descendants')).toBeUndefined();
  });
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
    ['family', 2],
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

  it('includes deceased privacy 35 and 40 relatives with privacy_limited while withholding privacy 30 and living 35/40 across family, ancestors, and descendants (#52)', async () => {
    // 1. Immediate family: Johnson-87199 (60) with children at privacy 40, 35, 30, living 40, living 35.
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      if (url.searchParams.get('action') === 'getPeople') {
        const keys = (url.searchParams.get('keys') ?? '').split(',').map(Number);
        const catalog = new Map<number, ReturnType<typeof person>>([
          [24520352, person(24520352, { Name: 'Johnson-87199', Privacy: 60, IsLiving: 0 })],
          [24520396, person(24520396, { Name: 'Tubbs-1423', Privacy: 35, IsLiving: 0 })],
        ]);
        return Promise.resolve(
          Response.json(
            peoplePage(
              Object.fromEntries(keys.map((id) => [id, { Id: id }])),
              keys.flatMap((id) => {
                const row = catalog.get(id);
                return row ? [row] : [];
              }),
            ),
          ),
        );
      }
      return Promise.resolve(
        Response.json([
          {
            status: 0,
            items: [
              {
                person: person(24520352, {
                  Name: 'Johnson-87199',
                  Privacy: 60,
                  IsLiving: 0,
                  Children: [
                    person(22887843, {
                      Name: 'Johnson-81647',
                      Privacy: 40,
                      IsLiving: 0,
                      FirstName: undefined,
                      RealName: 'Edna',
                      LastNameAtBirth: 'Johnson',
                      LastNameCurrent: 'Johnson',
                      BirthDateDecade: '1910s',
                      DeathDateDecade: '2000s',
                      Father: 24520352,
                      Mother: 24520396,
                    }),
                    person(3501, {
                      Name: 'Privacy35-1',
                      Privacy: 35,
                      IsLiving: 0,
                      Father: 24520352,
                    }),
                    person(3001, {
                      Name: 'Privacy30-1',
                      Privacy: 30,
                      IsLiving: 0,
                      Father: 24520352,
                    }),
                    person(3502, {
                      Name: 'Living35-1',
                      Privacy: 35,
                      IsLiving: 1,
                      Father: 24520352,
                    }),
                    person(4002, {
                      Name: 'Living40-1',
                      Privacy: 40,
                      IsLiving: 1,
                      Father: 24520352,
                    }),
                  ],
                }),
              },
            ],
          },
        ]),
      );
    });
    const family = await runToolContract(getRelativesTool, {
      id: 'Johnson-87199',
      direction: 'family',
    });
    expectParity(family);
    const familyOut = getRelativesTool.output.parse(family.structuredContent);
    expect(familyOut.people).toMatchObject([
      {
        id: 22887843,
        wikitree_id: 'Johnson-81647',
        name: 'Edna Johnson',
        privacy_limited: true,
        father_id: 24520352,
        mother_id: 24520396,
        roles: ['child'],
      },
      {
        id: 3501,
        privacy_limited: true,
        father_id: 24520352,
        roles: ['child'],
      },
    ]);
    expect(resultText(family)).not.toMatch(/Privacy30-1|Living35-1|Living40-1/);

    // 2. Ancestors walk traverses through deceased privacy 35 and 40, stops at privacy 30 and living 35/40.
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      return Promise.resolve(
        Response.json(
          peoplePage({ 1: { Id: 1 } }, [
            person(1, { Privacy: 40, IsLiving: 0, Father: 2, Mother: 5 }),
            ancestor(2, 1, { Privacy: 35, IsLiving: 0, Father: 3, Mother: 4 }),
            ancestor(3, 2, { Privacy: 40, IsLiving: 0 }),
            ancestor(4, 2, { Privacy: 30, IsLiving: 0, Father: 6 }),
            ancestor(5, 1, { Privacy: 40, IsLiving: 1, Father: 7 }),
            ancestor(6, 3, { Privacy: 60, IsLiving: 0 }),
            ancestor(7, 2, { Privacy: 60, IsLiving: 0 }),
          ]),
        ),
      );
    });
    const ancestors = await runToolContract(getRelativesTool, {
      id: 1,
      direction: 'ancestors',
      generations: 3,
    });
    expectParity(ancestors);
    const ancestorsOut = getRelativesTool.output.parse(ancestors.structuredContent);
    expect(ancestorsOut.root).toMatchObject({ id: 1, privacy_limited: true });
    expect(ancestorsOut.people).toMatchObject([
      { id: 2, degrees: 1, privacy_limited: true, father_id: 3 },
      { id: 3, degrees: 2, privacy_limited: true },
    ]);
    expect(ancestorsOut.people?.[0]?.mother_id).toBeUndefined();
    expect(resultText(ancestors)).not.toMatch(/Fixture-4|Fixture-5|Fixture-6|Fixture-7/);

    // 3. Descendants walk traverses through deceased privacy 35/40 (including privacy 40 root) and excludes non-root privacy 30 children.
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      return Promise.resolve(
        Response.json(
          peoplePage({ 10: { Id: 10 } }, [
            person(10, { Privacy: 40, IsLiving: 0 }),
            ancestor(11, 1, { Privacy: 35, IsLiving: 0, Father: 10 }),
            ancestor(12, 2, { Privacy: 60, IsLiving: 0, Father: 11 }),
            ancestor(13, 1, { Privacy: 30, IsLiving: 0, Father: 10 }),
            ancestor(14, 2, { Privacy: 60, IsLiving: 0, Father: 13 }),
            ancestor(15, 1, { Privacy: 35, IsLiving: 1, Father: 10 }),
          ]),
        ),
      );
    });
    const descendants = await runToolContract(getRelativesTool, {
      id: 10,
      direction: 'descendants',
      generations: 2,
    });
    expectParity(descendants);
    const descendantsOut = getRelativesTool.output.parse(descendants.structuredContent);
    expect(descendantsOut.people).toMatchObject([
      { id: 11, degrees: 1, privacy_limited: true, father_id: 10 },
      { id: 12, degrees: 2, privacy_limited: false, father_id: 11 },
    ]);
    expect(resultText(descendants)).not.toMatch(/Fixture-13|Fixture-14|Fixture-15/);

    // 4. Cross-page repeated-row consistency rejects a privacy flip across the 35 boundary (30 <-> 35).
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      if (url.searchParams.get('start') === '0') {
        return Promise.resolve(
          Response.json(
            peoplePage(
              { 1: { Id: 1 } },
              [person(1), ancestor(2, 1, { Father: 1, Privacy: 35, IsLiving: 0 })],
              more,
            ),
          ),
        );
      }
      return Promise.resolve(
        Response.json(
          peoplePage({ 1: { Id: 1 } }, [
            ancestor(2, 1, { Father: 1, Privacy: 30, IsLiving: 0 }),
            ancestor(3, 1, { Father: 1, Privacy: 60, IsLiving: 0 }),
          ]),
        ),
      );
    });
    const inconsistent = await runToolContract(getRelativesTool, {
      id: 1,
      direction: 'descendants',
      limit: 1,
    });
    expect(inconsistent).toMatchObject({
      isError: true,
      structuredContent: { error: { data: { reason: 'walk_incomplete' } } },
    });
  });

  it('blocks pedigree walks symmetrically for a deceased Privacy 30 root while allowing Privacy 35 roots (#52)', async () => {
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      const rootPrivacy = key === '30' ? 30 : 35;
      const rootId = rootPrivacy;
      if (url.searchParams.has('ancestors')) {
        return Promise.resolve(
          Response.json(
            peoplePage({ [rootId]: { Id: rootId } }, [
              person(rootId, { Privacy: rootPrivacy, IsLiving: 0, Father: 200, Mother: 0 }),
              ancestor(200, 1, { Privacy: 60, IsLiving: 0 }),
            ]),
          ),
        );
      }
      if (url.searchParams.has('descendants')) {
        return Promise.resolve(
          Response.json(
            peoplePage({ [rootId]: { Id: rootId } }, [
              person(rootId, { Privacy: rootPrivacy, IsLiving: 0, Father: 200, Mother: 0 }),
              ancestor(300, 1, { Privacy: 60, IsLiving: 0, Father: rootId }),
            ]),
          ),
        );
      }
      return Promise.resolve(Response.json(peoplePage({ 200: { Id: 200 } }, [person(200)])));
    });

    const anc30 = await runToolContract(getRelativesTool, {
      id: 30,
      direction: 'ancestors',
      generations: 2,
    });
    const desc30 = await runToolContract(getRelativesTool, {
      id: 30,
      direction: 'descendants',
      generations: 2,
    });
    expectParity(anc30);
    expectParity(desc30);
    const anc30Out = getRelativesTool.output.parse(anc30.structuredContent);
    const desc30Out = getRelativesTool.output.parse(desc30.structuredContent);
    expect(anc30Out.root).toMatchObject({ id: 30, privacy_limited: true });
    expect(anc30Out.people).toEqual([]);
    expect(desc30Out.root).toMatchObject({ id: 30, privacy_limited: true });
    expect(desc30Out.people).toEqual([]);
    expect(anc30Out.open_ends).toEqual(desc30Out.open_ends);
    expect(resultText(anc30)).not.toContain('Fixture-200');
    expect(resultText(desc30)).not.toContain('Fixture-300');

    // Positive control: Privacy 35 deceased root walks symmetrically in both directions.
    const anc35 = await runToolContract(getRelativesTool, {
      id: 35,
      direction: 'ancestors',
      generations: 2,
    });
    const desc35 = await runToolContract(getRelativesTool, {
      id: 35,
      direction: 'descendants',
      generations: 2,
    });
    expectParity(anc35);
    expectParity(desc35);
    expect(getRelativesTool.output.parse(anc35.structuredContent).people).toMatchObject([
      { id: 200, degrees: 1 },
    ]);
    expect(getRelativesTool.output.parse(desc35.structuredContent).people).toMatchObject([
      { id: 300, degrees: 1, father_id: 35 },
    ]);
  });

  it('reports upstream_timeout on overall 45s deadline expiry and keeps caller cancellation as RequestCancelled for direction family (#88)', async () => {
    const deadline = new AbortController();
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((ms) => (ms === 45_000 ? deadline.signal : originalTimeout(ms)));
    const actions: string[] = [];
    vi.stubGlobal('fetch', (input: URL, options?: RequestInit) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const action = url.searchParams.get('action') ?? '';
      actions.push(action);
      if (action === 'getRelatives') {
        return Promise.resolve(
          Response.json([
            {
              status: 0,
              items: [{ person: person(11, { IsRedirect: 0, Father: 10 }) }],
            },
          ]),
        );
      }
      deadline.abort(new DOMException('WikiTree deadline reached', 'TimeoutError'));
      return Promise.reject(options?.signal?.reason);
    });

    const timedOut = await runToolContract(getRelativesTool, { id: 11, direction: 'family' });
    expect(timedOut).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.Timeout,
          data: {
            reason: 'upstream_timeout',
            retryable: true,
            recovery: { hint: 'The source did not answer. Retry in a minute.' },
          },
        },
      },
    });
    expect(resultText(timedOut)).toContain('upstream_timeout');
    expect(resultText(timedOut)).toContain('The source did not answer. Retry in a minute.');
    expect(actions).toEqual(['getRelatives', 'getPeople']);
    expect(timeoutSpy.mock.calls.filter(([ms]) => ms === 45_000)).toHaveLength(1);

    timeoutSpy.mockRestore();
    const caller = new AbortController();
    const callerReason = new DOMException('Caller cancelled', 'AbortError');
    vi.stubGlobal('fetch', (input: URL, options?: RequestInit) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      caller.abort(callerReason);
      return Promise.reject(options?.signal?.reason);
    });
    const cancelled = await runToolContract(
      getRelativesTool,
      { id: 11, direction: 'family' },
      { context: { signal: caller.signal } },
    );
    expect(cancelled).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
    });
    expect(resultText(cancelled)).not.toContain('upstream_timeout');

    const directCaller = new AbortController();
    const directReason = new DOMException('Direct caller cancel', 'AbortError');
    vi.stubGlobal('fetch', (input: URL, options?: RequestInit) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      directCaller.abort(directReason);
      return Promise.reject(options?.signal?.reason);
    });
    const directCtx = createMockContext({
      signal: directCaller.signal,
      errors: getRelativesTool.errors,
    });
    const directInput = getRelativesTool.input.parse({ id: 11, direction: 'family' });
    let directError: unknown;
    try {
      await getRelativesTool.handler(directInput, directCtx);
    } catch (error) {
      directError = error;
    }
    expect(directError).toBe(directReason);
    expect(directError).not.toBeInstanceOf(McpError);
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

  // Derive the complete order from the fixture. Every page must have exactly its share of all 4,094 IDs.
  const expectedAncestors = Array.from({ length: 11 }, (_, index) => {
    const generation = index + 1;
    const width = 2 ** generation;
    const base = (12 - generation) * 10_000;
    // The first quarter of each generation from the grandparents on also descends via the mother.
    const viaMother = new Set<number>();
    if (generation >= 2) {
      for (let i = 0; i < width / 4; i++) viaMother.add((3 * i) % width);
    }
    return Array.from({ length: width }, (_, i) => ({
      id: base + i,
      generations_from_a: generation + (viaMother.has(i) ? 0 : 1),
      generations_from_b: generation,
    })).sort((a, b) => a.generations_from_a - b.generations_from_a || a.id - b.id);
  }).flat();

  it.each([
    [0, 2000, 110000, 20977],
    [2000, 4000, 20978, 11953],
    [4000, undefined, 11954, 12047],
  ] as const)(
    'caps a page at 2,000 shared ancestors and continues across every page at offset %i',
    async (offset, next, first, last) => {
      const fetchMock = mockSharedPedigree(11);
      const result = comparison(
        await runToolContract(findCommonAncestorsTool, {
          a: 1,
          b: 2,
          generations: 12,
          limit: 3000,
          ...(offset && { offset }),
        }),
      );
      expect(result).toMatchObject({
        limit: 2000,
        offset,
        common_total: 4094,
        has_more: next !== undefined,
        notices: ['The requested page size was capped at 2,000 shared ancestors.'],
        nearest: [
          { id: 110000, generations_from_a: 2, generations_from_b: 1 },
          { id: 110001, generations_from_a: 2, generations_from_b: 1 },
        ],
      });
      if (next === undefined) expect(result).not.toHaveProperty('next_offset');
      else expect(result.next_offset).toBe(next);
      expect(result.common?.[0]?.id).toBe(first);
      expect(result.common?.at(-1)?.id).toBe(last);
      expect(
        result.common?.map(({ id, generations_from_a, generations_from_b }) => ({
          id,
          generations_from_a,
          generations_from_b,
        })),
      ).toEqual(expectedAncestors.slice(offset, next));
      // Five upstream pages for each of the two walks.
      expect(fetchMock).toHaveBeenCalledTimes(10);
    },
  );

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

  it('traverses through deceased privacy 35 and 40 profiles in find_common_ancestors while withholding privacy 30 and living 35/40 (#52)', async () => {
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      if (key === '1') {
        return Promise.resolve(
          Response.json(
            peoplePage({ 1: { Id: 1 } }, [
              person(1, { Privacy: 60, Father: 10, Mother: 20 }),
              ancestor(10, 1, { Privacy: 35, IsLiving: 0, Father: 100 }),
              ancestor(20, 1, { Privacy: 30, IsLiving: 0, Father: 200 }),
              ancestor(100, 2, { Privacy: 40, IsLiving: 0 }),
              ancestor(200, 2, { Privacy: 60, IsLiving: 0 }),
            ]),
          ),
        );
      }
      return Promise.resolve(
        Response.json(
          peoplePage({ 2: { Id: 2 } }, [
            person(2, { Privacy: 60, Father: 11, Mother: 21 }),
            ancestor(11, 1, { Privacy: 40, IsLiving: 0, Father: 100 }),
            ancestor(21, 1, { Privacy: 40, IsLiving: 1, Father: 200 }),
            ancestor(100, 2, { Privacy: 40, IsLiving: 0 }),
            ancestor(200, 2, { Privacy: 60, IsLiving: 0 }),
          ]),
        ),
      );
    });
    const page = comparison(
      await runToolContract(findCommonAncestorsTool, { a: 1, b: 2, generations: 3 }),
    );
    expect(page.common).toMatchObject([
      { id: 100, privacy_limited: true, generations_from_a: 2, generations_from_b: 2 },
    ]);
    expect(ids(page.common)).toEqual([100]);
  });
});

describe('genealogy_find_common_ancestors relationships and pedigree collapse (#79)', () => {
  // Fresh module graph gives this block its own WikiTree pacer window (180 req/min).
  let isolatedFindCommonAncestorsTool: typeof findCommonAncestorsTool;
  beforeAll(async () => {
    vi.resetModules();
    ({ findCommonAncestorsTool: isolatedFindCommonAncestorsTool } = await import(
      '../../src/mcp-server/tools/definitions/find-common-ancestors.tool.js'
    ));
  });

  it('derives full, half, and undetermined sibling relationships and omits relationships/pedigree_collapse when empty, same_profile, or not found (#79)', async () => {
    // 1. Van_Gogh-33 vs Van_Gogh-79: full siblings sharing both parents with confident statuses.
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      const parents = [
        ancestor(25793725, 1, { Name: 'Van_Gogh-77' }),
        ancestor(3432, 1, { Name: 'Carbentus-1' }),
      ];
      if (key === 'Van_Gogh-33') {
        return Promise.resolve(
          Response.json(
            peoplePage({ 'Van_Gogh-33': { Id: 10130140 } }, [
              person(10130140, {
                Name: 'Van_Gogh-33',
                Father: 25793725,
                Mother: 3432,
                DataStatus: { Father: '20', Mother: '20' },
              }),
              ...parents,
            ]),
          ),
        );
      }
      return Promise.resolve(
        Response.json(
          peoplePage({ 'Van_Gogh-79': { Id: 25793858 } }, [
            person(25793858, { Name: 'Van_Gogh-79', Father: 25793725, Mother: 3432 }),
            ...parents,
          ]),
        ),
      );
    });
    const vanGogh = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, {
        a: 'Van_Gogh-33',
        b: 'Van_Gogh-79',
        generations: 3,
      }),
    );
    expect(vanGogh).toMatchObject({
      relationships: [
        {
          label: 'full siblings',
          kind: 'sibling',
          generations_from_a: 1,
          generations_from_b: 1,
          ancestor_ids: [3432, 25793725],
          sharing: 'full',
        },
      ],
    });
    expect(vanGogh).not.toHaveProperty('pedigree_collapse');
    expect(vanGogh.relationships).toHaveLength(1);
    expect(vanGogh.relationships?.[0]).not.toHaveProperty('direction');
    expect(vanGogh.relationships?.[0]).not.toHaveProperty('link_qualifications');

    // 2. Half siblings (both other parents known and distinct) vs undetermined (one other parent is living/open end).
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      if (key === '1') {
        return Promise.resolve(
          Response.json(
            peoplePage({ 1: { Id: 1 } }, [
              person(1, { Father: 100, Mother: 201 }),
              ancestor(100, 1),
              ancestor(201, 1),
            ]),
          ),
        );
      }
      if (key === '2') {
        return Promise.resolve(
          Response.json(
            peoplePage({ 2: { Id: 2 } }, [
              person(2, { Father: 100, Mother: 202 }),
              ancestor(100, 1),
              ancestor(202, 1),
            ]),
          ),
        );
      }
      return Promise.resolve(
        Response.json(
          peoplePage({ 3: { Id: 3 } }, [
            person(3, { Father: 100, Mother: 203 }),
            ancestor(100, 1),
            ancestor(203, 1, { IsLiving: 1 }),
          ]),
        ),
      );
    });
    const halfSibs = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 2, generations: 2 }),
    );
    expect(halfSibs).toMatchObject({
      relationships: [
        {
          label: 'half siblings',
          kind: 'sibling',
          generations_from_a: 1,
          generations_from_b: 1,
          ancestor_ids: [100],
          sharing: 'half',
        },
      ],
    });
    const undetSibs = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 3, generations: 2 }),
    );
    expect(undetSibs).toMatchObject({
      relationships: [
        {
          label: 'siblings',
          kind: 'sibling',
          generations_from_a: 1,
          generations_from_b: 1,
          ancestor_ids: [100],
          sharing: 'undetermined',
        },
      ],
    });

    // 3. Omission on found: false, same_profile: true, and common_total: 0.
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = Number(url.searchParams.get('keys'));
      if (key === 999)
        return Promise.resolve(
          Response.json(peoplePage({ 999: { status: 'Profile not found' } }, [])),
        );
      return Promise.resolve(Response.json(peoplePage({ [key]: { Id: key } }, [person(key)])));
    });
    const notFound = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 999, b: 1 }),
    );
    const same = comparison(await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 1 }));
    const empty = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 2 }),
    );
    for (const output of [notFound, same, empty]) {
      expect(output).not.toHaveProperty('relationships');
      expect(output).not.toHaveProperty('pedigree_collapse');
    }
  });

  it('formats direct_ancestor labels with ordinal great- prefixes through generation 25 and direction (#79)', async () => {
    const buildChain = (length: number) => {
      const rows = [person(1, { Father: 2 })];
      for (let step = 1; step <= length; step++) {
        rows.push(ancestor(step + 1, step, step < length ? { Father: step + 2 } : {}));
      }
      return rows;
    };
    const cases: [number, string][] = [
      [1, 'parent'],
      [2, 'grandparent'],
      [3, 'great-grandparent'],
      [4, '2nd great-grandparent'],
      [5, '3rd great-grandparent'],
      [13, '11th great-grandparent'],
      [14, '12th great-grandparent'],
      [15, '13th great-grandparent'],
      [23, '21st great-grandparent'],
      [24, '22nd great-grandparent'],
      [25, '23rd great-grandparent'],
    ];
    for (const [depth, expectedLabel] of cases) {
      const targetId = depth + 1;
      vi.stubGlobal('fetch', (input: URL) => {
        const url = new URL(input.toString());
        if (url.origin !== 'https://api.wikitree.com')
          return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
        const key = Number(url.searchParams.get('keys'));
        return Promise.resolve(
          Response.json(
            key === 1
              ? peoplePage({ 1: { Id: 1 } }, buildChain(depth))
              : peoplePage({ [targetId]: { Id: targetId } }, [person(targetId)]),
          ),
        );
      });
      const bIsAncestor = comparison(
        await runToolContract(isolatedFindCommonAncestorsTool, {
          a: 1,
          b: targetId,
          generations: 25,
        }),
      );
      expect(bIsAncestor).toMatchObject({
        relationships: [
          {
            label: expectedLabel,
            kind: 'direct_ancestor',
            generations_from_a: depth,
            generations_from_b: 0,
            direction: 'b_to_a',
            ancestor_ids: [targetId],
          },
        ],
      });
      expect(bIsAncestor.relationships?.[0]).not.toHaveProperty('sharing');

      if (depth === 1 || depth === 25) {
        const aIsAncestor = comparison(
          await runToolContract(isolatedFindCommonAncestorsTool, {
            a: targetId,
            b: 1,
            generations: 25,
          }),
        );
        expect(aIsAncestor).toMatchObject({
          relationships: [
            {
              label: expectedLabel,
              kind: 'direct_ancestor',
              generations_from_a: 0,
              generations_from_b: depth,
              direction: 'a_to_b',
              ancestor_ids: [targetId],
            },
          ],
        });
      }
    }
  });

  it('derives avuncular, cousin, double-cousin, asymmetric tie, split-parent collapse, high-degree cousins, and link_qualifications relationships (#79)', async () => {
    // 1. Double first cousins (4 nearest ancestors across 2 child pairs -> 2 full first-cousin entries).
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      const gparents = [ancestor(101, 2), ancestor(102, 2), ancestor(201, 2), ancestor(202, 2)];
      if (key === '1') {
        return Promise.resolve(
          Response.json(
            peoplePage({ 1: { Id: 1 } }, [
              person(1, { Father: 11, Mother: 12 }),
              ancestor(11, 1, { Father: 101, Mother: 102 }),
              ancestor(12, 1, { Father: 201, Mother: 202 }),
              ...gparents,
            ]),
          ),
        );
      }
      return Promise.resolve(
        Response.json(
          peoplePage({ 2: { Id: 2 } }, [
            person(2, { Father: 21, Mother: 22 }),
            ancestor(21, 1, { Father: 101, Mother: 102 }),
            ancestor(22, 1, { Father: 201, Mother: 202 }),
            ...gparents,
          ]),
        ),
      );
    });
    const doubleCousins = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 2, generations: 3 }),
    );
    expect(doubleCousins).toMatchObject({
      relationships: [
        {
          label: 'first cousins',
          kind: 'cousin',
          generations_from_a: 2,
          generations_from_b: 2,
          degree: 1,
          removed: 0,
          sharing: 'full',
          ancestor_ids: [101, 102],
        },
        {
          label: 'first cousins',
          kind: 'cousin',
          generations_from_a: 2,
          generations_from_b: 2,
          degree: 1,
          removed: 0,
          sharing: 'full',
          ancestor_ids: [201, 202],
        },
      ],
    });
    expect(doubleCousins).not.toHaveProperty('pedigree_collapse');

    // 2. Half second cousins once removed with non_biological + uncertain qualifications (and confident/DNA ignored).
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      if (key === '1') {
        return Promise.resolve(
          Response.json(
            peoplePage({ 1: { Id: 1 } }, [
              person(1, { Father: 11, DataStatus: { Father: 30 } }),
              ancestor(11, 1, { Father: 12, DataStatus: { Father: 10 } }),
              ancestor(12, 2, { Father: 500, Mother: 501, DataStatus: { Father: 20 } }),
              ancestor(500, 3),
              ancestor(501, 3),
            ]),
          ),
        );
      }
      return Promise.resolve(
        Response.json(
          peoplePage({ 2: { Id: 2 } }, [
            person(2, { Father: 21 }),
            ancestor(21, 1, { Father: 22 }),
            ancestor(22, 2, { Father: 23, DataStatus: { Father: 5 } }),
            ancestor(23, 3, { Father: 500, Mother: 502 }),
            ancestor(500, 4),
            ancestor(502, 4),
          ]),
        ),
      );
    });
    const halfSecondOnce = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 2, generations: 5 }),
    );
    expect(halfSecondOnce).toMatchObject({
      relationships: [
        {
          label: 'half second cousins once removed',
          kind: 'cousin',
          generations_from_a: 3,
          generations_from_b: 4,
          direction: 'a_to_b',
          degree: 2,
          removed: 1,
          sharing: 'half',
          ancestor_ids: [500],
          link_qualifications: ['non_biological', 'uncertain'],
        },
      ],
    });

    // 3. Asymmetric opposing avuncular ties (1, 2) + (2, 1).
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      if (key === '51') {
        return Promise.resolve(
          Response.json(
            peoplePage({ 51: { Id: 51 } }, [
              person(51, { Father: 61, Mother: 63 }),
              ancestor(61, 1, { Father: 62 }),
              ancestor(63, 1),
              ancestor(62, 2),
            ]),
          ),
        );
      }
      return Promise.resolve(
        Response.json(
          peoplePage({ 52: { Id: 52 } }, [
            person(52, { Father: 62, Mother: 66 }),
            ancestor(62, 1),
            ancestor(66, 1, { Father: 61, Mother: 67 }),
            ancestor(61, 2),
            ancestor(67, 2),
          ]),
        ),
      );
    });
    const asymmetric = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 51, b: 52, generations: 4 }),
    );
    expect(asymmetric).toMatchObject({
      relationships: [
        {
          label: 'half aunt or uncle',
          kind: 'avuncular',
          generations_from_a: 1,
          generations_from_b: 2,
          direction: 'a_to_b',
          sharing: 'half',
          ancestor_ids: [61],
        },
        {
          label: 'aunt or uncle',
          kind: 'avuncular',
          generations_from_a: 2,
          generations_from_b: 1,
          direction: 'b_to_a',
          sharing: 'undetermined',
          ancestor_ids: [62],
        },
      ],
    });

    // 4. Split-parent collapse: father c1 has (F=100, X=102) and mother c2 has (F=100, M=101);
    // b's parent c3 has (F=100, M=101). Must preserve full couple [100, 101] AND half [100].
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      if (key === '1') {
        return Promise.resolve(
          Response.json(
            peoplePage({ 1: { Id: 1 } }, [
              person(1, { Father: 11, Mother: 12 }),
              ancestor(11, 1, { Father: 100, Mother: 102 }),
              ancestor(12, 1, { Father: 100, Mother: 101 }),
              ancestor(100, 2),
              ancestor(101, 2),
              ancestor(102, 2),
            ]),
          ),
        );
      }
      return Promise.resolve(
        Response.json(
          peoplePage({ 2: { Id: 2 } }, [
            person(2, { Father: 21 }),
            ancestor(21, 1, { Father: 100, Mother: 101 }),
            ancestor(100, 2),
            ancestor(101, 2),
          ]),
        ),
      );
    });
    const splitCollapse = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 2, generations: 3 }),
    );
    expect(splitCollapse).toMatchObject({
      pedigree_collapse: true,
      relationships: [
        {
          label: 'half first cousins',
          kind: 'cousin',
          generations_from_a: 2,
          generations_from_b: 2,
          degree: 1,
          removed: 0,
          sharing: 'half',
          ancestor_ids: [100],
        },
        {
          label: 'first cousins',
          kind: 'cousin',
          generations_from_a: 2,
          generations_from_b: 2,
          degree: 1,
          removed: 0,
          sharing: 'full',
          ancestor_ids: [100, 101],
        },
      ],
    });

    // 5. High-degree cousins & multi-removed wording: 11th cousins 3 times removed (12 vs 15).
    const chainA = [person(1, { Father: 101 })];
    for (let i = 1; i <= 11; i++)
      chainA.push(ancestor(100 + i, i, { Father: i === 11 ? 999 : 100 + i + 1 }));
    chainA.push(ancestor(999, 12));
    const chainB = [person(2, { Father: 201 })];
    for (let i = 1; i <= 14; i++)
      chainB.push(ancestor(200 + i, i, { Father: i === 14 ? 999 : 200 + i + 1 }));
    chainB.push(ancestor(999, 15));
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      return Promise.resolve(
        Response.json(
          key === '1' ? peoplePage({ 1: { Id: 1 } }, chainA) : peoplePage({ 2: { Id: 2 } }, chainB),
        ),
      );
    });
    const distantCousins = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 2, generations: 15 }),
    );
    expect(distantCousins).toMatchObject({
      relationships: [
        {
          label: '11th cousins 3 times removed',
          kind: 'cousin',
          generations_from_a: 12,
          generations_from_b: 15,
          direction: 'a_to_b',
          degree: 11,
          removed: 3,
          sharing: 'undetermined',
          ancestor_ids: [999],
        },
      ],
    });
  });

  it('flags pedigree collapse across unequal-generation diamonds, both sides, every page, 25-gen DAGs, duplicate slots, and corrupted cycles (#79)', async () => {
    // 1. Unequal-generation collapse in mockSharedPedigree(4): 30000 has lines_from_a = 2,
    // and top-level pedigree_collapse: true appears even on page 1 (limit: 2, showing only non-collapsed nearest)
    // and on an offset past the end.
    mockSharedPedigree(4);
    const page1 = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, {
        a: 1,
        b: 2,
        generations: 5,
        limit: 2,
      }),
    );
    expect(page1).toMatchObject({
      pedigree_collapse: true,
      relationships: [
        {
          label: 'aunt or uncle',
          kind: 'avuncular',
          generations_from_a: 2,
          generations_from_b: 1,
          direction: 'b_to_a',
          sharing: 'full',
          ancestor_ids: [40000, 40001],
        },
      ],
    });
    expect(page1.common?.[0]).not.toHaveProperty('lines_from_a');
    const page2 = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, {
        a: 1,
        b: 2,
        generations: 5,
        offset: 2,
        limit: 2,
      }),
    );
    expect(page2).toMatchObject({
      pedigree_collapse: true,
      common: [
        { id: 30000, generations_from_a: 2, generations_from_b: 2, lines_from_a: 2 },
        { id: 30001, generations_from_a: 3, generations_from_b: 2 },
      ],
    });
    expect(page2.common?.[0]).not.toHaveProperty('lines_from_b');
    expect(page2.common?.[1]).not.toHaveProperty('lines_from_a');
    const pastEnd = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, {
        a: 1,
        b: 2,
        generations: 5,
        offset: 30,
      }),
    );
    expect(pastEnd).toMatchObject({ pedigree_collapse: true, common: [] });

    // 2. Both sides collapse simultaneously + maternal-side uncertain qualification symmetry.
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      if (key === '1') {
        return Promise.resolve(
          Response.json(
            peoplePage({ 1: { Id: 1 } }, [
              person(1, { Father: 11, Mother: 12 }),
              ancestor(11, 1, { Father: 500, DataStatus: { Father: 20 } }),
              ancestor(12, 1, { Father: 500, DataStatus: { Father: 10 } }),
              ancestor(500, 2),
            ]),
          ),
        );
      }
      return Promise.resolve(
        Response.json(
          peoplePage({ 2: { Id: 2 } }, [
            person(2, { Father: 21, Mother: 22 }),
            ancestor(21, 1, { Father: 500 }),
            ancestor(22, 1, { Father: 500 }),
            ancestor(500, 2),
          ]),
        ),
      );
    });
    const bothCollapse = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 2, generations: 3 }),
    );
    expect(bothCollapse).toMatchObject({
      pedigree_collapse: true,
      common: [{ id: 500, lines_from_a: 2, lines_from_b: 2 }],
      nearest: [{ id: 500, lines_from_a: 2, lines_from_b: 2 }],
      relationships: [
        {
          label: 'first cousins',
          kind: 'cousin',
          sharing: 'undetermined',
          ancestor_ids: [500],
          link_qualifications: ['uncertain'],
        },
      ],
    });

    // 3. Deduplicated father_id === mother_id must NOT trigger false pedigree_collapse.
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      return Promise.resolve(
        Response.json(
          peoplePage({ [key ?? '']: { Id: Number(key) } }, [
            person(Number(key), { Father: 100, Mother: 100 }),
            ancestor(100, 1),
          ]),
        ),
      );
    });
    const dupSlot = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 2, generations: 2 }),
    );
    expect(dupSlot).not.toHaveProperty('pedigree_collapse');
    expect(dupSlot.common?.[0]).not.toHaveProperty('lines_from_a');
    expect(dupSlot.common?.[0]).not.toHaveProperty('lines_from_b');
    expect(dupSlot).toMatchObject({
      relationships: [{ kind: 'sibling', sharing: 'undetermined', ancestor_ids: [100] }],
    });

    // 4. Corrupted cycle above a real diamond (1 -> {2,3} -> 4 -> 5, 5 <-> 6) preserves real collapse on 4 & 5
    // without looping or inflating counts via the 5 <-> 6 cycle; root cycle (1 -> 2 -> 3 -> 1) never hangs or false-flags.
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      if (key === '1') {
        return Promise.resolve(
          Response.json(
            peoplePage({ 1: { Id: 1 } }, [
              person(1, { Father: 2, Mother: 3 }),
              ancestor(2, 1, { Father: 4 }),
              ancestor(3, 1, { Father: 4 }),
              ancestor(4, 2, { Father: 5 }),
              ancestor(5, 3, { Father: 6 }),
              ancestor(6, 4, { Father: 5 }),
            ]),
          ),
        );
      }
      return Promise.resolve(
        Response.json(
          peoplePage({ 9: { Id: 9 } }, [
            person(9, { Father: 4 }),
            ancestor(4, 1, { Father: 5 }),
            ancestor(5, 2, { Father: 6 }),
            ancestor(6, 3, { Father: 5 }),
          ]),
        ),
      );
    });
    const cyclic = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 9, generations: 10 }),
    );
    expect(cyclic).toMatchObject({
      pedigree_collapse: true,
      nearest: [{ id: 4, lines_from_a: 2 }],
      common: [{ id: 4, lines_from_a: 2 }, { id: 5, lines_from_a: 2 }, { id: 6 }],
    });
    expect(cyclic.common?.[2]).not.toHaveProperty('lines_from_a');

    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      if (key === '1') {
        return Promise.resolve(
          Response.json(
            peoplePage({ 1: { Id: 1 } }, [
              person(1, { Father: 2 }),
              ancestor(2, 1, { Father: 3 }),
              ancestor(3, 2, { Father: 1 }),
            ]),
          ),
        );
      }
      return Promise.resolve(
        Response.json(peoplePage({ 9: { Id: 9 } }, [person(9, { Father: 2 }), ancestor(2, 1)])),
      );
    });
    const rootCycle = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 9, generations: 10 }),
    );
    expect(rootCycle).not.toHaveProperty('pedigree_collapse');
    expect(rootCycle).toMatchObject({
      relationships: [{ kind: 'sibling', sharing: 'undetermined', ancestor_ids: [2] }],
    });

    // 5. 25-generation diamond DAG (2^24 = 16,777,216 distinct lines on side a) scales linearly without blowup.
    const dagRowsA = [person(1, { Father: 102, Mother: 103 })];
    for (let gen = 1; gen <= 25; gen++) {
      const left = gen * 100 + 2;
      const right = gen * 100 + 3;
      const parents = gen < 25 ? { Father: (gen + 1) * 100 + 2, Mother: (gen + 1) * 100 + 3 } : {};
      dagRowsA.push(ancestor(left, gen, parents), ancestor(right, gen, parents));
    }
    const topAncestor = 25 * 100 + 2;
    vi.stubGlobal('fetch', (input: URL) => {
      const url = new URL(input.toString());
      if (url.origin !== 'https://api.wikitree.com')
        return Promise.reject(new Error(`Unexpected origin: ${url.origin}`));
      const key = url.searchParams.get('keys');
      return Promise.resolve(
        Response.json(
          key === '1'
            ? peoplePage({ 1: { Id: 1 } }, dagRowsA)
            : peoplePage({ 2: { Id: 2 } }, [
                person(2, { Father: topAncestor }),
                ancestor(topAncestor, 1),
              ]),
        ),
      );
    });
    const deepDag = comparison(
      await runToolContract(isolatedFindCommonAncestorsTool, { a: 1, b: 2, generations: 25 }),
    );
    expect(deepDag).toMatchObject({
      pedigree_collapse: true,
      nearest: [
        {
          id: topAncestor,
          generations_from_a: 25,
          generations_from_b: 1,
          lines_from_a: 2 ** 24,
        },
      ],
      relationships: [
        {
          label: '23rd great-aunt or great-uncle',
          kind: 'avuncular',
          generations_from_a: 25,
          generations_from_b: 1,
          direction: 'b_to_a',
          sharing: 'undetermined',
          ancestor_ids: [topAncestor],
        },
      ],
    });
  });
});
