/** @fileoverview End-to-end contract tests for genealogy_match_profiles (#78). */
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { matchProfilesTool } from '../../src/mcp-server/tools/definitions/match-profiles.tool.js';
import { expectParity, resultText } from './fixtures.js';

interface RecordedRequest {
  hostname: string;
  origin: string;
  pathname: string;
  searchParams: Record<string, string>;
  url: string;
}

function stubFetchByHost(responder: (url: URL, index: number) => unknown) {
  const requests: RecordedRequest[] = [];
  const fn = vi.fn((input: string | URL, init?: RequestInit) => {
    const url = input instanceof URL ? input : new URL(String(input));
    const index = requests.length;
    requests.push({
      url: url.href,
      origin: url.origin,
      hostname: url.hostname,
      pathname: url.pathname,
      searchParams: Object.fromEntries(url.searchParams),
    });
    const out = responder(url, index);
    if (out instanceof Promise) return out;
    if (init?.signal?.aborted) {
      return Promise.reject(init.signal.reason ?? new DOMException('Aborted', 'AbortError'));
    }
    return Promise.resolve(out instanceof Response ? out : Response.json(out));
  });
  vi.stubGlobal('fetch', fn);
  return { fetch: fn, requests };
}

beforeEach(() => {
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'false');
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const bhiVincentBirth = {
  Person: [
    {
      '@pid': 'Person:mother',
      PersonName: { PersonNameFirstName: 'Anna Cornelia', PersonNameLastName: 'Carbentus' },
    },
    {
      '@pid': 'Person:father',
      PersonName: {
        PersonNameFirstName: 'Theodorus',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
    },
    {
      '@pid': 'Person:child',
      PersonName: {
        PersonNameFirstName: 'Vincent Willem',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
      BirthDate: { Year: '1853', Month: '3', Day: '30' },
    },
  ],
  Event: {
    '@eid': 'Event1',
    EventType: 'Geboorte',
    EventDate: { Year: '1853', Month: '3', Day: '30' },
  },
  RelationEP: [
    { PersonKeyRef: 'Person:mother', EventKeyRef: 'Event1', RelationType: 'Moeder' },
    { PersonKeyRef: 'Person:father', EventKeyRef: 'Event1', RelationType: 'Vader' },
    { PersonKeyRef: 'Person:child', EventKeyRef: 'Event1', RelationType: 'Kind' },
  ],
  Source: {
    SourcePlace: { Place: 'Zundert' },
    SourceType: 'BS Geboorte',
    SourceReference: {
      InstitutionName: 'Brabants Historisch Informatie Centrum',
      DocumentNumber: '29',
    },
    SourceAvailableScans: {
      Scan: {
        Uri: 'https://images.memorix.nl/bhic/thumb/640x480/fab8c4f9-fa6f-cc20-c345-f5e21c1642d3.jpg',
      },
    },
  },
};

const hgaMarriage1851 = {
  Person: [
    {
      '@pid': 'p-groom',
      PersonName: {
        PersonNameFirstName: 'Theodorus',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
      Age: { PersonAgeLiteral: '29 jaar' },
    },
    {
      '@pid': 'p-fg',
      PersonName: {
        PersonNameFirstName: 'Vincent',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
    },
    {
      '@pid': 'p-mg',
      PersonName: { PersonNameFirstName: 'Elizabeth Huberta', PersonNameLastName: 'Vrijdag' },
    },
    {
      '@pid': 'p-bride',
      PersonName: { PersonNameFirstName: 'Anna Cornelia', PersonNameLastName: 'Carbentus' },
      Age: { PersonAgeLiteral: '31 jaar' },
    },
    {
      '@pid': 'p-fb',
      PersonName: { PersonNameFirstName: 'Willem', PersonNameLastName: 'Carbentus' },
    },
    {
      '@pid': 'p-mb',
      PersonName: {
        PersonNameFirstName: 'Cornelia',
        PersonNamePrefixLastName: 'van der',
        PersonNameLastName: 'Gaag',
      },
    },
    {
      '@pid': 'p-w1',
      PersonName: { PersonNameFirstName: 'Gerrit', PersonNameLastName: 'Carbentus' },
      Age: { PersonAgeLiteral: '29 jaar' },
    },
    {
      '@pid': 'p-w2',
      PersonName: { PersonNameFirstName: 'Willem', PersonNameLastName: 'Carbentus' },
      Age: { PersonAgeLiteral: '27 jaar' },
    },
    {
      '@pid': 'p-w3',
      PersonName: {
        PersonNameFirstName: 'Vincent',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
      Age: { PersonAgeLiteral: '31 jaar' },
    },
    {
      '@pid': 'p-w4',
      PersonName: {
        PersonNameFirstName: 'Hendrik Vincent',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
      Age: { PersonAgeLiteral: '37 jaar' },
    },
  ],
  Event: {
    '@eid': 'Event1',
    EventType: 'Huwelijk',
    EventDate: { LiteralDate: '21-05-1851', Year: '1851', Month: '05', Day: '21' },
    EventPlace: { Place: "'s-Gravenhage" },
  },
  RelationEP: [
    { PersonKeyRef: 'p-groom', EventKeyRef: 'Event1', RelationType: 'Bruidegom' },
    { PersonKeyRef: 'p-fg', EventKeyRef: 'Event1', RelationType: 'Vader van de bruidegom' },
    { PersonKeyRef: 'p-mg', EventKeyRef: 'Event1', RelationType: 'Moeder van de bruidegom' },
    { PersonKeyRef: 'p-bride', EventKeyRef: 'Event1', RelationType: 'Bruid' },
    { PersonKeyRef: 'p-fb', EventKeyRef: 'Event1', RelationType: 'Vader van de bruid' },
    { PersonKeyRef: 'p-mb', EventKeyRef: 'Event1', RelationType: 'Moeder van de bruid' },
    { PersonKeyRef: 'p-w1', EventKeyRef: 'Event1', RelationType: 'Getuige' },
    { PersonKeyRef: 'p-w2', EventKeyRef: 'Event1', RelationType: 'Getuige' },
    { PersonKeyRef: 'p-w3', EventKeyRef: 'Event1', RelationType: 'Getuige' },
    { PersonKeyRef: 'p-w4', EventKeyRef: 'Event1', RelationType: 'Getuige' },
  ],
  Source: {
    SourcePlace: { Place: "'s-Gravenhage" },
    SourceType: 'BS Huwelijk',
    SourceReference: { InstitutionName: 'Haags Gemeentearchief', DocumentNumber: '273' },
  },
};

const wtVincent33 = {
  Id: 10130140,
  Name: 'Van_Gogh-33',
  Privacy: 60,
  IsLiving: 0,
  FirstName: 'Vincent Willem',
  LastNameAtBirth: 'van Gogh',
  LastNameCurrent: 'van Gogh',
  BirthDate: '1853-03-30',
  DeathDate: '1890-07-29',
  BirthLocation: 'Zundert, Noord-Brabant, Nederland',
  DeathLocation: 'Auvers-sur-Oise, Seine-et-Oise, France',
  Father: 25793725,
  Mother: 3432,
};

const wtTheodorus77 = {
  Id: 25793725,
  Name: 'Van_Gogh-77',
  Privacy: 60,
  IsLiving: 0,
  Prefix: 'ds.',
  FirstName: 'Theodorus',
  LastNameAtBirth: 'van Gogh',
  LastNameCurrent: 'van Gogh',
  BirthDate: '1822-02-08',
  DeathDate: '1885-03-26',
  BirthLocation: 'Benschop, Utrecht, Nederland',
  DeathLocation: 'Nuenen, Noord-Brabant, Nederland',
  Father: 25793505,
  Mother: 11271274,
};

const wtTheo79 = {
  Id: 25793858,
  Name: 'Van_Gogh-79',
  Privacy: 60,
  IsLiving: 0,
  FirstName: 'Theodorus',
  RealName: 'Theo',
  LastNameAtBirth: 'van Gogh',
  LastNameCurrent: 'van Gogh',
  BirthDate: '1857-05-01',
  DeathDate: '1891-01-25',
  BirthLocation: 'Zundert, Noord-Brabant, Nederland',
  Father: 25793725,
  Mother: 3432,
};

const wtAnnaCarbentus1 = {
  Id: 3432,
  Name: 'Carbentus-1',
  Privacy: 60,
  IsLiving: 0,
  FirstName: 'Anna Cornelia',
  LastNameAtBirth: 'Carbentus',
  LastNameCurrent: 'van Gogh',
  BirthDate: '1819-09-10',
  DeathDate: '1907-04-29',
  BirthLocation: 'Den Haag, Zuid-Holland, Nederland',
};

const wtCarbentus12 = {
  Id: 41145217,
  Name: 'Carbentus-12',
  Privacy: 60,
  IsLiving: 0,
  FirstName: 'Cornelia Maria Dorothea',
  LastNameAtBirth: 'Carbentus',
  LastNameCurrent: 'Carbentus',
  BirthDate: '1822-02-10',
  DeathDate: '1891-02-28',
};

const wtCarbentus7 = {
  Id: 11367523,
  Name: 'Carbentus-7',
  Privacy: 60,
  IsLiving: 0,
  FirstName: 'Cornelia',
  LastNameAtBirth: 'Carbentus',
  LastNameCurrent: 'Carbentus',
  BirthDate: '1829-06-13',
  DeathDate: '1913-05-03',
};

it('exposes a flat input root without anyOf/oneOf/allOf', () => {
  const schema = z.toJSONSchema(matchProfilesTool.input) as Record<string, unknown>;
  expect(schema.type).toBe('object');
  expect(schema).not.toHaveProperty('anyOf');
  expect(schema).not.toHaveProperty('oneOf');
  expect(schema).not.toHaveProperty('allOf');
});

it('matches bhi:78a37833 linked Van Gogh family, flags Van_Gogh-79 chronology conflict, and uses 0 extra parent calls + 1 batched spouse call', async () => {
  const { requests } = stubFetchByHost((url) => {
    if (url.origin === 'https://api.openarchieven.nl') return bhiVincentBirth;
    if (url.origin === 'https://api.wikitree.com') {
      const action = url.searchParams.get('action');
      if (action === 'searchPerson') {
        const first = url.searchParams.get('FirstName');
        if (first === 'Vincent Willem') {
          return [{ status: 0, start: 0, limit: 10, total: 1, matches: [wtVincent33] }];
        }
        if (first === 'Theodorus') {
          // Deliberately return Van_Gogh-79 before Van_Gogh-77 to prove deterministic ranking.
          return [{ status: 0, start: 0, limit: 10, total: 2, matches: [wtTheo79, wtTheodorus77] }];
        }
        if (first === 'Anna Cornelia') {
          return [
            {
              status: 0,
              start: 0,
              limit: 10,
              total: 3,
              matches: [wtCarbentus12, wtCarbentus7, wtAnnaCarbentus1],
            },
          ];
        }
      }
      if (action === 'getRelatives') {
        return [
          {
            status: 0,
            items: [
              {
                key: 'Van_Gogh-77',
                person: {
                  ...wtTheodorus77,
                  Spouses: {
                    '3432': {
                      ...wtAnnaCarbentus1,
                      marriage_date: '1851-05-21',
                      marriage_location: "'s-Gravenhage, Zuid-Holland, Nederland",
                      do_not_display: '0',
                    },
                  },
                },
              },
            ],
          },
        ];
      }
    }
    return new Response(null, { status: 404 });
  });

  const result = await runToolContract(matchProfilesTool, {
    record_id: 'bhi:78a37833-d731-ffe5-184c-f9f424826871',
  });
  expectParity(result);
  const data = matchProfilesTool.output.parse(result.structuredContent);

  expect(data.found).toBe(true);
  expect(data.record?.place).toBe('Zundert');
  expect(data.ordering).toContain('fewest conflicting');
  expect(resultText(result)).not.toMatch(/\bscore\b|\bconfidence\b|%/iu);

  // Verify flat candidate objects (no nested profile wrapper).
  const byRole = new Map((data.persons ?? []).map((p) => [p.role, p]));
  const child = byRole.get('Kind');
  const father = byRole.get('Vader');
  const mother = byRole.get('Moeder');

  expect(child?.candidates[0]).toMatchObject({
    id: 10130140,
    wikitree_id: 'Van_Gogh-33',
    corroborated: true,
    conflicts_count: 0,
  });
  expect(child?.candidates[0]).not.toHaveProperty('profile');
  expect(child?.candidates[0]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: 'birth_place',
        status: 'agrees',
        note: expect.stringContaining('SourcePlace'),
      }),
    ]),
  );

  // Van_Gogh-77 ranks ahead of Van_Gogh-79, which has a lifespan chronological conflict (born 1857 > 1853).
  expect(father?.candidates.map((c) => c.wikitree_id)).toEqual(['Van_Gogh-77', 'Van_Gogh-79']);
  expect(father?.candidates[0]).toMatchObject({
    wikitree_id: 'Van_Gogh-77',
    corroborated: true,
    conflicts_count: 0,
  });
  expect(father?.candidates[1]).toMatchObject({
    wikitree_id: 'Van_Gogh-79',
    corroborated: false,
    conflicts_count: 1,
  });
  expect(father?.candidates[1]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: 'lifespan',
        status: 'conflicts',
        note: expect.stringContaining('1857'),
      }),
    ]),
  );

  // Carbentus-1 ranks first among the three mother candidates.
  expect(mother?.candidates[0]).toMatchObject({
    wikitree_id: 'Carbentus-1',
    corroborated: true,
    conflicts_count: 0,
  });

  // One connected family group with 2 parent-child links + 1 spousal link.
  expect(data.family_corroboration).toHaveLength(1);
  expect(data.family_corroboration?.[0]?.member_ids).toEqual([3432, 10130140, 25793725]);
  expect(data.family_corroboration?.[0]?.links).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ relation: 'parent_child', from_id: 10130140, to_id: 25793725 }),
      expect.objectContaining({ relation: 'parent_child', from_id: 10130140, to_id: 3432 }),
      expect.objectContaining({
        relation: 'spouse',
        marriage_date: '1851-05-21',
        marriage_location: "'s-Gravenhage, Zuid-Holland, Nederland",
      }),
    ]),
  );

  // Exactly 3 searchPerson calls + 1 batched getRelatives call (0 extra parent calls).
  const wtCalls = requests.filter((r) => r.hostname === 'api.wikitree.com');
  expect(wtCalls.filter((r) => r.searchParams.action === 'searchPerson')).toHaveLength(3);
  expect(wtCalls.filter((r) => r.searchParams.action === 'getRelatives')).toHaveLength(1);
  expect(wtCalls.filter((r) => r.searchParams.action === 'getPeople')).toHaveLength(0);
});

