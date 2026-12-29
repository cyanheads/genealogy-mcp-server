/** @fileoverview End-to-end contract tests for genealogy_match_records (#77). */
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { mirrorProvider } from '../../src/services/mirror/mirror-provider.js';
import { expectInvalid, expectParity, resultText } from './fixtures.js';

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

const vanGogh33Raw = {
  Id: 10130140,
  Name: 'Van_Gogh-33',
  Privacy: 60,
  IsLiving: 0,
  FirstName: 'Vincent Willem',
  RealName: 'Vincent Willem',
  MiddleName: '',
  LastNameAtBirth: 'van Gogh',
  LastNameCurrent: 'van Gogh',
  LastNameOther: '',
  Nicknames: '',
  Prefix: '',
  Suffix: '',
  BirthDate: '1853-03-30',
  DeathDate: '1890-07-29',
  BirthLocation: 'Zundert, Noord-Brabant, Nederland',
  DeathLocation: 'Auvers-sur-Oise, Seine-et-Oise, France',
  Gender: 'Male',
  DataStatus: { BirthDate: 'certain', DeathDate: 'certain', Father: '20', Mother: '20' },
  Father: 25793725,
  Mother: 3432,
  bio: 'Born in Zundert. Original record: https://www.wiewaswie.nl/nl/detail/7769728',
};

const vanGogh77Raw = {
  Id: 25793725,
  Name: 'Van_Gogh-77',
  Privacy: 60,
  IsLiving: 0,
  FirstName: 'Theodorus',
  RealName: 'Theodorus',
  MiddleName: '',
  LastNameAtBirth: 'van Gogh',
  LastNameCurrent: 'van Gogh',
  Prefix: 'ds.',
  BirthDate: '1822-02-08',
  DeathDate: '1885-03-26',
  BirthLocation: 'Benschop, Utrecht, Nederland',
  DeathLocation: 'Nuenen Gerwen en Nederwetten, Noord-Brabant, Nederland',
  Gender: 'Male',
  DataStatus: { BirthDate: 'certain', DeathDate: 'certain' },
  Father: 25793505,
  Mother: 11271274,
  bio: [
    '* Marriage: [https://www.openarch.nl/show.php?archive=hga&identifier=0919CF97-E4A2-4560-A9A8-348F5F222041&lang=en HGA]',
    '* Death: [https://www.openarch.nl/show.php?archive=bhi&identifier=c439fe54-a040-2aac-7560-727b1bde930e&lang=en&six=2 BHIC]',
    '* Modern: https://www.openarchieven.nl/hua:F3A63116-5C8A-42D0-954D-A74D4E4B81B9/en',
    '* Swedish: https://data.riksarkivet.se/register/HcyoChOvigzCJ4pE3KpC0',
  ].join('\n'),
};

const carbentus1Raw = {
  Id: 3432,
  Name: 'Carbentus-1',
  Privacy: 60,
  IsLiving: 0,
  FirstName: 'Anna Cornelia',
  RealName: 'Anna Cornelia',
  LastNameAtBirth: 'Carbentus',
  LastNameCurrent: 'van Gogh',
  BirthDate: '1819-09-10',
  DeathDate: '1907-04-29',
  BirthLocation: 'Den Haag, Zuid-Holland, Nederland',
  DeathLocation: 'Leiden, Zuid-Holland, Nederland',
  Gender: 'Female',
  DataStatus: { BirthDate: 'certain', DeathDate: 'certain' },
};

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
      Archive: '50',
      RegistryNumber: '9509',
      DocumentNumber: '29',
    },
    SourceAvailableScans: {
      Scan: {
        Uri: 'https://images.memorix.nl/bhic/thumb/640x480/fab8c4f9-fa6f-cc20-c345-f5e21c1642d3.jpg',
      },
    },
  },
};

