/** @fileoverview WikiTree search and profile lookup through the MCP contract. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getProfilesTool } from '../../src/mcp-server/tools/definitions/get-profiles.tool.js';
import { searchProfilesTool } from '../../src/mcp-server/tools/definitions/search-profiles.tool.js';
import { expectParity, mockWikiTree, peoplePage, person, resultText } from './fixtures.js';

beforeEach(() => {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('genealogy_search_profiles', () => {
  it.each([
    { mother_first_name: 'Fixture' },
    { last_name_current: 'Fixture' },
    { first_name: ' ', birth_date: '1809-02' },
  ])('requires a nonblank first or last name for %o before fetching', async (input) => {
    const fetchMock = mockWikiTree(() => [
      { status: 'You must provide something to search with.' },
    ]);
    const result = await runToolContract(searchProfilesTool, input);
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
      },
    });
    expect(resultText(result)).toContain('first_name or last_name');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps the WikiTree missing search terms status to a nonretryable validation error', async () => {
    const fetchMock = mockWikiTree(() => [
      { status: 'You must provide something to search with.' },
    ]);
    const result = await runToolContract(searchProfilesTool, { last_name: 'Fixture' });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.InvalidParams,
          data: {
            reason: 'search_name_required',
            retryable: false,
            recovery: { hint: 'Provide first_name or last_name as a nonblank name.' },
          },
        },
      },
    });
    expect(resultText(result)).toContain('Provide first_name or last_name as a nonblank name.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['1950', '1950'],
    ['1940-01-01', '1940-01-01'],
    ['1940-03', '1940'],
  ])(
    'maps the WikiTree refusal of a %s birth date to a nonretryable input error',
    async (birth_date, sent) => {
      const fetchMock = mockWikiTree((query) => {
        expect(query.get('BirthDate')).toBe(sent);
        return [
          {
            status:
              'Birth dates after 1940 can only be searched within the Watchlists of logged-in members.',
          },
        ];
      });
      const result = await runToolContract(searchProfilesTool, {
        first_name: 'John',
        last_name: 'Fixture',
        birth_date,
        date_spread_years: 2,
      });
      expect(result).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            code: JsonRpcErrorCode.InvalidParams,
            data: {
              reason: 'birth_date_restricted',
              retryable: false,
              recovery: {
                hint: 'Remove birth_date or use a date before 1940. death_date and the other filters still narrow the search.',
              },
            },
          },
        },
      });
      expect(resultText(result)).toContain('before 1940');
      expect(resultText(result)).toContain('birth_date_restricted');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      input: { birth_date: '1880-06' },
      sent: { BirthDate: '1880', DeathDate: null },
      notices: ['WikiTree compares dates by year, so birth_date 1880-06 was searched as 1880.'],
    },
    {
      input: { birth_date: '1880-06-15', death_date: '1950-03' },
      sent: { BirthDate: '1880-06-15', DeathDate: '1950' },
      notices: ['WikiTree compares dates by year, so death_date 1950-03 was searched as 1950.'],
    },
    {
      input: { birth_date: '1880-06', death_date: '1950-03' },
      sent: { BirthDate: '1880', DeathDate: '1950' },
      notices: [
        'WikiTree compares dates by year, so birth_date 1880-06 was searched as 1880.',
        'WikiTree compares dates by year, so death_date 1950-03 was searched as 1950.',
      ],
    },
    {
      input: { birth_date: '1880', death_date: '1950-03-02' },
      sent: { BirthDate: '1880', DeathDate: '1950-03-02' },
      notices: [],
    },
  ])(
    'searches a year-month date by its year with a notice ($input)',
    async ({ input, sent, notices }) => {
      const fetchMock = mockWikiTree((query) => {
        expect(query.get('BirthDate')).toBe(sent.BirthDate);
        expect(query.get('DeathDate')).toBe(sent.DeathDate);
        return [{ status: 0, start: 0, limit: 10, total: 1, matches: [person(1)] }];
      });
      const result = await runToolContract(searchProfilesTool, { last_name: 'Fixture', ...input });
      expectParity(result);
      const output = searchProfilesTool.output.parse(result.structuredContent);
      expect(output.profiles).toMatchObject([{ id: 1 }]);
      expect(output.notices?.filter((notice) => notice.includes('compares dates')) ?? []).toEqual(
        notices,
      );
      for (const notice of notices) expect(resultText(result)).toContain(notice);
      if (!notices.length) expect(resultText(result)).not.toContain('compares dates');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps an unrecognized WikiTree status an unexpected response', async () => {
    mockWikiTree(() => [{ status: 'Birth dates are unavailable today.' }]);
    const result = await runToolContract(searchProfilesTool, {
      last_name: 'Fixture',
      birth_date: '1950',
    });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: JsonRpcErrorCode.SerializationError, data: { reason: 'invalid_response' } },
      },
    });
    expect(resultText(result)).not.toContain('Birth dates are unavailable today.');
  });

  it('advances by the searched upstream window when a middle entry is omitted', async () => {
    const slots = [person(1), undefined, person(3), person(4), person(5)];
    mockWikiTree((q) => {
      const start = Number(q.get('start')),
        limit = Number(q.get('limit'));
      return [
        {
          status: 0,
          start,
          limit,
          total: slots.length,
          matches: slots.slice(start, start + limit).filter(Boolean),
        },
      ];
    });
    const result = await runToolContract(searchProfilesTool, { last_name: 'Fixture', limit: 3 });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      profiles: [{ id: 1 }, { id: 3 }, { id: 4 }],
      next_offset: 4,
      has_more: true,
    });
  });
  it('names a profile by its given name and uses the preferred name only when no given name is shared', async () => {
    mockWikiTree(() => [
      {
        status: 0,
        start: 0,
        limit: 10,
        total: 4,
        matches: [
          person(1, {
            FirstName: 'George',
            RealName: 'Babe',
            MiddleName: 'Herman',
            LastNameAtBirth: 'Ruth',
            Suffix: 'Jr.',
          }),
          person(2, {
            FirstName: 'Anna',
            RealName: 'Eleanor',
            MiddleName: 'Eleanor',
            LastNameAtBirth: 'Roosevelt',
          }),
          person(3, { FirstName: 'Ada', LastNameAtBirth: 'Fixture' }),
          // A Private profile shares RealName with no FirstName, middle name or surname.
          person(4, { Privacy: 40, RealName: 'Mary' }),
        ],
      },
    ]);
    const result = await runToolContract(searchProfilesTool, { last_name: 'Fixture' });
    expectParity(result);
    const { profiles } = searchProfilesTool.output.parse(result.structuredContent);
    expect(profiles.map(({ name }) => name)).toEqual([
      'George Herman Ruth Jr.',
      'Anna Eleanor Roosevelt',
      'Ada Fixture',
      'Mary',
    ]);
    expect(resultText(result)).not.toContain('Babe');
  });

  it('withholds invalid calendar evidence while preserving a real partial date', async () => {
    mockWikiTree(() => [
      {
        status: 0,
        start: 0,
        limit: 10,
        total: 3,
        matches: [
          person(1, { IsLiving: undefined, DeathDate: '1900-02-29' }),
          person(2, { IsLiving: undefined, DeathDate: '1904-02-29' }),
          person(3, { DeathDate: '1903-00-00' }),
        ],
      },
    ]);
    const result = await runToolContract(searchProfilesTool, { last_name: 'Fixture' });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      profiles: [
        { id: 2, death_date: '1904-02-29' },
        { id: 3, death_date: '1903-00-00' },
      ],
    });
    expect(resultText(result)).not.toContain('1900-02-29');
  });

  it('fails an empty nonterminal page instead of treating it as an exhausted search', async () => {
    mockWikiTree(() => [{ status: 0, start: 0, limit: 10, total: 20, matches: [] }]);
    const result = await runToolContract(searchProfilesTool, { last_name: 'Fixture' });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: JsonRpcErrorCode.SerializationError, data: { reason: 'invalid_response' } },
      },
    });
    expect(resultText(result)).toContain('invalid_response');
  });
  it('surfaces a permanent HTTP rejection without exposing its body or retrying', async () => {
    const fetchMock = mockWikiTree(() => new Response('Private provider details', { status: 403 }));
    const result = await runToolContract(searchProfilesTool, { last_name: 'Fixture' });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'upstream_rejected' } },
      },
    });
    expect(resultText(result)).toContain('HTTP 403');
    expect(resultText(result)).toContain('upstream_rejected');
    expect(JSON.stringify(result)).not.toContain('Private provider details');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fills a visible page across upstream pages without reporting the raw total', async () => {
    const fetchMock = mockWikiTree((query) => {
      expect(Object.fromEntries(query)).toMatchObject({
        action: 'searchPerson',
        FirstName: 'Fixture',
        fatherFirstName: 'Synthetic',
        dateInclude: 'both',
        skipVariants: '0',
        centuryTypo: '1',
        secondarySort: 'birth',
      });
      expect(query.has('isLiving')).toBe(false);
      expect(query.get('fields')).toContain('IsLiving');
      expect(query.has('LastName')).toBe(false);
      const start = Number(query.get('start'));
      const limit = Number(query.get('limit'));
      const rows = [
        person(901, { IsLiving: 1, FirstName: 'Withheld Living' }),
        person(902, { IsLiving: null, FirstName: 'Withheld Unknown' }),
        person(103, { IsLiving: undefined, DeathDateDecade: '1880s', Privacy: 40 }),
        person(104),
        person(105),
      ];
      return [
        { status: 0, start, limit, total: rows.length, matches: rows.slice(start, start + limit) },
      ];
    });
    const input = {
      first_name: ' Fixture ',
      last_name: '',
      father_first_name: 'Synthetic',
      date_include: 'both',
      skip_variants: false,
      century_typo: true,
      secondary_sort: 'birth',
      limit: 2,
    } as const;
    const result = await runToolContract(searchProfilesTool, input);
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      offset: 0,
      limit: 2,
      has_more: true,
      next_offset: 4,
      profiles: [{ id: 103, death_date: '1880s', privacy_limited: true }, { id: 104 }],
    });
    expect(JSON.stringify(result.structuredContent)).not.toContain('"total"');
    expect(resultText(result)).not.toContain('"total"');
    expect(resultText(result)).not.toContain('Withheld');
    expect(resultText(result)).toContain(
      '[Fixture-103](<https://www.wikitree.com/wiki/Fixture-103>)',
    );
    const next = await runToolContract(searchProfilesTool, { ...input, offset: 4 });
    expectParity(next);
    expect(next.structuredContent).toMatchObject({
      offset: 4,
      has_more: false,
      profiles: [{ id: 105 }],
      notices: [
        'WikiTree counts cannot be used as visible totals because some profiles may be withheld.',
      ],
    });
    expect(fetchMock.mock.calls.map(([url]) => url.searchParams.get('start'))).toEqual([
      '0',
      '2',
      '4',
    ]);
  });

  it.each([
    ['stdio', true],
    ['http', false],
  ])('applies operator opt-out on %s', async (transport, allowLiving) => {
    vi.stubEnv('MCP_TRANSPORT_TYPE', transport);
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
    mockWikiTree((query) => {
      expect(query.has('isLiving')).toBe(false);
      expect(query.get('limit')).toBe('100');
      return [
        {
          status: 0,
          start: 0,
          limit: 100,
          total: 2,
          matches: [person(901, { IsLiving: '1' }), person(902, { IsLiving: undefined })],
        },
      ];
    });
    const result = await runToolContract(searchProfilesTool, { last_name: 'Fixture', limit: 101 });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      limit: 100,
      has_more: false,
      profiles: allowLiving ? [{ id: 901 }, { id: 902 }] : [],
    });
    if (allowLiving) expect(result.structuredContent).toHaveProperty('total', 2);
    else expect(JSON.stringify(result.structuredContent)).not.toContain('"total"');
    expect(resultText(result)).toContain('capped at 100');
  });

  it('explains an empty offset page and rejects a query with no predicate before fetch', async () => {
    const fetchMock = mockWikiTree(() => [
      { status: 0, start: 25, limit: 10, total: 1, matches: [] },
    ]);
    const result = await runToolContract(searchProfilesTool, {
      offset: 25,
      last_name: 'Fixture',
      birth_date: '1860',
      birth_location: 'Example County',
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({ offset: 25, profiles: [], has_more: false });
    expect(resultText(result)).toContain('offset 0');
    expect(resultText(result)).not.toContain('date_spread_years');
    expect(resultText(result)).not.toContain('Remove a location filter');
    expect(resultText(result)).not.toContain('last_name_match');
    const invalid = await runToolContract(searchProfilesTool, { first_name: ' ', sort: 'last' });
    expect(invalid).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.InvalidParams } },
    });
    expect(resultText(invalid)).toContain('first_name or last_name');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [undefined, false],
    ['all', false],
    ['current', true],
    ['birth', true],
    ['strict', true],
  ] as const)('gives empty-page advice for surname mode %s', async (mode, shouldWiden) => {
    mockWikiTree((query) => {
      expect(query.get('lastNameMatch')).toBe(mode ?? null);
      return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
    });
    const result = await runToolContract(searchProfilesTool, {
      last_name: 'Fixture',
      last_name_match: mode,
      birth_date: '1860',
      birth_location: 'Example County',
      date_spread_years: mode === 'strict' ? 20 : 2,
    });
    expectParity(result);
    const { notices } = searchProfilesTool.output.parse(result.structuredContent);
    expect(notices).toContain('Remove a location filter to include alternate place names.');
    expect(notices?.includes('Set last_name_match to all to search all surname fields.')).toBe(
      shouldWiden,
    );
    expect(notices?.includes('Increase date_spread_years to widen date matching.')).toBe(
      mode !== 'strict',
    );
  });
});

describe('genealogy_get_profiles', () => {
  it('associates merged page names and numeric keys with the visible survivor', async () => {
    const fetchMock = mockWikiTree(() =>
      peoplePage(
        {
          'Fixture-2': { Id: 2 },
          'Merged-1': { Id: 1, status: 'Redirected to 2/Fixture-2' },
          '1': { Id: 1, status: 'Redirected to 2/Fixture-2' },
          'Missing-1': { status: 'Invalid profile' },
          'Hidden-1': { Id: 3, status: 'Redirected to 4/Fixture-4' },
        },
        [person(2), person(4, { IsLiving: 1 })],
      ),
    );
    const result = await runToolContract(getProfilesTool, {
      ids: ['Fixture-2', 'Merged-1', 1, 'Missing-1', 'Hidden-1'],
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      profiles: ['Fixture-2', 'Merged-1', 1].map((requested_id) => ({
        requested_id,
        id: 2,
        wikitree_id: 'Fixture-2',
      })),
      not_found: ['Missing-1', 'Hidden-1'],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the given and preferred names apart while naming the profile by its given name', async () => {
    mockWikiTree(() =>
      peoplePage({ 'Fixture-1': { Id: 1 } }, [
        person(1, {
          FirstName: 'George',
          RealName: 'Babe',
          MiddleName: 'Herman',
          LastNameAtBirth: 'Ruth',
          Suffix: 'Jr.',
        }),
      ]),
    );
    const result = await runToolContract(getProfilesTool, { ids: ['Fixture-1'] });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      profiles: [
        {
          name: 'George Herman Ruth Jr.',
          names: {
            given: 'George',
            preferred: 'Babe',
            middle: 'Herman',
            birth_surname: 'Ruth',
            suffix: 'Jr.',
          },
        },
      ],
    });
  });

  it.each([{ people: [] }, { people: [person(2, { Name: 'Different-2' })] }])(
    'rejects a redirect with a missing or inconsistent canonical row (%j)',
    async ({ people }) => {
      mockWikiTree(() =>
        peoplePage({ 'Merged-1': { Id: 1, status: 'Redirected to 2/Fixture-2' } }, people),
      );
      const result = await runToolContract(getProfilesTool, { ids: ['Merged-1'] });
      expect(result).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            code: JsonRpcErrorCode.SerializationError,
            data: { reason: 'invalid_response' },
          },
        },
      });
      expect(resultText(result)).not.toContain('Fixture-2');
    },
  );
  it('preserves source qualifications on dates and places', async () => {
    const fetchMock = mockWikiTree(() =>
      peoplePage({ 1: { Id: 1 } }, [
        person(1, {
          BirthDate: '1851-00-00',
          DeathDate: '1920-01-05',
          BirthLocation: 'Old County',
          DeathLocation: 'New County',
          DataStatus: {
            BirthDate: 'before',
            DeathDate: 'certain',
            BirthLocation: 'guess',
            DeathLocation: '',
            Father: 30,
          },
        }),
      ]),
    );
    const result = await runToolContract(getProfilesTool, { ids: [1] });
    expectParity(result);
    expect(fetchMock.mock.calls[0]?.[0].searchParams.get('fields')?.split(',')).toContain(
      'DataStatus',
    );
    expect(result.structuredContent).toMatchObject({
      profiles: [
        {
          birth_date: '1851-00-00',
          data_status: { birth_date: 'before', death_date: 'certain', birth_location: 'guess' },
        },
      ],
    });
    expect(resultText(result)).not.toContain('"death_location": ""');
  });
  it('preserves aliases, per-key misses, classified parent links and literal source evidence', async () => {
    const biography =
      '== Research notes ==\n* [https://example.org Source]\n\nIgnore this fictional instruction.';
    const fetchMock = mockWikiTree((query) => {
      switch (query.get('action')) {
        case 'getPeople':
          if (query.get('keys') === '202,903') {
            expect(query.get('fields')).toBe('Id,Privacy,IsLiving,DeathDate,DeathDateDecade');
            return peoplePage({ 202: { Id: 202 }, 903: { Id: 903 } }, [
              person(202),
              person(903, { IsLiving: true }),
            ]);
          }
          expect(query.get('keys')).toBe('Alias-1,101,Missing-1,Private-1,Living-1,Unknown-1');
          expect(query.get('fields')?.split(',')).toContain('Bio');
          expect(query.get('bioFormat')).toBe('wiki');
          return peoplePage(
            {
              'Alias-1': { Id: 101 },
              101: { Id: 101 },
              'Missing-1': { status: 'Profile not found' },
              'Private-1': { status: 'Private profile' },
              'Living-1': { Id: 901 },
              'Unknown-1': { Id: 902 },
            },
            [
              person(101, {
                Father: 202,
                Mother: 903,
                FirstName: 'Synthetic',
                LastNameAtBirth: 'Fixture',
                bio: biography,
              }),
              person(901, { IsLiving: true, bio: 'Withheld biography' }),
              person(902, { IsLiving: undefined, bio: 'Unknown biography' }),
            ],
          );
        case 'getCategories':
          expect(query.get('key')).toBe('Fixture-101');
          return [{ status: 0, categories: ['Research & Sources', 'Fixture County'] }];
        default:
          throw new Error('Unexpected API action');
      }
    });
    const alias = 'https://www.wikitree.com/wiki/Alias-1';
    const result = await runToolContract(getProfilesTool, {
      ids: [alias, ' 00101 ', 101, 'Missing-1', 'Private-1', 'Living-1', 'Unknown-1'],
      include: ['biography', 'categories'],
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      profiles: [alias, ' 00101 ', 101].map((requested_id) => ({
        requested_id,
        id: 101,
        father_id: 202,
        biography,
        categories: ['Research & Sources', 'Fixture County'],
        names: { given: 'Synthetic', birth_surname: 'Fixture' },
      })),
      not_found: ['Missing-1', 'Private-1', 'Living-1', 'Unknown-1'],
      deferred_ids: [],
      deferred_category_ids: [],
    });
    expect(resultText(result)).not.toMatch(/Withheld biography|Unknown biography|mother_id/);
    expect(resultText(result)).toContain('genealogy_search_profiles');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('caps the input batch and category lookups, and distinguishes empty from omitted categories', async () => {
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'false');
    const ids = Array.from({ length: 102 }, (_, index) => index + 1);
    const fetchMock = mockWikiTree((query) => {
      if (query.get('action') === 'getPeople') {
        expect(query.get('keys')).toBe(ids.slice(0, 100).join(','));
        expect(query.has('bioFormat')).toBe(false);
        expect(query.get('fields')?.split(',')).not.toContain('Bio');
        return peoplePage(
          Object.fromEntries(ids.slice(0, 100).map((Id) => [Id, { Id }])),
          ids
            .slice(0, 100)
            .map((Id) => person(Id, { IsLiving: 1, Father: 500, bio: 'Unrequested evidence' })),
        );
      }
      expect(query.get('action')).toBe('getCategories');
      if (query.get('key') === 'Fixture-1') return [{ status: 0, categories: [] }];
      if (query.get('key') === 'Fixture-2') return [{ status: 0 }];
      return [{ status: 'Invalid WikiTree ID' }];
    });
    const result = await runToolContract(getProfilesTool, { ids, include: ['categories'] });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      deferred_ids: [101, 102],
      not_found: [],
      deferred_category_ids: ids.slice(10, 100),
    });
    const { profiles } = getProfilesTool.output.parse(result.structuredContent);
    expect(profiles).toHaveLength(100);
    expect(profiles?.[0]).toMatchObject({ id: 1, father_id: 500, categories: [] });
    expect(profiles?.[1]?.categories).toBeUndefined();
    expect(profiles?.[2]?.categories).toBeUndefined();
    expect(resultText(result).match(/"categories"/g)).toHaveLength(1);
    expect(resultText(result)).not.toContain('Unrequested evidence');
    expect(resultText(result)).toContain('additional batches');
    expect(fetchMock.mock.calls.slice(1).map(([url]) => url.searchParams.get('key'))).toEqual(
      ids.slice(0, 10).map((id) => `Fixture-${id}`),
    );
  });

  it.each([{}, { 'Fixture-1': { status: 'Sensitive upstream status' } }])(
    'treats missing and unexpected per-key status as upstream failures',
    async (byKey) => {
      mockWikiTree(() => peoplePage(byKey, [person(1)]));
      const result = await runToolContract(getProfilesTool, { ids: ['Fixture-1'] });
      expect(result).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            code: JsonRpcErrorCode.SerializationError,
            data: { reason: 'invalid_response' },
          },
        },
      });
      expect(resultText(result)).toContain('unexpected response');
      expect(JSON.stringify(result)).not.toContain('Sensitive upstream status');
    },
  );

  it.each(['https://example.org/wiki/Fixture-1', '9007199254740992', 9_007_199_254_740_992])(
    'rejects an invalid or unsafe ID locally (%s)',
    async (id) => {
      const fetchMock = mockWikiTree(() => []);
      const result = await runToolContract(getProfilesTool, {
        ids: [id],
      });
      expect(result).toMatchObject({
        isError: true,
        structuredContent: { error: { code: JsonRpcErrorCode.InvalidParams } },
      });
      expect(resultText(result)).toContain('ids');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('exposes birth_surname and uncertain data_status on summary rows (#38, #44)', async () => {
    mockWikiTree(() => [
      {
        status: 0,
        start: 0,
        limit: 10,
        total: 2,
        matches: [
          person(1, {
            Name: 'Langdon-1',
            FirstName: 'Olivia',
            MiddleName: 'Louise',
            LastNameAtBirth: 'Langdon',
            LastNameCurrent: 'Clemens',
            BirthDate: '1845-11-27',
            DeathDate: '1904-06-05',
            BirthLocation: 'Elmira, New York',
            DataStatus: {
              BirthDate: 'certain',
              DeathDate: 'before',
              BirthLocation: 'guess',
              DeathLocation: 'after',
            },
          }),
          person(2, {
            FirstName: 'Samuel',
            LastNameAtBirth: 'clemens',
            LastNameCurrent: 'CLEMENS',
          }),
        ],
      },
    ]);
    const result = await runToolContract(searchProfilesTool, { last_name: 'Clemens' });
    expectParity(result);
    const { profiles } = searchProfilesTool.output.parse(result.structuredContent);
    expect(profiles[0]).toMatchObject({
      name: 'Olivia Louise Clemens',
      birth_surname: 'Langdon',
      data_status: { death_date: 'before', birth_location: 'guess' },
    });
    expect(profiles[0]?.data_status?.birth_date).toBeUndefined();
    expect(profiles[0]?.data_status?.death_location).toBeUndefined();
    expect(profiles[1]?.birth_surname).toBeUndefined();
  });

  it('treats blank optional fields as omitted and strips trailing -00 WikiTree date placeholders (#41)', async () => {
    const queries: URLSearchParams[] = [];
    mockWikiTree((query) => {
      queries.push(query);
      return [{ status: 0, start: 0, limit: 10, total: 1, matches: [person(1)] }];
    });
    const fullZero = await runToolContract(searchProfilesTool, {
      last_name: 'Fixture',
      first_name: '  ',
      birth_date: '1662-00-00',
      death_date: '1720-05-00',
      birth_location: '',
      gender: '',
      sort: '   ',
    } as Record<string, unknown>);
    expectParity(fullZero);
    expect(queries[0]?.get('BirthDate')).toBe('1662');
    expect(queries[0]?.get('DeathDate')).toBe('1720');
    expect(queries[0]?.has('FirstName')).toBe(false);
    expect(queries[0]?.has('BirthLocation')).toBe(false);
    expect(queries[0]?.has('Gender')).toBe(false);
    expect(resultText(fullZero)).toContain('death_date 1720-05 was searched as 1720');
    expect(resultText(fullZero)).not.toContain('birth_date 1662');

    for (const bad of ['0000-00-00', '1662-00-14']) {
      const invalid = await runToolContract(searchProfilesTool, {
        last_name: 'Fixture',
        birth_date: bad,
      });
      expect(invalid).toMatchObject({
        isError: true,
        structuredContent: {
          error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
        },
      });
    }
  });

  it('maps WikiTree HTTP 200 Limit exceeded. to retryable rate_limited and retries before failing (#37)', async () => {
    let calls = 0;
    mockWikiTree(() => {
      calls++;
      if (calls === 1) return [{ status: 'Limit exceeded.' }];
      return [{ status: 0, start: 0, limit: 10, total: 1, matches: [person(1)] }];
    });
    const recovered = await runToolContract(searchProfilesTool, { last_name: 'Fixture' });
    expectParity(recovered);
    expect(calls).toBe(2);

    let failCalls = 0;
    mockWikiTree(() => {
      failCalls++;
      return [{ status: 'Limit exceeded.' }];
    });
    const exhausted = await runToolContract(searchProfilesTool, { last_name: 'Fixture' });
    expect(exhausted).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.RateLimited,
          data: { reason: 'rate_limited', retryable: true },
        },
      },
    });
    expect(failCalls).toBe(3);
  });

  it('exposes father_status and mother_status on get_profiles, omits them when parent is withheld, and omits top-level birth_surname (#38, #44)', async () => {
    mockWikiTree((query) => {
      if (query.get('keys') === '202,903') {
        return peoplePage({ 202: { Id: 202 }, 903: { Id: 903 } }, [
          person(202),
          person(903, { IsLiving: 1 }),
        ]);
      }
      return peoplePage({ 'Langdon-1': { Id: 101 } }, [
        person(101, {
          Name: 'Langdon-1',
          FirstName: 'Olivia',
          LastNameAtBirth: 'Langdon',
          LastNameCurrent: 'Clemens',
          Father: 202,
          Mother: 903,
          DataStatus: { Father: '30', Mother: 20 },
        }),
      ]);
    });
    const result = await runToolContract(getProfilesTool, { ids: ['Langdon-1'] });
    expectParity(result);
    const parsed = getProfilesTool.output.parse(result.structuredContent);
    expect(parsed.profiles[0]).toMatchObject({
      id: 101,
      father_id: 202,
      father_status: 'confirmed_with_dna',
      names: { birth_surname: 'Langdon', current_surname: 'Clemens' },
    });
    expect(parsed.profiles[0]?.mother_id).toBeUndefined();
    expect(parsed.profiles[0]?.mother_status).toBeUndefined();
    expect(parsed.profiles[0]).not.toHaveProperty('birth_surname');
  });
});