it('retains prefixed family roles alongside officials and skips only the lone official', async () => {
  stubFetchByHost((url) => {
    if (url.origin === 'https://api.openarchieven.nl')
      return {
        ...bhiVincentBirth,
        Person: [...bhiVincentBirth.Person, { '@pid': 'official', PersonName: 'Piet Bakker' }],
        RelationEP: [
          { PersonKeyRef: 'Person:father', RelationType: 'other:Notaris' },
          { PersonKeyRef: 'Person:father', RelationType: 'other:Vader kind' },
          { PersonKeyRef: 'Person:mother', RelationType: 'other:Moeder kind' },
          { PersonKeyRef: 'Person:mother', RelationType: 'other:Getuige' },
          { PersonKeyRef: 'Person:child', RelationType: 'Kind' },
          { PersonKeyRef: 'official', RelationType: 'other:Notaris' },
        ],
      };
    if (url.searchParams.get('action') === 'getRelatives') return [{ status: 0, items: [] }];
    const matches = [wtTheodorus77, wtAnnaCarbentus1].filter(
      (p) => p.FirstName === url.searchParams.get('FirstName'),
    );
    return [{ status: 0, start: 0, limit: 10, total: matches.length, matches }];
  });
  for (const include_witnesses of [false, true]) {
    const result = await runToolContract(matchProfilesTool, {
      record_id: 'bhi:mixed',
      include_witnesses,
    });
    expectParity(result);
    const data = matchProfilesTool.output.parse(result.structuredContent);
    expect(data.skipped_persons?.map((p) => p.role) ?? []).toEqual(
      include_witnesses ? [] : ['other:Notaris'],
    );
    expect(data.persons?.map((p) => p.role)).toEqual(
      expect.arrayContaining(['other:Vader kind', 'other:Moeder kind']),
    );
    expect(data.unmatched).toContainEqual(
      expect.objectContaining({
        relationship: 'child of Theodorus van Gogh & Anna Cornelia Carbentus',
      }),
    );
  }
});