const wbaVincentBirth = {
  Person: [
    {
      '@pid': 'Person:wba-father',
      PersonName: {
        PersonNameFirstName: 'Theodorus',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
    },
    {
      '@pid': 'Person:wba-child',
      PersonName: {
        PersonNameFirstName: 'Vincent Willem',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
      BirthDate: { Year: '1853', Month: '3', Day: '30' },
      BirthPlace: { Place: 'Zundert' },
    },
    {
      '@pid': 'Person:wba-mother',
      PersonName: { PersonNameFirstName: 'Anna Cornelia', PersonNameLastName: 'Carbentus' },
    },
  ],
  Event: {
    '@eid': 'Event1',
    EventType: 'Geboorte',
    EventDate: { Year: '1853', Month: '3', Day: '30' },
    EventPlace: { Place: 'Zundert' },
  },
  RelationEP: [
    { PersonKeyRef: 'Person:wba-father', EventKeyRef: 'Event1', RelationType: 'Vader' },
    { PersonKeyRef: 'Person:wba-child', EventKeyRef: 'Event1', RelationType: 'Kind' },
    { PersonKeyRef: 'Person:wba-mother', EventKeyRef: 'Event1', RelationType: 'Moeder' },
  ],
  Source: {
    SourcePlace: { Place: 'Zundert' },
    SourceType: 'BS Geboorte',
    SourceReference: {
      InstitutionName: 'West Brabants Archief',
      Archive: 'raw - 1351',
      RegistryNumber: '2221',
      DocumentNumber: '29',
    },
  },
};

const bhiCornelisBirth = {
  Person: [
    {
      '@pid': 'Person:c-child',
      PersonName: {
        PersonNameFirstName: 'Cornelis Vincent',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
      BirthDate: { Year: '1867', Month: '5', Day: '17' },
    },
    {
      '@pid': 'Person:c-father',
      PersonName: {
        PersonNameFirstName: 'Theodorus',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
    },
    {
      '@pid': 'Person:c-mother',
      PersonName: { PersonNameFirstName: 'Anna Cornelia', PersonNameLastName: 'Carbentus' },
    },
  ],
  Event: {
    '@eid': 'Event1',
    EventType: 'Geboorte',
    EventDate: { Year: '1867', Month: '5', Day: '17' },
    EventPlace: { Place: 'Zundert' },
  },
  RelationEP: [
    { PersonKeyRef: 'Person:c-child', EventKeyRef: 'Event1', RelationType: 'Kind' },
    { PersonKeyRef: 'Person:c-father', EventKeyRef: 'Event1', RelationType: 'Vader' },
    { PersonKeyRef: 'Person:c-mother', EventKeyRef: 'Event1', RelationType: 'Moeder' },
  ],
  Source: {
    SourcePlace: { Place: 'Zundert' },
    SourceType: 'BS Geboorte',
    SourceReference: {
      InstitutionName: 'Brabants Historisch Informatie Centrum',
      DocumentNumber: '42',
    },
  },
};

const hgaParentsMarriage = {
  Person: [
    {
      '@pid': 'Person:groom',
      PersonName: {
        PersonNameFirstName: 'Theodorus',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
      Age: { PersonAgeLiteral: '29 jaar' },
    },
    {
      '@pid': 'Person:bride',
      PersonName: { PersonNameFirstName: 'Anna Cornelia', PersonNameLastName: 'Carbentus' },
      Age: { PersonAgeLiteral: '31 jaar' },
    },
    {
      '@pid': 'Person:gf',
      PersonName: {
        PersonNameFirstName: 'Vincent',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Gogh',
      },
    },
  ],
  Event: {
    '@eid': 'Event1',
    EventType: 'Huwelijk',
    EventDate: { Year: '1851', Month: '5', Day: '21' },
    EventPlace: { Place: "'s-Gravenhage" },
  },
  RelationEP: [
    { PersonKeyRef: 'Person:groom', EventKeyRef: 'Event1', RelationType: 'Bruidegom' },
    { PersonKeyRef: 'Person:bride', EventKeyRef: 'Event1', RelationType: 'Bruid' },
    { PersonKeyRef: 'Person:gf', EventKeyRef: 'Event1', RelationType: 'Vader van de bruidegom' },
  ],
  Source: {
    SourcePlace: { Place: "'s-Gravenhage" },
    SourceType: 'BS Huwelijk',
    SourceReference: { InstitutionName: 'Haags Gemeentearchief', DocumentNumber: '273' },
  },
};

it('exposes a flat input root without anyOf/oneOf/allOf and excludes wikitree from sources', () => {
  const schema = z.toJSONSchema(matchRecordsTool.input) as Record<string, unknown>;
  expect(schema.type).toBe('object');
  expect(schema).not.toHaveProperty('anyOf');
  expect(schema).not.toHaveProperty('oneOf');
  expect(schema).not.toHaveProperty('allOf');
  const props = schema.properties as Record<string, { items?: { enum?: string[] } }>;
  expect(props.sources?.items?.enum).not.toContain('wikitree');
  expect(props.sources?.items?.enum).toContain('openarchieven');
});

it('matches Van_Gogh-33 birth via SourcePlace, groups bhi + wba keeping bhi scan, and marks already_cited false', async () => {
  const { requests } = stubFetchByHost((url) => {
    if (url.origin === 'https://api.wikitree.com') {
      const action = url.searchParams.get('action');
      if (action === 'getPeople') {
        const keys = (url.searchParams.get('keys') ?? '').split(',');
        if (keys.includes('Van_Gogh-33')) {
          return [
            {
              status: '',
              resultByKey: { 'Van_Gogh-33': { Id: 10130140 } },
              people: { '10130140': vanGogh33Raw },
            },
          ];
        }
        return [
          {
            status: '',
            resultByKey: Object.fromEntries(keys.map((k) => [k, { Id: Number(k) }])),
            people: { '25793725': vanGogh77Raw, '3432': carbentus1Raw },
          },
        ];
      }
      if (action === 'getRelatives') {
        return [
          {
            status: 0,
            items: [
              {
                person: {
                  ...vanGogh33Raw,
                  IsRedirect: 0,
                  Parents: { '25793725': vanGogh77Raw, '3432': carbentus1Raw },
                  Siblings: [],
                  Spouses: [],
                  Children: [],
                },
              },
            ],
          },
        ];
      }
    }
    if (url.origin === 'https://api.openarchieven.nl') {
      if (url.pathname === '/1.1/records/search.json') {
        return {
          response: {
            number_found: 5,
            docs: [
              {
                pid: 'Person:c-child',
                archive_code: 'bhi',
                identifier: '61d322d8-e1b7-b2dd-ff71-8d7c47ae1d6c',
                archive_org: 'Brabants Historisch Informatie Centrum',
                personname: 'Cornelis Vincent van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1867, month: 5, day: 17 },
                eventplace: ['Zundert'],
                sourcetype: 'BS Geboorte',
              },
              {
                pid: 'Person:child',
                archive_code: 'bhi',
                identifier: '78a37833-d731-ffe5-184c-f9f424826871',
                archive_org: 'Brabants Historisch Informatie Centrum',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1853, month: 3, day: 30 },
                eventplace: ['Zundert'],
                sourcetype: 'BS Geboorte',
              },
              {
                pid: 'Person:wba-child',
                archive_code: 'wba',
                identifier: '8759da72-f8d9-11df-a690-cd95c1e286e2',
                archive_org: 'West Brabants Archief',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1853, month: 3, day: 30 },
                eventplace: ['Zundert'],
                sourcetype: 'BS Geboorte',
              },
              {
                pid: 'Person:gf',
                archive_code: 'hga',
                identifier: '0919CF97-E4A2-4560-A9A8-348F5F222041',
                archive_org: 'Haags Gemeentearchief',
                personname: 'Vincent van Gogh',
                relationtype: 'Vader van de bruidegom',
                eventtype: 'Huwelijk',
                eventdate: { year: 1851, month: 5, day: 21 },
                eventplace: ["'s-Gravenhage"],
                sourcetype: 'BS Huwelijk',
              },
            ],
          },
        };
      }
      if (url.pathname === '/1.1/records/show.json') {
        const archive = url.searchParams.get('archive');
        const id = url.searchParams.get('identifier');
        if (archive === 'bhi' && id === '78a37833-d731-ffe5-184c-f9f424826871')
          return bhiVincentBirth;
        if (archive === 'wba' && id === '8759da72-f8d9-11df-a690-cd95c1e286e2')
          return wbaVincentBirth;
        if (archive === 'bhi' && id === '61d322d8-e1b7-b2dd-ff71-8d7c47ae1d6c')
          return bhiCornelisBirth;
        if (archive === 'hga' && id === '0919CF97-E4A2-4560-A9A8-348F5F222041')
          return hgaParentsMarriage;
      }
    }
    return new Response(null, { status: 404 });
  });

  const result = await runToolContract(matchRecordsTool, { id: 'Van_Gogh-33', country: 'NL' });
  expectParity(result);
  const data = matchRecordsTool.output.parse(result.structuredContent);

  expect(data.found).toBe(true);
  expect(data.subject?.wikitree_id).toBe('Van_Gogh-33');
  expect(data.ordering).toContain('fewest conflicting');
  expect(resultText(result)).not.toMatch(/\bscore\b|\bconfidence\b|%/iu);

  // Top match is the grouped 1853 birth certificate with bhi primary (retaining scan_url) + wba copy.
  const top = data.matches?.[0];
  expect(top).toBeDefined();
  expect(top?.record_id).toBe('bhi:78a37833-d731-ffe5-184c-f9f424826871');
  expect(top?.scan_url).toBe(
    'https://images.memorix.nl/bhic/thumb/640x480/fab8c4f9-fa6f-cc20-c345-f5e21c1642d3.jpg',
  );
  expect(top?.already_cited).toBe(false);
  expect(top?.conflicts_count).toBe(0);
  expect(top?.agrees_count).toBe(5);
  expect(top?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'name', status: 'agrees' }),
      expect.objectContaining({ field: 'birth_date', status: 'agrees' }),
      expect.objectContaining({
        field: 'birth_place',
        status: 'agrees',
        record: 'Zundert',
        note: expect.stringContaining('SourcePlace'),
      }),
      expect.objectContaining({ field: 'father', status: 'agrees' }),
      expect.objectContaining({ field: 'mother', status: 'agrees' }),
    ]),
  );
  expect(top?.duplicate_records).toHaveLength(2);
  expect(top?.duplicate_records?.map((d) => d.record_id)).toEqual([
    'bhi:78a37833-d731-ffe5-184c-f9f424826871',
    'wba:8759da72-f8d9-11df-a690-cd95c1e286e2',
  ]);

  // 1851 marriage (lifespan conflict) and 1867 brother birth (name + birth_date conflict) rank lower.
  expect(data.matches?.slice(1).every((m) => m.conflicts_count > 0)).toBe(true);

  // Relative-paired A & B searches ran for both father and mother, and records/show never re-fetched an ID.
  const oaSearches = requests
    .filter((r) => r.pathname === '/1.1/records/search.json')
    .map((r) => r.searchParams.name);
  expect(oaSearches).toEqual(
    expect.arrayContaining([
      'Vincent Willem van Gogh 1851-1892',
      'Vincent van Gogh & Theodorus van Gogh 1851-1892',
      'Vincent van Gogh & Anna Carbentus 1851-1892',
    ]),
  );
  const showIds = requests
    .filter((r) => r.pathname === '/1.1/records/show.json')
    .map((r) => `${r.searchParams.archive}:${r.searchParams.identifier}`);
  expect(new Set(showIds).size).toBe(showIds.length);
  expect(showIds.length).toBeLessThanOrEqual(10);

  const oaAccounting = data.sources?.find((s) => s.source === 'openarchieven');
  expect(oaAccounting).toMatchObject({ status: 'ok', compared: 4, matched: 3 });
});