it('skips all four Getuige witnesses on hga:0919CF97 by default, uses parent/age queries, and includes them when include_witnesses is true', async () => {
  const { requests: defaultReqs } = stubFetchByHost((url) => {
    if (url.origin === 'https://api.openarchieven.nl') return hgaMarriage1851;
    if (url.origin === 'https://api.wikitree.com') {
      const action = url.searchParams.get('action');
      if (action === 'searchPerson') {
        const first = url.searchParams.get('FirstName');
        const last = url.searchParams.get('LastName');
        if (first === 'Theodorus' && last === 'van Gogh') {
          return [{ status: 0, start: 0, limit: 10, total: 1, matches: [wtTheodorus77] }];
        }
        if (first === 'Anna Cornelia' && last === 'Carbentus') {
          return [{ status: 0, start: 0, limit: 10, total: 1, matches: [wtAnnaCarbentus1] }];
        }
        return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
      }
      if (action === 'getRelatives') {
        return [{ status: 0, items: [{ person: { ...wtTheodorus77, Spouses: [] } }] }];
      }
    }
    return new Response(null, { status: 404 });
  });

  const defaultRes = await runToolContract(matchProfilesTool, {
    record_id: 'hga:0919CF97-E4A2-4560-A9A8-348F5F222041',
  });
  expectParity(defaultRes);
  const defaultData = matchProfilesTool.output.parse(defaultRes.structuredContent);

  expect(defaultData.skipped_persons).toHaveLength(4);
  expect(
    defaultData.skipped_persons?.every(
      (s) => s.role === 'Getuige' && s.reason === 'witness_or_official_role',
    ),
  ).toBe(true);

  // Groom and bride searched with parents AND age-estimated birth years (1822 and 1820, spread 2).
  const searchCalls = defaultReqs.filter((r) => r.searchParams.action === 'searchPerson');
  expect(searchCalls).toHaveLength(6);
  const groomCall = searchCalls.find((r) => r.searchParams.FirstName === 'Theodorus');
  expect(groomCall?.searchParams).toMatchObject({
    BirthDate: '1822',
    dateSpread: '2',
    fatherFirstName: 'Vincent',
    fatherLastName: 'van Gogh',
    motherFirstName: 'Elizabeth Huberta',
    motherLastName: 'Vrijdag',
  });
  const brideCall = searchCalls.find((r) => r.searchParams.FirstName === 'Anna Cornelia');
  expect(brideCall?.searchParams).toMatchObject({
    BirthDate: '1820',
    dateSpread: '2',
    fatherFirstName: 'Willem',
    fatherLastName: 'Carbentus',
    motherFirstName: 'Cornelia',
    motherLastName: 'van der Gaag',
  });

  // Exact age verification: Carbentus-1 born 1819-09-10 was exactly 31 on 1851-05-21.
  const bride = defaultData.persons?.find((p) => p.role === 'Bruid');
  expect(bride?.candidates[0]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: 'birth_date',
        status: 'agrees',
        note: expect.stringContaining('Exact age 31'),
      }),
    ]),
  );

  // Unmatched parents appear in unmatched with role and relationship.
  expect(defaultData.unmatched).toHaveLength(4);
  expect(defaultData.unmatched).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        role: 'Vader van de bruidegom',
        relationship: expect.stringContaining('Theodorus van Gogh'),
      }),
    ]),
  );

  // With include_witnesses: true, all 4 witnesses are searched (10 total).
  const withWitnessRes = await runToolContract(matchProfilesTool, {
    record_id: 'hga:0919CF97-E4A2-4560-A9A8-348F5F222041',
    include_witnesses: true,
  });
  expectParity(withWitnessRes);
  const withWitnessData = matchProfilesTool.output.parse(withWitnessRes.structuredContent);
  expect(withWitnessData.skipped_persons).toBeUndefined();
  expect((withWitnessData.persons?.length ?? 0) + (withWitnessData.unmatched?.length ?? 0)).toBe(
    10,
  );
});

it('handles Swedish riksarkivet entries: splits Surname, Given, searches surname-less child with parents, skips witnessOfBaptism prose, and enforces 100-year birth vs 85-year marriage cutoffs', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-31T23:00:00Z') });
  async function match(record_id: string, include_witnesses = false) {
    const result = runToolContract(matchProfilesTool, { record_id, include_witnesses });
    await vi.runAllTimersAsync();
    return result;
  }
  const raBirth1850 = {
    childsName: 'Anna',
    date: '1850-01-01',
    dateRefersTo: 'födelse',
    parish: 'Bara',
    fathersName: 'Trulsson, Anders',
    mothersName: 'Persdotter, Elna',
    mothersBirthdayAge: '35',
    witnessOfBaptism: 'Faddrar voro Åbo Hans Persson och hans h. Anna Anders d-r från Hyby.',
    type: 'BirthRecord',
  };
  const raBirth1926 = { ...raBirth1850, date: '1926-06-01' };
  const raMarriage1935 = {
    groomsName: 'Jonsson, Anders',
    bridesName: 'Högström, Sara Stina',
    date: '1935-05-10',
    parish: 'Nora',
    type: 'MarriageRecord',
  };
  const raMarriage1942 = { ...raMarriage1935, date: '1942-05-10' };

  const { requests } = stubFetchByHost((url) => {
    if (url.origin === 'https://data.riksarkivet.se') {
      if (url.pathname.endsWith('/Birth1850')) return raBirth1850;
      if (url.pathname.endsWith('/Birth1926')) return raBirth1926;
      if (url.pathname.endsWith('/Marriage1935')) return raMarriage1935;
      if (url.pathname.endsWith('/Marriage1942')) return raMarriage1942;
    }
    if (url.origin === 'https://api.wikitree.com') {
      if (url.searchParams.get('action') === 'searchPerson') {
        if (
          url.searchParams.get('FirstName') === 'Anna' &&
          url.searchParams.get('fatherLastName') === 'Trulsson'
        ) {
          return [
            {
              status: 0,
              start: 0,
              limit: 10,
              total: 1,
              matches: [
                {
                  Id: 501,
                  Name: 'Andersdotter-501',
                  Privacy: 60,
                  IsLiving: 0,
                  FirstName: 'Anna',
                  LastNameAtBirth: 'Andersdotter',
                  BirthDate: '1850-01-01',
                  BirthLocation: 'Bara, Malmöhus, Sweden',
                  Father: 502,
                  Mother: 503,
                },
              ],
            },
          ];
        }
        return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
      }
    }
    return new Response(null, { status: 404 });
  });

  // Birth 1850 with include_witnesses: true STILL skips witnessOfBaptism prose.
  const birthRes = await match('riksarkivet:Birth1850', true);
  expectParity(birthRes);
  const birthData = matchProfilesTool.output.parse(birthRes.structuredContent);
  expect(birthData.source).toBe('riksarkivet');
  expect(birthData.skipped_persons).toEqual([
    expect.objectContaining({ role: 'baptism witnesses', reason: 'unsearchable_witness_prose' }),
  ]);

  const childSearch = requests.find(
    (r) => r.hostname === 'api.wikitree.com' && r.searchParams.FirstName === 'Anna',
  );
  // No recorded gender, so only the father's fixed surname is available.
  expect(childSearch?.searchParams.LastName).toBe('Trulsson');
  expect(childSearch?.searchParams).toMatchObject({
    FirstName: 'Anna',
    BirthDate: '1850',
    dateSpread: '2',
    fatherFirstName: 'Anders',
    fatherLastName: 'Trulsson',
    motherFirstName: 'Elna',
    motherLastName: 'Persdotter',
  });
  const motherSearch = requests.find(
    (r) => r.hostname === 'api.wikitree.com' && r.searchParams.FirstName === 'Elna',
  );
  expect(motherSearch?.searchParams).toMatchObject({
    LastName: 'Persdotter',
    BirthDate: '1815',
    dateSpread: '2',
  });

  // 100-year birth cutoff (1925 in 2026) withholds 1926 birth with 0 WikiTree calls.
  const countBefore1926 = requests.length;
  const birth1926 = await match('riksarkivet:Birth1926');
  expectParity(birth1926);
  expect(matchProfilesTool.output.parse(birth1926.structuredContent)).toMatchObject({
    source: 'riksarkivet',
    found: false,
  });
  expect(requests.slice(countBefore1926).some((r) => r.hostname === 'api.wikitree.com')).toBe(
    false,
  );

  // 85-year marriage cutoff (1941 in 2026): 1935 marriage is visible; 1942 marriage is withheld.
  const marriage1935 = await match('https://data.riksarkivet.se/register/Marriage1935');
  expectParity(marriage1935);
  expect(matchProfilesTool.output.parse(marriage1935.structuredContent).found).toBe(true);

  const countBefore1942 = requests.length;
  const marriage1942 = await match('riksarkivet:Marriage1942');
  expectParity(marriage1942);
  expect(matchProfilesTool.output.parse(marriage1942.structuredContent)).toMatchObject({
    source: 'riksarkivet',
    found: false,
  });
  expect(requests.slice(countBefore1942).some((r) => r.hostname === 'api.wikitree.com')).toBe(
    false,
  );

  vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  for (const record_id of ['riksarkivet:Birth1926', 'riksarkivet:Marriage1942']) {
    const eligible = await match(record_id);
    expectParity(eligible);
    expect(matchProfilesTool.output.parse(eligible.structuredContent).found).toBe(true);
  }
});