it('detects legacy openarch.nl/show.php, modern openarchieven.nl, and Riksarkivet URLs as already_cited: true', async () => {
  stubFetchByHost((url) => {
    if (url.origin === 'https://api.wikitree.com') {
      const action = url.searchParams.get('action');
      if (action === 'getPeople') {
        return [
          {
            status: '',
            resultByKey: {
              'Van_Gogh-77': { Id: 25793725 },
              '25793505': { Id: 25793505 },
              '11271274': { Id: 11271274 },
            },
            people: { '25793725': vanGogh77Raw },
          },
        ];
      }
      if (action === 'getRelatives') {
        return [
          {
            status: 0,
            items: [
              {
                person: {
                  ...vanGogh77Raw,
                  IsRedirect: 0,
                  Parents: [],
                  Siblings: [],
                  Spouses: { '3432': carbentus1Raw },
                  Children: [],
                },
              },
            ],
          },
        ];
      }
    }
    if (url.origin === 'https://api.openarchieven.nl') {
      if (url.pathname === '/1.1/records/search.json') {
        return {
          response: {
            number_found: 2,
            docs: [
              {
                archive_code: 'hga',
                identifier: '0919CF97-E4A2-4560-A9A8-348F5F222041',
                archive_org: 'Haags Gemeentearchief',
                personname: 'Theodorus van Gogh',
                relationtype: 'Bruidegom',
                eventtype: 'Huwelijk',
                eventdate: { year: 1851, month: 5, day: 21 },
                eventplace: ["'s-Gravenhage"],
              },
              {
                archive_code: 'hua',
                identifier: 'F3A63116-5C8A-42D0-954D-A74D4E4B81B9',
                archive_org: 'Het Utrechts Archief',
                personname: 'Theodorus van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1822, month: 2, day: 8 },
                eventplace: ['Benschop'],
              },
            ],
          },
        };
      }
      if (url.pathname === '/1.1/records/show.json') {
        if (url.searchParams.get('archive') === 'hga') return hgaParentsMarriage;
        return {
          Person: [
            {
              '@pid': 'p1',
              PersonName: {
                PersonNameFirstName: 'Theodorus',
                PersonNamePrefixLastName: 'van',
                PersonNameLastName: 'Gogh',
              },
              BirthDate: { Year: '1822', Month: '2', Day: '8' },
            },
          ],
          Event: {
            '@eid': 'e1',
            EventType: 'Geboorte',
            EventDate: { Year: '1822', Month: '2', Day: '8' },
            EventPlace: { Place: 'Benschop' },
          },
          RelationEP: [{ PersonKeyRef: 'p1', EventKeyRef: 'e1', RelationType: 'Kind' }],
          Source: { SourceReference: { InstitutionName: 'Het Utrechts Archief' } },
        };
      }
    }
    if (url.origin === 'https://data.riksarkivet.se') {
      return {
        totalHits: 1,
        items: [
          {
            id: 'HcyoChOvigzCJ4pE3KpC0',
            metadata: {
              childsName: 'Theodorus',
              fathersName: 'van Gogh, Vincent',
              date: '1822-02-08',
              parish: 'Bara',
            },
            _links: {},
          },
        ],
      };
    }
    return new Response(null, { status: 404 });
  });

  const result = await runToolContract(matchRecordsTool, {
    id: 'Van_Gogh-77',
    sources: ['openarchieven', 'se_births'],
  });
  expectParity(result);
  const data = matchRecordsTool.output.parse(result.structuredContent);

  const byId = new Map((data.matches ?? []).map((m) => [m.record_id, m]));
  expect(byId.get('hga:0919CF97-E4A2-4560-A9A8-348F5F222041')?.already_cited).toBe(true);
  expect(byId.get('hua:F3A63116-5C8A-42D0-954D-A74D4E4B81B9')?.already_cited).toBe(true);
  expect(byId.get('riksarkivet:HcyoChOvigzCJ4pE3KpC0')?.already_cited).toBe(true);
});

it('runs person mode with zero WikiTree calls, omits already_cited, and surfaces adds', async () => {
  const { requests } = stubFetchByHost((url) => {
    if (url.origin === 'https://api.openarchieven.nl') {
      if (url.pathname === '/1.1/records/search.json') {
        return {
          response: {
            number_found: 1,
            docs: [
              {
                archive_code: 'bhi',
                identifier: '78a37833-d731-ffe5-184c-f9f424826871',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1853, month: 3, day: 30 },
              },
            ],
          },
        };
      }
      if (url.pathname === '/1.1/records/show.json') return bhiVincentBirth;
    }
    return new Response(null, { status: 404 });
  });

  const result = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'Vincent Willem',
      middle_name: '',
      last_name: 'van Gogh',
      birth_date: '1853',
      death_place: '   ',
    },
    sources: ['openarchieven'],
  });
  expectParity(result);
  const data = matchRecordsTool.output.parse(result.structuredContent);

  expect(requests.some((r) => r.hostname === 'api.wikitree.com')).toBe(false);
  expect(data.matches).toHaveLength(1);
  expect(data.matches?.[0]).not.toHaveProperty('already_cited');
  expect(data.matches?.[0]?.adds).toEqual(
    expect.arrayContaining([
      { field: 'birth_place', value: 'Zundert' },
      { field: 'father', value: 'Theodorus van Gogh' },
      { field: 'mother', value: 'Anna Cornelia Carbentus' },
    ]),
  );
});

it('rejects missing subject, simultaneous id and person, unnamed person, reversed dates, and conflicting filters', async () => {
  const { requests } = stubFetchByHost(() => new Response(null, { status: 404 }));

  const neither = await runToolContract(matchRecordsTool, {});
  expectInvalid(neither, 'Provide either a WikiTree id', 'subject_required');

  const blankPerson = await runToolContract(matchRecordsTool, {
    person: { first_name: '', last_name: '  ' },
  });
  expectInvalid(blankPerson, 'Provide either a WikiTree id', 'subject_required');

  const both = await runToolContract(matchRecordsTool, {
    id: 'Van_Gogh-33',
    person: { first_name: 'Vincent', last_name: 'van Gogh' },
  });
  expectInvalid(both, 'not both', 'conflicting_subject');

  const noName = await runToolContract(matchRecordsTool, {
    person: { birth_date: '1853' },
  });
  expectInvalid(noName, 'given name or surname', 'name_required');

  const reversed = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'Vincent',
      last_name: 'van Gogh',
      birth_date: '1890',
      death_date: '1853',
    },
  });
  expectInvalid(reversed, 'birth_date must be no later than death_date', 'reversed_years');

  const conflict = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Anna', last_name: 'Carbentus' },
    country: 'NL',
    sources: ['se_births'],
  });
  expectInvalid(conflict, 'conflict', 'conflicting_filters');

  const kindConflict = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Anna', last_name: 'Carbentus' },
    kinds: ['marriage'],
    sources: ['se_births'],
  });
  expectInvalid(kindConflict, 'conflict', 'conflicting_filters');

  expect(requests).toHaveLength(0);
});

it('uses birth_surname only on birth indexes and caps distinct surnames at three on other indexes', async () => {
  const { requests } = stubFetchByHost((url) => {
    if (url.origin === 'https://data.riksarkivet.se') {
      return { totalHits: 0, items: [] };
    }
    return new Response(null, { status: 404 });
  });

  const result = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'Anna',
      birth_surname: 'Carbentus',
      last_name: 'van Gogh',
      other_surnames: ['Vrijdag', 'IgnoredFourth'],
      birth_date: '1819-09-10',
      death_date: '1907-04-29',
    },
    sources: ['se_births', 'se_marriages'],
  });
  expectParity(result);
  const data = matchRecordsTool.output.parse(result.structuredContent);
  expect(data.subject?.surnames_searched).toEqual(['Carbentus', 'van Gogh', 'Vrijdag']);
  expect(data.subject?.birth_surname).toBe('Carbentus');

  const birthCalls = requests.filter((r) => r.pathname.includes('birthrecords'));
  expect(birthCalls).toHaveLength(1);
  expect(birthCalls[0]?.searchParams.fathers_name).toBe('carbentus');

  const marriageCalls = requests.filter((r) => r.pathname.includes('marriagerecords'));
  const searchedNames = marriageCalls
    .map((r) => (r.searchParams.grooms_name ?? r.searchParams.brides_name ?? '').toLowerCase())
    .filter(Boolean);
  expect(searchedNames.some((n) => n.includes('carbentus'))).toBe(true);
  expect(searchedNames.some((n) => n.includes('van gogh'))).toBe(true);
  expect(searchedNames.some((n) => n.includes('vrijdag'))).toBe(true);
  expect(searchedNames.some((n) => n.includes('ignoredfourth'))).toBe(false);
});