it.each([
  ['Hans', 'Man', 'Hansson'],
  ['Per', 'Kvinna', 'Persdotter'],
  ['Ola', 'Man', 'Olsson'],
  ['Swen', 'Man', 'Svensson'],
  ['Nils', 'Man', 'Nilsson'],
])(
  'searches each surname separately and merges candidates for the child of %s (%s)',
  async (first, gender, patronymic) => {
    const { requests } = stubFetchByHost((url) => {
      if (url.hostname === 'data.riksarkivet.se')
        return {
          type: 'BirthRecord',
          date: '1877-09-29',
          childsName: 'Nils Christian',
          fathersName: `Jönsson d. y., ${first}`,
          gender,
        };
      const q = url.searchParams;
      const matches =
        q.get('FirstName') === 'Nils Christian' &&
        (!q.has('fatherFirstName') || q.get('LastName') === 'Jönsson')
          ? [
              {
                Id: 123,
                Name: 'Jönsson-123',
                Privacy: 60,
                IsLiving: 0,
                FirstName: 'Nils Christian',
                LastNameAtBirth: 'Jönsson',
                BirthDate: '1877-09-29',
              },
            ]
          : q.get('FirstName') === first
            ? [
                {
                  Id: 456,
                  Name: 'Jönsson-456',
                  Privacy: 60,
                  IsLiving: 0,
                  FirstName: first,
                  LastNameAtBirth: 'Jönsson',
                },
              ]
            : [];
      return [{ status: 0, start: 0, limit: 10, total: matches.length, matches }];
    });
    const res = await runToolContract(matchProfilesTool, { record_id: 'riksarkivet:Child' });
    expectParity(res);
    const child = matchProfilesTool.output
      .parse(res.structuredContent)
      .persons?.find((p) => p.role === 'child');
    expect(child?.candidates.map((c) => c.id)).toEqual([123]);
    expect(child?.candidates[0]?.comparison).toContainEqual(
      expect.objectContaining({ field: 'name', status: 'agrees', record: 'Nils Christian' }),
    );
    const father = matchProfilesTool.output
      .parse(res.structuredContent)
      .persons?.find((p) => p.role === 'father');
    expect(father?.candidates[0]?.comparison).toContainEqual(
      expect.objectContaining({
        field: 'name',
        status: 'agrees',
        record: `Jönsson d. y., ${first}`,
      }),
    );
    const calls = requests.filter((r) => r.searchParams.FirstName === 'Nils Christian');
    expect(calls.map((r) => r.searchParams.LastName).sort()).toEqual(
      [patronymic, patronymic, 'Jönsson'].sort(),
    );
    expect(
      calls.find((r) => r.searchParams.LastName === patronymic)?.searchParams.fatherLastName,
    ).toBe('Jönsson');
  },
);

it('recognizes a reordered parish when reading a Swedish birth for matching', async () => {
  stubFetchByHost((url) => {
    if (url.hostname === 'data.riksarkivet.se')
      return {
        type: 'BirthRecord',
        date: '1877-09-29',
        childsName: 'Nils Christian',
        parish: 'Malmö Caroli',
      };
    return [
      {
        status: 0,
        start: 0,
        limit: 10,
        total: 1,
        matches: [
          {
            Id: 123,
            Name: 'Olsson-2065',
            Privacy: 60,
            IsLiving: 0,
            FirstName: 'Nils Christian',
            LastNameAtBirth: 'Olsson',
            BirthDate: '1877-09-29',
            BirthLocation: 'Caroli Församling, Malmö, Skåne, Sweden',
          },
        ],
      },
    ];
  });
  const res = await runToolContract(matchProfilesTool, { record_id: 'riksarkivet:Child' });
  expectParity(res);
  expect(res.structuredContent).toMatchObject({
    persons: [{ candidates: [{ conflicts_count: 0, agrees_count: 3 }] }],
  });
});

it('falls back to all given names only after exhausting Swedish surname variants', async () => {
  const { requests } = stubFetchByHost((url) =>
    url.hostname === 'data.riksarkivet.se'
      ? {
          type: 'BirthRecord',
          date: '1877-09-29',
          childsName: 'Anna Maria',
          fathersName: 'Jönsson, Per',
          gender: 'Kvinna',
        }
      : [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }],
  );
  const res = await runToolContract(matchProfilesTool, { record_id: 'riksarkivet:Child' });
  expectParity(res);
  const searches = requests
    .filter((r) => r.searchParams.FirstName === 'Anna Maria')
    .map((r) => r.searchParams.LastName);
  expect(searches.slice(0, 4).sort()).toEqual(['Jönsson', 'Jönsson', 'Persdotter', 'Persdotter']);
  expect(searches.slice(4)).toEqual([undefined, undefined]);
});

it('tests the corresponding spouse’s birth interval when a parent predeceased the marriage', async () => {
  stubFetchByHost((url) => {
    if (url.hostname === 'api.openarchieven.nl') return hgaMarriage1851;
    const matches =
      url.searchParams.get('FirstName') === 'Vincent'
        ? [
            {
              Id: 123,
              Name: 'Van_Gogh-80',
              Privacy: 60,
              IsLiving: 0,
              FirstName: 'Vincent',
              LastNameAtBirth: 'van Gogh',
              BirthDate: '1674-09-26',
              DeathDate: '1746-01-22',
            },
          ]
        : [];
    return [{ status: 0, start: 0, limit: 10, total: matches.length, matches }];
  });
  const res = await runToolContract(matchProfilesTool, {
    record_id: 'hga:0919CF97-E4A2-4560-A9A8-348F5F222041',
  });
  expectParity(res);
  const parent = matchProfilesTool.output
    .parse(res.structuredContent)
    .persons?.find((p) => p.role === 'Vader van de bruidegom');
  expect(parent?.candidates[0]?.comparison).toContainEqual(
    expect.objectContaining({ field: 'lifespan', status: 'conflicts' }),
  );
});

it('retries once without parents on zero hits, omits birth_date >= 1940, and defers > 12 searchable persons', async () => {
  const crowdedRecord = {
    Person: [
      {
        '@pid': 'p-child',
        PersonName: { PersonNameFirstName: 'Jan', PersonNameLastName: 'Jansen' },
        BirthDate: { Year: '1941', Month: '4', Day: '12' },
      },
      {
        '@pid': 'p-father',
        PersonName: { PersonNameFirstName: 'Pieter', PersonNameLastName: 'Jansen' },
      },
      {
        '@pid': 'p-mother',
        PersonName: { PersonNameFirstName: 'Maria', PersonNameLastName: 'Vries' },
      },
      ...Array.from({ length: 12 }, (_, idx) => ({
        '@pid': `p-extra-${idx}`,
        PersonName: { PersonNameFirstName: `Extra${idx}`, PersonNameLastName: 'Jansen' },
      })),
    ],
    Event: {
      '@eid': 'e1',
      EventType: 'Geboorte',
      EventDate: { Year: '1941', Month: '4', Day: '12' },
    },
    RelationEP: [
      { PersonKeyRef: 'p-child', EventKeyRef: 'e1', RelationType: 'Kind' },
      { PersonKeyRef: 'p-father', EventKeyRef: 'e1', RelationType: 'Vader' },
      { PersonKeyRef: 'p-father', EventKeyRef: 'e1', RelationType: 'Aangever' },
      { PersonKeyRef: 'p-mother', EventKeyRef: 'e1', RelationType: 'Moeder' },
      ...Array.from({ length: 12 }, (_, idx) => ({
        PersonKeyRef: `p-extra-${idx}`,
        EventKeyRef: 'e1',
        RelationType: 'Geregistreerde',
      })),
    ],
    Source: { SourcePlace: { Place: 'Utrecht' } },
  };

  const { requests } = stubFetchByHost((url) => {
    if (url.origin === 'https://api.openarchieven.nl') return crowdedRecord;
    if (url.origin === 'https://api.wikitree.com') {
      if (url.searchParams.get('action') === 'searchPerson') {
        if (url.searchParams.get('FirstName') === 'Jan') {
          // Return 0 hits with parent filters, then 1 match on the retry without parents.
          if (url.searchParams.has('fatherFirstName')) {
            return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
          }
          return [
            {
              status: 0,
              start: 0,
              limit: 10,
              total: 1,
              matches: [
                {
                  Id: 700,
                  Name: 'Jansen-700',
                  Privacy: 60,
                  IsLiving: 0,
                  FirstName: 'Jan',
                  LastNameAtBirth: 'Jansen',
                  BirthDate: '1941-04-12',
                  DeathDate: '2010-01-01',
                },
              ],
            },
          ];
        }
        return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
      }
    }
    return new Response(null, { status: 404 });
  });

  const result = await runToolContract(matchProfilesTool, {
    record_id: 'hua:crowded-1941',
    limit: 25,
  });
  expectParity(result);
  const data = matchProfilesTool.output.parse(result.structuredContent);

  // Cap at 12 searched persons; remaining 3 deferred; limit > 10 clamped with notice.
  expect(data.deferred_persons).toHaveLength(3);
  expect(data.deferred_persons?.every((d) => d.reason === 'person_limit_exceeded')).toBe(true);
  expect(data.truncated).toBe(true);
  expect(data.notices?.join(' ')).toContain('capped at 10');
  expect(data.notices?.join(' ')).toContain('1940');

  // Mixed Vader + Aangever role was NOT skipped as witness-only.
  expect(data.skipped_persons).toBeUndefined();

  // Jan searched with parents (without BirthDate >= 1940), got 0 hits, and retried once without parents.
  const janCalls = requests.filter(
    (r) => r.hostname === 'api.wikitree.com' && r.searchParams.FirstName === 'Jan',
  );
  expect(janCalls).toHaveLength(2);
  expect(janCalls[0]?.searchParams.BirthDate).toBeUndefined();
  expect(janCalls[0]?.searchParams.fatherFirstName).toBe('Pieter');
  expect(janCalls[1]?.searchParams.fatherFirstName).toBeUndefined();
  expect(data.persons?.find((p) => p.role === 'Kind')?.candidates[0]?.wikitree_id).toBe(
    'Jansen-700',
  );
});