it('never merges cross-archive records with differing document_number, year-only dates, or same-archive deeds', async () => {
  const wbaDifferentDoc = {
    ...wbaVincentBirth,
    Source: {
      ...wbaVincentBirth.Source,
      SourceReference: { ...wbaVincentBirth.Source.SourceReference, DocumentNumber: '30' },
    },
  };
  const bhiYearOnly = {
    ...bhiVincentBirth,
    Event: { '@eid': 'Event1', EventType: 'Registratie', EventDate: { Year: '1880' } },
    Source: {
      SourcePlace: { Place: 'Nuenen' },
      SourceReference: { InstitutionName: 'BHIC', DocumentNumber: '1' },
    },
  };
  const rheYearOnly = {
    ...bhiYearOnly,
    Source: {
      SourcePlace: { Place: 'Nuenen' },
      SourceReference: { InstitutionName: 'RHC Eindhoven', DocumentNumber: '1' },
    },
  };
  const brdDeed1 = {
    Person: [
      {
        '@pid': 'p1',
        PersonName: {
          PersonNameFirstName: 'Vincent Willem',
          PersonNamePrefixLastName: 'van',
          PersonNameLastName: 'Gogh',
        },
      },
    ],
    Event: {
      '@eid': 'e1',
      EventType: 'Notariële inschrijving',
      EventDate: { Year: '1874', Month: '6', Day: '13' },
      EventPlace: { Place: 'Breda' },
    },
    RelationEP: [{ PersonKeyRef: 'p1', EventKeyRef: 'e1', RelationType: 'Geregistreerde' }],
    Source: { SourceReference: { InstitutionName: 'Stadsarchief Breda' } },
  };

  stubFetchByHost((url) => {
    if (url.origin === 'https://api.openarchieven.nl') {
      if (url.pathname === '/1.1/records/search.json') {
        return {
          response: {
            number_found: 6,
            docs: [
              {
                archive_code: 'bhi',
                identifier: 'doc29',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1853, month: 3, day: 30 },
              },
              {
                archive_code: 'wba',
                identifier: 'doc30',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1853, month: 3, day: 30 },
              },
              {
                archive_code: 'bhi',
                identifier: 'yearonly1',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Geregistreerde',
                eventtype: 'Registratie',
                eventdate: { year: 1880 },
              },
              {
                archive_code: 'rhe',
                identifier: 'yearonly2',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Geregistreerde',
                eventtype: 'Registratie',
                eventdate: { year: 1880 },
              },
              {
                archive_code: 'brd',
                identifier: 'deed-a',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Geregistreerde',
                eventtype: 'Notariële inschrijving',
                eventdate: { year: 1874, month: 6, day: 13 },
              },
              {
                archive_code: 'brd',
                identifier: 'deed-b',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Geregistreerde',
                eventtype: 'Notariële inschrijving',
                eventdate: { year: 1874, month: 6, day: 13 },
              },
            ],
          },
        };
      }
      if (url.pathname === '/1.1/records/show.json') {
        const id = url.searchParams.get('identifier');
        if (id === 'doc29') return bhiVincentBirth;
        if (id === 'doc30') return wbaDifferentDoc;
        if (id === 'yearonly1') return bhiYearOnly;
        if (id === 'yearonly2') return rheYearOnly;
        if (id === 'deed-a' || id === 'deed-b') return brdDeed1;
      }
    }
    return new Response(null, { status: 404 });
  });

  const result = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Vincent Willem', last_name: 'van Gogh', birth_date: '1853-03-30' },
    sources: ['openarchieven'],
  });
  expectParity(result);
  const data = matchRecordsTool.output.parse(result.structuredContent);

  expect(data.matches).toHaveLength(6);
  expect(data.matches?.every((m) => m.duplicate_records === undefined)).toBe(true);
});

it('withholds living WikiTree profiles identically to missing ones and applies historical privacy cutoffs in person mode', async () => {
  const { requests } = stubFetchByHost((url) => {
    if (url.origin === 'https://api.wikitree.com') {
      const action = url.searchParams.get('action');
      if (action === 'getPeople') {
        const keys = url.searchParams.get('keys') ?? '';
        if (keys === 'Living-1') {
          return [
            {
              status: '',
              resultByKey: { 'Living-1': { Id: 999 } },
              people: {
                '999': { Id: 999, Name: 'Living-1', Privacy: 20, IsLiving: 1, FirstName: 'Living' },
              },
            },
          ];
        }
        return [
          {
            status: '',
            resultByKey: { 'Missing-1': { status: 'Profile not found' } },
            people: [],
          },
        ];
      }
      if (action === 'getRelatives') {
        const keys = url.searchParams.get('keys') ?? '';
        return [
          {
            status: 0,
            items:
              keys === 'Living-1'
                ? [{ person: { Id: 999, Name: 'Living-1', Privacy: 20, IsLiving: 1 } }]
                : [],
          },
        ];
      }
    }
    return new Response(null, { status: 404 });
  });

  const living = await runToolContract(matchRecordsTool, {
    id: 'Living-1',
    sources: ['openarchieven'],
  });
  const missing = await runToolContract(matchRecordsTool, {
    id: 'Missing-1',
    sources: ['openarchieven'],
  });
  expectParity(living);
  expectParity(missing);
  expect(living.structuredContent).toEqual(missing.structuredContent);
  expect(matchRecordsTool.output.parse(living.structuredContent)).toMatchObject({ found: false });
  expect(requests.some((r) => r.hostname === 'api.openarchieven.nl')).toBe(false);

  // Person mode enforces historical privacy cutoffs (ct_marriages covers 1897-2001; 1934 birth -> marriage >= 1944 > 1941 cutoff).
  const recent = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Anna', last_name: 'Andersson', birth_date: '1934-05-01' },
    sources: ['ct_marriages', 'se_births'],
  });
  expectParity(recent);
  const recentData = matchRecordsTool.output.parse(recent.structuredContent);
  expect(recentData.matches).toEqual([]);
  expect(recentData.sources).toEqual([
    {
      source: 'ct_marriages',
      status: 'skipped',
      reason: 'years_outside_privacy',
      compared: 0,
      matched: 0,
    },
    {
      source: 'se_births',
      status: 'skipped',
      reason: 'years_outside_coverage',
      compared: 0,
      matched: 0,
    },
  ]);
});