it('enforces Privacy >= 35 for corroboration, drops living profiles, and suppresses do_not_display marriages', async () => {
  const relationPpRecord = {
    Person: [
      { '@pid': 'p1', PersonName: { PersonNameFirstName: 'Child', PersonNameLastName: 'Tree' } },
      { '@pid': 'p2', PersonName: { PersonNameFirstName: 'Father', PersonNameLastName: 'Tree' } },
      { '@pid': 'p3', PersonName: { PersonNameFirstName: 'Mother', PersonNameLastName: 'Tree' } },
    ],
    Event: { '@eid': 'e1', EventType: 'Registratie', EventDate: { Year: '1880' } },
    RelationEP: [
      { PersonKeyRef: 'p1', EventKeyRef: 'e1', RelationType: 'Geregistreerde' },
      { PersonKeyRef: 'p2', EventKeyRef: 'e1', RelationType: 'Geregistreerde' },
      { PersonKeyRef: 'p3', EventKeyRef: 'e1', RelationType: 'Geregistreerde' },
    ],
    RelationPP: [
      { PersonKeyRef: ['p2', 'p1'], RelationType: 'Vader' },
      { PersonKeyRef: ['p3', 'p1'], RelationType: 'Moeder' },
      { PersonKeyRef: ['p2', 'p3'], RelationType: 'Echtgenoot' },
    ],
    Source: {},
  };

  stubFetchByHost((url) => {
    if (url.origin === 'https://api.openarchieven.nl') return relationPpRecord;
    if (url.origin === 'https://api.wikitree.com') {
      const action = url.searchParams.get('action');
      if (action === 'searchPerson') {
        const first = url.searchParams.get('FirstName');
        if (first === 'Child') {
          return [
            {
              status: 0,
              start: 0,
              limit: 10,
              total: 2,
              matches: [
                // Privacy 35 (publicTreePrivacy) IS allowed to corroborate parent links.
                {
                  Id: 10,
                  Name: 'Tree-10',
                  Privacy: 35,
                  IsLiving: 0,
                  FirstName: 'Child',
                  LastNameAtBirth: 'Tree',
                  DeathDate: '1950-01-01',
                  Father: 20,
                  Mother: 30,
                },
                // Living profile must be withheld completely.
                {
                  Id: 11,
                  Name: 'Tree-11',
                  Privacy: 20,
                  IsLiving: 1,
                  FirstName: 'Child',
                  LastNameAtBirth: 'Tree',
                },
              ],
            },
          ];
        }
        if (first === 'Father') {
          return [
            {
              status: 0,
              start: 0,
              limit: 10,
              total: 1,
              matches: [
                {
                  Id: 20,
                  Name: 'Tree-20',
                  Privacy: 35,
                  IsLiving: 0,
                  FirstName: 'Father',
                  LastNameAtBirth: 'Tree',
                  DeathDate: '1920-01-01',
                },
              ],
            },
          ];
        }
        if (first === 'Mother') {
          return [
            {
              status: 0,
              start: 0,
              limit: 10,
              total: 1,
              matches: [
                // Privacy 30 (< 35): profile visible if deceased, but tree links must NOT be corroborated!
                {
                  Id: 30,
                  Name: 'Tree-30',
                  Privacy: 30,
                  IsLiving: 0,
                  FirstName: 'Mother',
                  LastNameAtBirth: 'Tree',
                  DeathDate: '1925-01-01',
                },
                // Privacy 35 mother for do_not_display marriage test.
                {
                  Id: 31,
                  Name: 'Tree-31',
                  Privacy: 35,
                  IsLiving: 0,
                  FirstName: 'Mother',
                  LastNameAtBirth: 'Tree',
                  DeathDate: '1926-01-01',
                },
              ],
            },
          ];
        }
      }
      if (action === 'getRelatives') {
        return [
          {
            status: 0,
            items: [
              {
                key: 'Tree-20',
                person: {
                  Id: 20,
                  Name: 'Tree-20',
                  Privacy: 35,
                  IsLiving: 0,
                  DeathDate: '1920-01-01',
                  Spouses: {
                    '31': {
                      Id: 31,
                      Name: 'Tree-31',
                      Privacy: 35,
                      IsLiving: 0,
                      DeathDate: '1926-01-01',
                      marriage_date: '1878-06-01',
                      marriage_location: 'Secret Place',
                      do_not_display: '1',
                    },
                  },
                },
              },
            ],
          },
        ];
      }
    }
    return new Response(null, { status: 404 });
  });

  const result = await runToolContract(matchProfilesTool, { record_id: 'bhi:privacy-test' });
  expectParity(result);
  const data = matchProfilesTool.output.parse(result.structuredContent);

  // Living profile Tree-11 never appears.
  const allCandIds = (data.persons ?? []).flatMap((p) => p.candidates.map((c) => c.id));
  expect(allCandIds).not.toContain(11);

  // Child (Privacy 35) <-> Father (Privacy 35) IS corroborated; Mother (Privacy 30) is NOT;
  // do_not_display marriage with Tree-31 is SUPPRESSED.
  expect(data.family_corroboration).toHaveLength(1);
  expect(data.family_corroboration?.[0]?.links).toEqual([
    expect.objectContaining({ relation: 'parent_child', from_id: 10, to_id: 20 }),
  ]);
  expect(resultText(result)).not.toContain('Secret Place');
});

it('returns found: false for missing records, rejects malformed IDs, handles sparse records, timeouts, and aborts', async () => {
  stubFetchByHost((url) => {
    if (url.origin === 'https://api.openarchieven.nl') {
      if (url.searchParams.get('identifier') === 'missing-id') {
        return new Response(null, { status: 404 });
      }
      // Sparse record with no EventDate, no EventPlace, no SourcePlace, unnamed person.
      return {
        Person: [{ '@pid': 'p1' }],
        Event: { '@eid': 'e1' },
        RelationEP: [{ PersonKeyRef: 'p1', EventKeyRef: 'e1', RelationType: 'Geregistreerde' }],
        Source: {},
      };
    }
    return new Response(null, { status: 404 });
  });

  const missing = await runToolContract(matchProfilesTool, { record_id: 'bhi:missing-id' });
  expectParity(missing);
  expect(matchProfilesTool.output.parse(missing.structuredContent)).toMatchObject({
    source: 'openarchieven',
    record_id: 'bhi:missing-id',
    found: false,
  });

  const invalid = await runToolContract(matchProfilesTool, { record_id: 'not-a-valid-id' });
  expect(invalid).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.InvalidParams,
        data: { reason: 'invalid_identifier' },
      },
    },
  });

  const sparse = await runToolContract(matchProfilesTool, { record_id: 'bhi:sparse-id' });
  expectParity(sparse);
  const sparseData = matchProfilesTool.output.parse(sparse.structuredContent);
  expect(sparseData.found).toBe(true);
  expect(sparseData.persons).toEqual([]);
  expect(sparseData.skipped_persons).toEqual([expect.objectContaining({ reason: 'missing_name' })]);

  // Caller abort settles RequestCancelled.
  const controller = new AbortController();
  controller.abort('cancelled by caller');
  const aborted = await runToolContract(
    matchProfilesTool,
    { record_id: 'bhi:78a37833-d731-ffe5-184c-f9f424826871' },
    { context: { signal: controller.signal } },
  );
  expect(aborted).toMatchObject({
    isError: true,
    structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
  });

  // Shared 45s WikiTree deadline produces typed upstream_timeout.
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeoutSpy = vi
    .spyOn(AbortSignal, 'timeout')
    .mockImplementation((ms) => (ms === 45_000 ? deadline.signal : originalTimeout(ms)));
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL, init?: RequestInit) => {
      const url = input instanceof URL ? input : new URL(String(input));
      if (url.origin === 'https://api.openarchieven.nl') {
        return Promise.resolve(Response.json(bhiVincentBirth));
      }
      deadline.abort(new DOMException('WikiTree deadline reached', 'TimeoutError'));
      return Promise.reject(init?.signal?.reason);
    }),
  );
  const timedOut = await runToolContract(matchProfilesTool, {
    record_id: 'bhi:78a37833-d731-ffe5-184c-f9f424826871',
  });
  expect(timedOut).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.Timeout,
        data: { reason: 'upstream_timeout', retryable: true },
      },
    },
  });
  expect(resultText(timedOut)).toContain('upstream_timeout');
  expect(timeoutSpy.mock.calls.filter(([ms]) => ms === 45_000)).toHaveLength(1);
  timeoutSpy.mockRestore();
});

it('rejects mirrored Swedish court and mirror index IDs locally as invalid_identifier with zero HTTP requests', async () => {
  const { requests } = stubFetchByHost(() => new Response(null, { status: 500 }));

  for (const recordId of [
    'se_medelstad_court:668002',
    'se_vastra_harad_court:1700-01-22_30',
    'SE_MEDELSTAD_COURT:668002',
    'se_medelstad_court:',
    'mn_deaths:12345',
  ]) {
    const result = await runToolContract(matchProfilesTool, { record_id: recordId });
    expect(result, recordId).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.InvalidParams,
          data: { reason: 'invalid_identifier', field: 'record_id' },
        },
      },
    });
  }

  expect(requests).toHaveLength(0);
});

it('rejects repeated RealName words and prefix bypasses on WikiTree candidates while keeping Eleanor (#159) and strips post-comma PersonNameLastName titles (#162)', async () => {
  const elmptRecord = {
    Person: [
      {
        '@pid': 'p-cornelia',
        PersonName: { PersonNameFirstName: 'Cornelia', PersonNameLastName: 'Carbentus' },
      },
      {
        '@pid': 'p-franklin',
        PersonName: { PersonNameFirstName: 'Franklin James', PersonNameLastName: 'Roosevelt' },
      },
      {
        '@pid': 'p-eleanor',
        PersonName: { PersonNameFirstName: 'Eleanor', PersonNameLastName: 'Roosevelt' },
      },
      {
        '@pid': 'p-elmpt',
        PersonName: {
          PersonNameFirstName: 'Anna Maria',
          PersonNamePrefixLastName: 'van',
          PersonNameLastName: 'Elmpt, Freule',
        },
      },
    ],
    Event: { '@eid': 'e1', EventType: 'Registratie', EventDate: { Year: '1900' } },
    RelationEP: [
      { PersonKeyRef: 'p-cornelia', EventKeyRef: 'e1', RelationType: 'Geregistreerde' },
      { PersonKeyRef: 'p-franklin', EventKeyRef: 'e1', RelationType: 'Geregistreerde' },
      { PersonKeyRef: 'p-eleanor', EventKeyRef: 'e1', RelationType: 'Geregistreerde' },
      { PersonKeyRef: 'p-elmpt', EventKeyRef: 'e1', RelationType: 'Geregistreerde' },
    ],
    Source: {},
  };

  const { requests } = stubFetchByHost((url) => {
    if (url.hostname === 'api.openarchieven.nl') return elmptRecord;
    if (url.hostname === 'api.wikitree.com' && url.searchParams.get('action') === 'searchPerson') {
      const first = url.searchParams.get('FirstName');
      const last = url.searchParams.get('LastName');
      if (first === 'Cornelia' && last === 'Carbentus') {
        return [
          {
            status: 0,
            start: 0,
            limit: 10,
            total: 1,
            matches: [
              {
                Id: 3432,
                Name: 'Carbentus-1',
                Privacy: 60,
                IsLiving: 0,
                FirstName: 'Anna Cornelia',
                RealName: 'Anna Cornelia',
                LastNameAtBirth: 'Carbentus',
                LastNameCurrent: 'van Gogh',
                DeathDate: '1907-04-29',
              },
            ],
          },
        ];
      }
      if (first === 'Franklin James' && last === 'Roosevelt') {
        return [
          {
            status: 0,
            start: 0,
            limit: 10,
            total: 1,
            matches: [
              {
                Id: 1,
                Name: 'Roosevelt-1',
                Privacy: 60,
                IsLiving: 0,
                FirstName: 'Franklin',
                MiddleName: 'Delano',
                RealName: 'Franklin',
                Nicknames: 'FDR',
                LastNameAtBirth: 'Roosevelt',
                DeathDate: '1945-04-12',
              },
            ],
          },
        ];
      }
      if (first === 'Eleanor' && last === 'Roosevelt') {
        return [
          {
            status: 0,
            start: 0,
            limit: 10,
            total: 1,
            matches: [
              {
                Id: 10,
                Name: 'Roosevelt-10',
                Privacy: 60,
                IsLiving: 0,
                FirstName: 'Anna',
                MiddleName: 'Eleanor',
                RealName: 'Eleanor',
                LastNameAtBirth: 'Roosevelt',
                DeathDate: '1962-11-07',
              },
            ],
          },
        ];
      }
      if (first === 'Anna Maria' && last === 'van Elmpt') {
        return [
          {
            status: 0,
            start: 0,
            limit: 10,
            total: 1,
            matches: [
              {
                Id: 500,
                Name: 'Van_Elmpt-1',
                Privacy: 60,
                IsLiving: 0,
                FirstName: 'Anna Maria',
                LastNameAtBirth: 'van Elmpt',
                DeathDate: '1920-01-01',
              },
            ],
          },
        ];
      }
      return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
    }
    return new Response(null, { status: 404 });
  });

  const result = await runToolContract(matchProfilesTool, { record_id: 'rhl:elmpt-preferred' });
  expectParity(result);
  const data = matchProfilesTool.output.parse(result.structuredContent);
  const byName = new Map((data.persons ?? []).map((p) => [p.name, p]));

  expect(byName.get('Cornelia Carbentus')?.candidates[0]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'name', status: 'conflicts', note: 'Given names differ.' }),
    ]),
  );
  expect(byName.get('Franklin James Roosevelt')?.candidates[0]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'name', status: 'conflicts', note: 'Given names differ.' }),
    ]),
  );
  expect(byName.get('Eleanor Roosevelt')?.candidates[0]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: 'name',
        status: 'agrees',
        note: expect.stringContaining('preferred'),
      }),
    ]),
  );
  expect(
    requests.some(
      (r) => r.hostname === 'api.wikitree.com' && r.searchParams.LastName === 'van Elmpt',
    ),
  ).toBe(true);
  expect(byName.get('Anna Maria van Elmpt, Freule')?.candidates[0]?.comparison).toEqual(
    expect.arrayContaining([expect.objectContaining({ field: 'name', status: 'agrees' })]),
  );
});