it('degrades failing sources independently, clamps over-cap limits, handles sparse payloads, and reports truncation', async () => {
  const sparseOpenArchives = {
    Person: [
      { '@pid': 'p1', PersonName: { PersonNameFirstName: 'Ada', PersonNameLastName: 'Sparse' } },
    ],
    Event: { '@eid': 'e1', EventType: 'Registratie' },
    RelationEP: [{ PersonKeyRef: 'p1', EventKeyRef: 'e1', RelationType: 'Geregistreerde' }],
    Source: {},
  };

  stubFetchByHost((url) => {
    if (url.origin === 'https://api.openarchieven.nl') {
      if (url.pathname === '/1.1/records/search.json') {
        return {
          response: {
            number_found: 2,
            docs: [
              {
                archive_code: 'bhi',
                identifier: 'sparse-1',
                personname: 'Ada Sparse',
                relationtype: 'Geregistreerde',
                eventtype: 'Registratie',
              },
              {
                archive_code: 'wba',
                identifier: 'sparse-2',
                personname: 'Ada Sparse',
                relationtype: 'Geregistreerde',
                eventtype: 'Registratie',
              },
            ],
          },
        };
      }
      if (url.pathname === '/1.1/records/show.json') return sparseOpenArchives;
    }
    if (url.origin === 'https://data.riksarkivet.se') {
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 404 });
  });

  const degraded = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Ada', last_name: 'Sparse', birth_date: '1850' },
    sources: ['openarchieven', 'se_births'],
    limit: 1,
  });
  expectParity(degraded);
  const data = matchRecordsTool.output.parse(degraded.structuredContent);
  expect(data.truncated).toBe(true);
  expect(data.matches).toHaveLength(1);
  expect(data.matches?.[0]?.event_place).toBeUndefined();
  expect(data.matches?.[0]?.event_date).toBeUndefined();
  expect(data.sources).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ source: 'openarchieven', status: 'ok', compared: 2, matched: 1 }),
      expect.objectContaining({
        source: 'se_births',
        status: 'unavailable',
        reason: 'upstream_unavailable',
        compared: 0,
        matched: 0,
      }),
    ]),
  );

  // Over-cap limit clamps at 100 with a notice.
  const overCap = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Ada', last_name: 'Sparse', birth_date: '1850' },
    sources: ['openarchieven'],
    limit: 250,
  });
  expectParity(overCap);
  const overCapData = matchRecordsTool.output.parse(overCap.structuredContent);
  expect(overCapData.truncated).toBe(false);
  expect(overCapData.notices?.join(' ')).toContain('100');
});

it('propagates caller cancellation as RequestCancelled and types overall deadline expiry as upstream_timeout', async () => {
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeoutSpy = vi
    .spyOn(AbortSignal, 'timeout')
    .mockImplementation((ms) => (ms === 55_000 ? deadline.signal : originalTimeout(ms)));

  vi.stubGlobal(
    'fetch',
    vi.fn((_input: string | URL, init?: RequestInit) => {
      deadline.abort(new DOMException('Match records deadline reached', 'TimeoutError'));
      return Promise.reject(init?.signal?.reason);
    }),
  );

  const timedOut = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Ada', last_name: 'Timeout' },
    sources: ['openarchieven'],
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
  expect(timeoutSpy.mock.calls.filter(([ms]) => ms === 55_000)).toHaveLength(1);
  timeoutSpy.mockRestore();

  const caller = new AbortController();
  vi.stubGlobal(
    'fetch',
    vi.fn((_input: string | URL, init?: RequestInit) => {
      caller.abort(new DOMException('Caller cancelled', 'AbortError'));
      return Promise.reject(init?.signal?.reason);
    }),
  );
  const cancelled = await runToolContract(
    matchRecordsTool,
    { person: { first_name: 'Ada', last_name: 'Test' }, sources: ['openarchieven'] },
    { context: { signal: caller.signal } },
  );
  expect(cancelled).toMatchObject({
    isError: true,
    structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
  });
  expect(resultText(cancelled)).not.toContain('upstream_timeout');
});

it('degrades optional Open Archives records/show 403, 422, and error_code 1 cleanly while propagating caller abort', async () => {
  const showResponses: Array<() => Response | Record<string, unknown>> = [
    () => new Response('Forbidden', { status: 403 }),
    () => new Response('Unprocessable Entity', { status: 422 }),
    () => ({ error_code: 1, error_description: 'Unknown archive' }),
  ];

  for (const [idx, makeReply] of showResponses.entries()) {
    stubFetchByHost((url) => {
      if (url.origin === 'https://api.openarchieven.nl') {
        if (url.pathname === '/1.1/records/search.json') {
          return {
            response: {
              number_found: 1,
              docs: [
                {
                  archive_code: 'bhi',
                  identifier: `show-fault-${idx}`,
                  archive_org: 'BHIC',
                  personname: 'Vincent Willem van Gogh',
                  relationtype: 'Kind',
                  eventtype: 'Geboorte',
                  eventdate: { year: 1853, month: 3, day: 30 },
                  eventplace: ['Zundert'],
                },
              ],
            },
          };
        }
        if (url.pathname === '/1.1/records/show.json') {
          return makeReply();
        }
      }
      return new Response(null, { status: 404 });
    });

    const result = await runToolContract(matchRecordsTool, {
      person: {
        first_name: 'Vincent Willem',
        last_name: 'van Gogh',
        birth_date: '1853-03-30',
        birth_place: 'Zundert',
      },
      sources: ['openarchieven'],
    });
    expectParity(result);
    const data = matchRecordsTool.output.parse(result.structuredContent);
    expect(data.found).toBe(true);
    expect(data.matches).toHaveLength(1);
    expect(data.matches?.[0]?.record_id).toBe(`bhi:show-fault-${idx}`);
    const oa = data.sources?.find((s) => s.source === 'openarchieven');
    expect(oa?.status).toBe('ok');
    expect(oa?.notices).toEqual(
      expect.arrayContaining([expect.stringContaining('fell back to search-row data')]),
    );
  }

  // Caller abort during optional records/show MUST still propagate as RequestCancelled.
  const caller = new AbortController();
  stubFetchByHost((url) => {
    if (url.origin === 'https://api.openarchieven.nl') {
      if (url.pathname === '/1.1/records/search.json') {
        return {
          response: {
            number_found: 1,
            docs: [
              {
                archive_code: 'bhi',
                identifier: 'show-abort',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1853, month: 3, day: 30 },
              },
            ],
          },
        };
      }
      if (url.pathname === '/1.1/records/show.json') {
        const reason = new DOMException('Caller cancelled', 'AbortError');
        caller.abort(reason);
        return Promise.reject(reason);
      }
    }
    return new Response(null, { status: 404 });
  });
  const aborted = await runToolContract(
    matchRecordsTool,
    {
      person: { first_name: 'Vincent Willem', last_name: 'van Gogh', birth_date: '1853-03-30' },
      sources: ['openarchieven'],
    },
    { context: { signal: caller.signal } },
  );
  expect(aborted).toMatchObject({
    isError: true,
    structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
  });
});

it('compares emitted index roles, structured/US birth_date fields, and index relatives accurately across live and mirror sources', async () => {
  stubFetchByHost((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    // ct_deaths (decedent): one matching row (1920-05-01 Hartford) and one conflicting row (1922-08-14 New Haven).
    if (url.hostname === 'data.ct.gov' && url.pathname === '/resource/psf6-3vsu.json') {
      if (url.searchParams.get('$select') === 'count(*) as matches') return [{ matches: '2' }];
      return [
        { firstname: 'John', lastname: 'Smith', date: '1920-05-01', city: 'Hartford' },
        { firstname: 'John', lastname: 'Smith', date: '1922-08-14', city: 'New Haven' },
      ];
    }
    // nyc_births (registered person): birth date & place.
    if (url.hostname === 'data.cityofnewyork.us' && url.pathname === '/resource/5gq7-rgmv.json') {
      if (url.searchParams.get('$select') === 'count(*) as matches') return [{ matches: '1' }];
      return [
        {
          first_name: 'John',
          last_name: 'Smith',
          year: '1888',
          month: '4',
          day: '12',
          county: 'Kings',
        },
      ];
    }
    // nyc_deaths (registered person): death date & place.
    if (url.hostname === 'data.cityofnewyork.us' && url.pathname === '/resource/797j-9xvg.json') {
      if (url.searchParams.get('$select') === 'count(*) as matches') return [{ matches: '1' }];
      return [
        {
          first_name: 'John',
          last_name: 'Smith',
          year: '1920',
          month: '3',
          day: '10',
          county: 'Kings',
        },
      ];
    }
    // va_gravesites (decedent + d_birth_date MM/DD/YYYY + d_death_date + family veteran).
    if (url.hostname === 'data.va.gov' && url.pathname === '/resource/3u66-fxug.json') {
      if (url.searchParams.get('$where')?.includes("relationship = 'Veteran (Self)'")) {
        return [
          {
            cem_name: 'FLORIDA NATIONAL CEMETERY',
            section_id: '311',
            site_num: '193',
            d_first_name: 'Frank',
            d_last_name: 'Olson',
            d_death_date: '11/13/2006',
          },
          {
            cem_name: 'FORT DONELSON',
            section_id: 'A',
            site_num: '1',
            d_first_name: 'Hubert',
            d_last_name: 'Olson',
            d_death_date: '04/01/1980',
          },
        ];
      }
      if (url.searchParams.get('$select') === 'count(*) as matches') return [{ matches: '2' }];
      return [
        {
          decedent_id: '1',
          d_first_name: 'Ruth',
          d_last_name: 'Olson',
          d_birth_date: '02/14/1937',
          d_death_date: '07/04/1995',
          cem_name: 'FLORIDA NATIONAL CEMETERY',
          section_id: '311',
          site_num: '193',
          city: 'BUSHNELL',
          state: 'FL',
          relationship: 'Wife',
          v_first_name: 'Frank',
          v_last_name: 'Olson',
        },
        {
          decedent_id: '2',
          d_first_name: 'Ruth',
          d_last_name: 'Olson',
          d_birth_date: '02/14/1937',
          d_death_date: '07/04/1995',
          cem_name: 'FORT DONELSON',
          section_id: 'A',
          site_num: '1',
          city: 'DOVER',
          state: 'TN',
          relationship: 'Daughter',
          v_first_name: 'Hubert',
          v_last_name: 'Olson',
        },
      ];
    }
    // ns_marriages (curly-apostrophe groom’s father / bride’s father must never conflate).
    if (url.hostname === 'data.novascotia.ca' && url.pathname === '/resource/nvp4-84se.json') {
      if (url.searchParams.get('$select') === 'count(*) as matches') return [{ matches: '1' }];
      return [
        {
          groomfirstname: 'John',
          groomlastname: 'Smith',
          bridefirstname: 'Mary',
          bridelastname: 'Jones',
          groom_father_first_name: 'William',
          groom_father_last_name: 'Smith',
          groom_mother_first_name: 'Sarah',
          groom_mother_last_name: 'Brown',
          bride_father_first_name: 'Thomas',
          bride_father_last_name: 'Jones',
          bride_mother_first_name: 'Ellen',
          bride_mother_last_name: 'White',
          year: '1910',
          month: '6',
          day: '15',
          place: 'Halifax',
          county: 'Halifax',
        },
      ];
    }
    // ct_divorces (husband / wife paired as spouses).
    if (url.hostname === 'data.ct.gov' && url.pathname === '/resource/nec2-j5qx.json') {
      return [
        {
          husb_first_name_s: 'John',
          husband_surname: 'Smith',
          wife_first_name_s: 'Mary',
          wife_former_name: 'Jones',
          date_of_divorce: '05/12/1918',
          town: 'Hartford',
        },
      ];
    }
    return new Response(null, { status: 404 });
  });

  // 1. ct_deaths: decedent death_date agrees on 1920-05-01 and conflicts on 1922-08-14.
  const ctRes = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'John',
      last_name: 'Smith',
      death_date: '1920-05-01',
      death_place: 'Hartford',
    },
    sources: ['ct_deaths'],
  });
  expectParity(ctRes);
  const ctData = matchRecordsTool.output.parse(ctRes.structuredContent);
  expect(ctData.matches).toHaveLength(2);
  expect(ctData.matches?.[0]).toMatchObject({ conflicts_count: 0 });
  expect(ctData.matches?.[0]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'death_date', status: 'agrees' }),
      expect.objectContaining({ field: 'death_place', status: 'agrees' }),
    ]),
  );
  expect(ctData.matches?.[1]?.conflicts_count).toBeGreaterThan(0);
  expect(ctData.matches?.[1]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'death_date', status: 'conflicts' }),
      expect.objectContaining({ field: 'death_place', status: 'conflicts' }),
    ]),
  );

  // 2. nyc_births & nyc_deaths: registered person birth/death date & place compare cleanly.
  const nycRes = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'John',
      last_name: 'Smith',
      birth_date: '1888-04-12',
      birth_place: 'Kings',
    },
    sources: ['nyc_births'],
  });
  expectParity(nycRes);
  const nycData = matchRecordsTool.output.parse(nycRes.structuredContent);
  expect(nycData.matches?.[0]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'birth_date', status: 'agrees' }),
      expect.objectContaining({ field: 'birth_place', status: 'agrees' }),
    ]),
  );

  const nycDeathRes = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'John',
      last_name: 'Smith',
      death_date: '1920-03-10',
      death_place: 'Kings',
    },
    sources: ['nyc_deaths'],
  });
  expectParity(nycDeathRes);
  const nycDeathData = matchRecordsTool.output.parse(nycDeathRes.structuredContent);
  expect(nycDeathData.matches?.[0]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'death_date', status: 'agrees' }),
      expect.objectContaining({ field: 'death_place', status: 'agrees' }),
    ]),
  );

  // 3. va_gravesites: d_birth_date MM/DD/YYYY conflict caught, death_date agrees, Wife pairs veteran as spouse, Daughter does not.
  const vaRes = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'Ruth',
      last_name: 'Olson',
      birth_date: '1900-01-01',
      death_date: '1995-07-04',
      spouses: ['Frank Olson'],
    },
    sources: ['va_gravesites'],
  });
  expectParity(vaRes);
  const vaData = matchRecordsTool.output.parse(vaRes.structuredContent);
  expect(vaData.matches).toHaveLength(2);
  const wifeMatch = vaData.matches?.find((m) => m.event_place?.includes('BUSHNELL'));
  const daughterMatch = vaData.matches?.find((m) => m.event_place?.includes('DOVER'));
  expect(wifeMatch?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'birth_date', status: 'conflicts' }),
      expect.objectContaining({ field: 'death_date', status: 'agrees' }),
      expect.objectContaining({ field: 'spouse', status: 'agrees', record: 'Frank Olson' }),
    ]),
  );
  // Negative control: Daughter row must NOT treat father veteran Hubert Olson as Ruth's spouse.
  expect(daughterMatch?.comparison.find((c) => c.field === 'spouse')).toBeUndefined();

  // 4. ns_marriages: groom matches groom’s parents only (not bride’s parents).
  const nsRes = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'John',
      last_name: 'Smith',
      birth_date: '1888',
      father: 'William Smith',
      mother: 'Sarah Brown',
      spouses: ['Mary Jones'],
    },
    sources: ['ns_marriages'],
  });
  expectParity(nsRes);
  const nsData = matchRecordsTool.output.parse(nsRes.structuredContent);
  expect(nsData.matches?.[0]?.conflicts_count).toBe(0);
  expect(nsData.matches?.[0]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'father', status: 'agrees', record: 'William Smith' }),
      expect.objectContaining({ field: 'mother', status: 'agrees', record: 'Sarah Brown' }),
      expect.objectContaining({ field: 'spouse', status: 'agrees', record: 'Mary Jones' }),
    ]),
  );

  // 5. ct_divorces: husband & wife pair as spouses.
  const divRes = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'John',
      last_name: 'Smith',
      birth_date: '1888',
      spouses: ['Mary Jones'],
    },
    sources: ['ct_divorces'],
  });
  expectParity(divRes);
  const divData = matchRecordsTool.output.parse(divRes.structuredContent);
  expect(divData.matches?.[0]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'spouse', status: 'agrees', record: 'Mary Jones' }),
    ]),
  );

  // 6. mn_deaths (mirror): structured GenealogyDate details.birth_date + father/mother/spouse persons.
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.spyOn(mirrorProvider, 'search').mockResolvedValue({
    source: 'mn_deaths',
    total: 1,
    offset: 0,
    limit: 25,
    has_more: false,
    records: [
      {
        record_type: 'death',
        persons: [
          { name: 'John Smith', role: 'decedent' },
          { name: 'William Smith', role: 'father' },
          { name: 'Sarah Brown', role: 'mother' },
          { name: 'Mary Jones', role: 'spouse' },
        ],
        event_date: { raw: '1980-05-06', year: 1980, month: 5, day: 6 },
        event_place: 'Minneapolis, Hennepin, Minnesota',
        details: {
          birth_date: { raw: '1910-03-04', year: 1910, month: 3, day: 4 },
          birth_city: 'Duluth',
          birth_state: 'Minnesota',
        },
        url: 'https://example.org/mn_deaths',
      },
    ],
  });
  const mnRes = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'John',
      last_name: 'Smith',
      birth_date: '1910-03-04',
      death_date: '1980-05-06',
      death_place: 'Minneapolis',
      father: 'William Smith',
      mother: 'Sarah Brown',
      spouses: ['Mary Jones'],
    },
    sources: ['mn_deaths'],
  });
  expectParity(mnRes);
  const mnData = matchRecordsTool.output.parse(mnRes.structuredContent);
  expect(mnData.matches?.[0]?.conflicts_count).toBe(0);
  expect(mnData.matches?.[0]?.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'birth_date', status: 'agrees', record: '1910-03-04' }),
      expect.objectContaining({ field: 'death_date', status: 'agrees', record: '1980-05-06' }),
      expect.objectContaining({ field: 'death_place', status: 'agrees' }),
      expect.objectContaining({ field: 'father', status: 'agrees', record: 'William Smith' }),
      expect.objectContaining({ field: 'mother', status: 'agrees', record: 'Sarah Brown' }),
      expect.objectContaining({ field: 'spouse', status: 'agrees', record: 'Mary Jones' }),
    ]),
  );

  // Negative control: matching the father on mn_deaths must not compare the decedent's birth_date against the father.
  const mnFatherRes = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'William',
      last_name: 'Smith',
      birth_date: '1885-01-01',
      death_date: '1960-01-01',
    },
    sources: ['mn_deaths'],
  });
  expectParity(mnFatherRes);
  const mnFatherData = matchRecordsTool.output.parse(mnFatherRes.structuredContent);
  expect(mnFatherData.matches?.[0]?.role).toBe('father');
  expect(mnFatherData.matches?.[0]?.conflicts_count).toBe(0);
});

it('matches biography citations strictly on token/URL boundaries without prefix false positives', async () => {
  const prefixBioProfile = {
    ...vanGogh33Raw,
    Father: 0,
    Mother: 0,
    bio: [
      'Cited record: https://www.openarchieven.nl/saa:123456',
      'Bare ID: bhi:abc123.',
      'External scan: https://www.wiewaswie.nl/nl/detail/7769728',
    ].join('\n'),
  };
  stubFetchByHost((url) => {
    if (url.origin === 'https://api.wikitree.com') {
      const action = url.searchParams.get('action');
      if (action === 'getPeople') {
        return [
          {
            status: '',
            resultByKey: { 'Van_Gogh-33': { Id: 10130140 } },
            people: { '10130140': prefixBioProfile },
          },
        ];
      }
      if (action === 'getRelatives') {
        return [
          {
            status: 0,
            items: [
              {
                person: {
                  ...prefixBioProfile,
                  IsRedirect: 0,
                  Parents: [],
                  Siblings: [],
                  Spouses: [],
                  Children: [],
                },
              },
            ],
          },
        ];
      }
    }
    if (url.origin === 'https://api.openarchieven.nl') {
      if (url.pathname === '/1.1/records/search.json') {
        return {
          response: {
            number_found: 4,
            docs: [
              {
                archive_code: 'saa',
                identifier: '123456',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1853, month: 3, day: 30 },
              },
              {
                archive_code: 'saa',
                identifier: '1234',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1853, month: 4, day: 1 },
              },
              {
                archive_code: 'bhi',
                identifier: 'abc123',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1853, month: 5, day: 1 },
              },
              {
                archive_code: 'bhi',
                identifier: 'abc',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1853, month: 6, day: 1 },
              },
            ],
          },
        };
      }
      if (url.pathname === '/1.1/records/show.json') {
        return new Response(null, { status: 404 });
      }
    }
    return new Response(null, { status: 404 });
  });

  const result = await runToolContract(matchRecordsTool, {
    id: 'Van_Gogh-33',
    sources: ['openarchieven'],
  });
  expectParity(result);
  const data = matchRecordsTool.output.parse(result.structuredContent);
  const byId = new Map((data.matches ?? []).map((m) => [m.record_id, m]));
  expect(byId.get('saa:123456')?.already_cited).toBe(true);
  expect(byId.get('saa:1234')?.already_cited).toBe(false);
  expect(byId.get('bhi:abc123')?.already_cited).toBe(true);
  expect(byId.get('bhi:abc')?.already_cited).toBe(false);
});

it('uses singular verb agreement when 1 of N Open Archives search queries is unavailable', async () => {
  stubFetchByHost((url) => {
    if (url.origin === 'https://api.openarchieven.nl') {
      if (url.pathname === '/1.1/records/search.json') {
        const name = url.searchParams.get('name') ?? '';
        if (name.includes('Anna')) return new Response('Bad Request', { status: 400 });
        return {
          response: {
            number_found: 1,
            docs: [
              {
                archive_code: 'bhi',
                identifier: 'ok-1',
                personname: 'Vincent Willem van Gogh',
                relationtype: 'Kind',
                eventtype: 'Geboorte',
                eventdate: { year: 1853, month: 3, day: 30 },
              },
            ],
          },
        };
      }
      if (url.pathname === '/1.1/records/show.json') return bhiVincentBirth;
    }
    return new Response(null, { status: 404 });
  });

  const result = await runToolContract(matchRecordsTool, {
    person: {
      first_name: 'Vincent Willem',
      last_name: 'van Gogh',
      birth_date: '1853-03-30',
      father: 'Theodorus van Gogh',
      mother: 'Anna Carbentus',
    },
    sources: ['openarchieven'],
  });
  expectParity(result);
  const data = matchRecordsTool.output.parse(result.structuredContent);
  const oa = data.sources?.find((s) => s.source === 'openarchieven');
  expect(oa?.notices).toContain('1 of 4 Open Archives search queries was unavailable.');
});

it('compares the namesake on a record whose search row found only part of the name', async () => {
  const person = (pid: string, first: string, last: string) => ({
    '@pid': pid,
    PersonName: { PersonNameFirstName: first, PersonNameLastName: last },
  });
  let row = 'Addo Jan Boer';
  stubFetchByHost((url) => {
    if (url.pathname === '/1.1/records/search.json')
      return {
        response: {
          number_found: 1,
          docs: [
            {
              archive_code: 'gra',
              identifier: 'wedding',
              personname: row,
              pid: 'groom',
              relationtype: 'Bruidegom',
              eventtype: 'Huwelijk',
              eventdate: { year: 1932, month: 2, day: 22 },
            },
          ],
        },
      };
    if (url.pathname === '/1.1/records/show.json')
      return {
        Person: [
          person('groom', row.replace(' Boer', ''), 'Boer'),
          person('father', 'Jan', 'Boer'),
          person('mother', 'Talea Johanna', 'Dommering'),
        ],
        Event: { EventType: 'Huwelijk', EventDate: { Year: '1932', Month: '2', Day: '22' } },
        RelationEP: [
          { PersonKeyRef: 'groom', RelationType: 'Bruidegom' },
          { PersonKeyRef: 'father', RelationType: 'Vader van de bruidegom' },
          { PersonKeyRef: 'mother', RelationType: 'Moeder van de bruidegom' },
        ],
        Source: {},
      };
    return new Response(null, { status: 404 });
  });
  const matched = async (first_name: string) => {
    const result = await runToolContract(matchRecordsTool, {
      person: { first_name, last_name: 'Boer', death_date: '1935' },
      sources: ['openarchieven'],
    });
    expectParity(result);
    return matchRecordsTool.output.parse(result.structuredContent).matches?.[0];
  };

  expect(await matched('Jan')).toMatchObject({
    person_name: 'Jan Boer',
    role: 'Vader van de bruidegom',
  });
  // The row's own person stays selected when their name fits, or when nobody else's does.
  row = 'Jan Pieter Boer';
  expect(await matched('Jan')).toMatchObject({ person_name: 'Jan Pieter Boer', role: 'Bruidegom' });
  expect(await matched('Klaas')).toMatchObject({
    person_name: 'Jan Pieter Boer',
    role: 'Bruidegom',
  });
});

it.each([true, false])(
  'prefers a family role to a same-named witness (detail read: %s)',
  async (readable) => {
    const roles = { witness: 'Getuige', father: 'Vader van de bruidegom' };
    stubFetchByHost((url) => {
      if (url.pathname === '/1.1/records/search.json')
        return {
          response: {
            number_found: 2,
            docs: Object.entries(roles).map(([pid, relationtype]) => ({
              archive_code: 'hga',
              identifier: 'wedding',
              personname: 'Vincent Boer',
              pid,
              relationtype,
              eventtype: 'Huwelijk',
              eventdate: { year: 1851, month: 5, day: 21 },
            })),
          },
        };
      if (readable && url.pathname === '/1.1/records/show.json')
        return {
          Person: Object.keys(roles).map((pid) => ({
            '@pid': pid,
            PersonName: { PersonNameFirstName: 'Vincent', PersonNameLastName: 'Boer' },
          })),
          Event: { EventType: 'Huwelijk', EventDate: { Year: '1851', Month: '5', Day: '21' } },
          RelationEP: Object.entries(roles).map(([PersonKeyRef, RelationType]) => ({
            PersonKeyRef,
            RelationType,
          })),
          Source: {},
        };
      return new Response(null, { status: 404 });
    });
    const result = await runToolContract(matchRecordsTool, {
      person: { first_name: 'Vincent', last_name: 'Boer', birth_date: '1789', death_date: '1874' },
      sources: ['openarchieven'],
    });
    expectParity(result);
    expect(matchRecordsTool.output.parse(result.structuredContent).matches).toMatchObject([
      { person_name: 'Vincent Boer', role: 'Vader van de bruidegom' },
    ]);
  },
);

const socrataPage = (url: URL, total: string, rows: unknown[]) =>
  url.pathname.startsWith('/api/views/')
    ? { rowsUpdatedAt: 1_700_000_000 }
    : url.searchParams.get('$select')?.includes('count(')
      ? [{ matches: total }]
      : rows;

/** Run timers and `AbortSignal.timeout` on one fake clock. */
function useFakeDeadlines() {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const timer = new AbortController();
    setTimeout(() => timer.abort(new DOMException('Timed out', 'TimeoutError')), ms);
    return timer.signal;
  });
}

const hangUntilAborted = (init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
  });

it('returns the full-name matches when a slow index leaves no time for shorter given names', async () => {
  useFakeDeadlines();
  // The mirror shares no portal with the slow index, so its shorter name still finds the entry.
  vi.spyOn(mirrorProvider, 'search').mockImplementation(async (query) => {
    const records =
      query.first_name === 'Samuel'
        ? [
            {
              source: 'mn_deaths',
              record_type: 'death',
              persons: [{ name: 'Clemens, Samuel', role: 'deceased' }],
              details: {},
            },
          ]
        : [];
    const { offset, limit } = query;
    return { source: 'mn_deaths', total: records.length, offset, limit, has_more: false, records };
  });
  vi.stubGlobal('fetch', (url: URL, init?: RequestInit) => {
    const text = decodeURIComponent(url.href);
    if (url.hostname !== 'data.ct.gov' || url.pathname.startsWith('/api/views/'))
      return Promise.resolve(Response.json(socrataPage(url, '0', [])));
    if (text.includes('LANGHORNE')) {
      const found = url.pathname.includes('psf6-3vsu') && text.includes("'CLEMENS'");
      const reply = socrataPage(
        url,
        found ? '1' : '0',
        found ? [{ firstname: 'SAMUEL LANGHORNE', lastname: 'CLEMENS', date: '1910-04-21' }] : [],
      );
      return new Promise((resolve) => {
        setTimeout(() => resolve(Response.json(reply)), 11_000);
      });
    }
    return hangUntilAborted(init);
  });
  const pending = runToolContract(matchRecordsTool, {
    person: {
      first_name: 'Samuel Langhorne',
      last_name: 'Clemens',
      other_surnames: ['Twain', 'Snodgrass'],
    },
    sources: ['ct_deaths', 'ct_marriages', 'mn_deaths'],
  });
  await vi.advanceTimersByTimeAsync(56_000);
  const result = await pending;
  expectParity(result);
  expect(result.isError).toBeFalsy();
  expect(matchRecordsTool.output.parse(result.structuredContent)).toMatchObject({
    matches: expect.arrayContaining([
      expect.objectContaining({ source: 'ct_deaths' }),
      expect.objectContaining({ source: 'mn_deaths', person_name: 'Clemens, Samuel' }),
    ]),
    sources: expect.arrayContaining([
      expect.objectContaining({
        source: 'ct_deaths',
        status: 'ok',
        notices: expect.arrayContaining([expect.stringMatching(/Samuel.*sources/u)]),
      }),
    ]),
  });
});

it('returns ordinary Open Archives rows when undated and birth-year lookups never answer', async () => {
  useFakeDeadlines();
  vi.stubGlobal('fetch', (url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith('/match.json') || url.searchParams.get('sort') === '4')
      return hangUntilAborted(init);
    if (url.pathname.endsWith('/show.json'))
      return Promise.resolve(new Response(null, { status: 404 }));
    const docs = [
      {
        archive_code: 'abc',
        identifier: 'one',
        personname: 'Jan Bakker',
        relationtype: 'Kind',
        eventtype: 'Geboorte',
        eventdate: { year: 1851 },
      },
    ];
    return Promise.resolve(Response.json({ response: { number_found: 1, docs } }));
  });
  const pending = runToolContract(matchRecordsTool, {
    person: { first_name: 'Jan', last_name: 'Bakker', birth_date: '1851' },
    sources: ['openarchieven'],
  });
  await vi.advanceTimersByTimeAsync(56_000);
  const result = await pending;
  expectParity(result);
  expect(matchRecordsTool.output.parse(result.structuredContent)).toMatchObject({
    matches: [{ record_id: 'abc:one' }],
    sources: [
      {
        status: 'ok',
        notices: expect.arrayContaining([
          expect.stringContaining('1 of 2 Open Archives search queries was unavailable.'),
          expect.stringContaining('birth-year lookup was unavailable'),
        ]),
      },
    ],
  });
});

it('prints a continuation that genealogy_search_records can run as written', async () => {
  const { requests } = stubFetchByHost(() => ({
    totalHits: 3,
    items: ['A', 'B'].map((id) => ({
      id,
      metadata: { childsName: 'Nils', date: '1870-09-30', parish: 'Vä' },
      _links: {},
    })),
  }));
  const result = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Nils', last_name: 'Persson', birth_date: '1870' },
    sources: ['se_births'],
  });
  expectParity(result);
  const data = matchRecordsTool.output.parse(result.structuredContent);
  expect(data.truncated).toBe(true);
  const notice = data.sources?.[0]?.notices?.find((n) => n.includes('2 of 3')) ?? '';
  const next = JSON.parse(/\{.*\}/u.exec(notice)?.[0] ?? '{}');
  const seen = requests.length;
  const page = await runToolContract(searchRecordsTool, next);
  expect(page.isError).toBeFalsy();
  expect(requests[seen]?.searchParams).toMatchObject({
    first_name: 'nils',
    fathers_name: 'per*',
    year_min: '1868',
    year_max: '1872',
    offset: '2',
  });
});
