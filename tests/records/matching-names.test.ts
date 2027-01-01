/** @fileoverview Recorded names, family searches and comparison evidence in both matching tools. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { matchProfilesTool } from '../../src/mcp-server/tools/definitions/match-profiles.tool.js';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import { mirrorProvider } from '../../src/services/mirror/mirror-provider.js';
import { expectParity, mockFetch } from './fixtures.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ['us_army_enlistments', 'Kurt', 'Vonnegut', 'VONNEGUT KURT JR', 'agrees'],
  ['us_army_enlistments', 'Doy', 'Delacruz', 'DE LA CRUZ DOY L', 'agrees'],
  ['us_army_enlistments', 'William', 'Smith', 'SMITH WILLIAM A 3RD', 'agrees'],
  ['us_army_enlistments', 'William', 'Smith', 'SMITH ROBERT A', 'conflicts'],
  ['us_ww2_pows', 'Paul', 'Decker', 'DECKER PAUL E', 'agrees'],
  ['va_birls', 'Baron William', 'Trump', 'BARON WILLIAM TRUMP', 'agrees'],
  ['va_birls', 'William', 'Trump', 'BARON WILLIAM TRUMP', 'conflicts'],
  ['va_birls', 'Kurt', 'Vonnegut', 'KURT VONNEGUT JR', 'agrees'],
  ['va_birls', 'George', 'Ruth', 'GEORGE W RUTH JR', 'agrees'],
  ['va_birls', 'Klaas', 'Wilson', 'CLAAS WILSON', 'agrees'],
  ['va_birls', 'Klara', 'Wilson', 'CLARA WILSON', 'agrees'],
] as const)(
  'compares %s against %s %s on %s',
  async (source, first_name, last_name, name, status) => {
    const army = source === 'us_army_enlistments' || source === 'us_ww2_pows';
    vi.spyOn(mirrorProvider, 'search').mockImplementation(async ({ offset, limit }) => ({
      source,
      offset,
      limit,
      total: 1,
      has_more: false,
      records: [
        {
          source,
          record_type: army ? 'military enlistment' : 'death',
          persons: [{ name, role: army ? 'enlistee' : 'veteran' }],
          details: {},
        },
      ],
    }));
    const result = await runToolContract(matchRecordsTool, {
      person: { first_name, last_name },
      sources: [source],
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      matches: [
        {
          person_name: name,
          comparison: expect.arrayContaining([
            expect.objectContaining({ field: 'name', record: name, status }),
          ]),
        },
      ],
    });
  },
);

it.each([
  ['se_sbl', 'biographical dictionary', 'death', 'death_date'],
  ['fr_leonore', 'honour dossier', 'birth', 'birth_date'],
  ['wa_biographical_index', 'biographical index', 'death', 'death_date'],
] as const)(
  'matches the subject’s recorded %s name and event',
  async (source, record_type, event_type, field) => {
    vi.spyOn(mirrorProvider, 'search').mockImplementation(async ({ limit, offset }) => ({
      source,
      limit,
      offset,
      total: 1,
      has_more: false,
      records: [
        {
          record_type,
          persons: [{ name: 'Maria Anna De La Cruz Jones', role: 'subject' }],
          event_date: { year: 1851, month: 4, day: 2, raw: '1851-04-02' },
          details: { first_name: 'Maria Anna', last_name: 'De La Cruz Jones', event_type },
        },
      ],
    }));
    const result = await runToolContract(matchRecordsTool, {
      person: { first_name: 'Maria', last_name: 'De La Cruz Jones', [field]: '1851-04-02' },
      sources: [source],
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({
      matches: [
        {
          comparison: expect.arrayContaining(
            ['name', field].map((key) => expect.objectContaining({ field: key, status: 'agrees' })),
          ),
        },
      ],
    });
  },
);

it.each(['Baron', 'Graaf'])('keeps %s as the only recorded given name', async (first_name) => {
  const name = `${first_name} Baker`;
  const key = { year: '1904', county: 'KINGS', number: '77', month: 'MAR', day: '19' };
  const registered = { ...key, first_name: 'Marie', last_name: 'Harris' };
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
    if (!url.searchParams.has('$offset')) return [{ matches: '1' }];
    if (url.searchParams.get('$where')?.includes('number in'))
      return [registered, { ...key, first_name, last_name: 'Baker' }];
    return [registered];
  });
  const result = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Marie', last_name: 'Harris', spouses: ['James Baker'] },
    sources: ['nyc_marriages'],
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    matches: [
      {
        comparison: expect.arrayContaining([
          expect.objectContaining({ field: 'spouse', record: name, status: 'conflicts' }),
        ]),
      },
    ],
  });
});

const father = {
  Id: 42,
  Name: 'Six-42',
  Privacy: 60,
  IsLiving: 0,
  Prefix: 'Captain',
  RealName: 'Aarnoud',
  MiddleName: 'Johan',
  Suffix: 'Sr.',
  LastNameAtBirth: 'van Heemstra',
  LastNameCurrent: 'Six',
};
const child = {
  Id: 43,
  Name: 'Six-43',
  Privacy: 60,
  IsLiving: 0,
  Prefix: 'Baroness',
  FirstName: 'Ella',
  LastNameAtBirth: 'Six',
  Father: 42,
};
const identifier = '935C4F0D-BC39-4B77-A60F-E6CE78A7F17F';
const birth = {
  Person: [
    { '@pid': 'p1', PersonName: { PersonNameFirstName: 'Ella', PersonNameLastName: 'Six' } },
    {
      '@pid': 'p2',
      PersonName: {
        PersonNameFirstName: 'Arnoud Johann',
        PersonNamePrefixLastName: 'Baron van',
        PersonNameLastName: 'Heemstra',
      },
    },
  ],
  Event: { '@eid': 'e', EventType: 'Geboorte', EventDate: { Year: '1900' } },
  RelationEP: [
    { PersonKeyRef: 'p1', EventKeyRef: 'e', RelationType: 'Kind' },
    { PersonKeyRef: 'p2', EventKeyRef: 'e', RelationType: 'Vader' },
  ],
  Source: { SourceType: 'BS Geboorte' },
};
const fatherComparison = {
  status: 'agrees',
  subject: 'Captain Aarnoud Johan Six Sr.',
  record: 'Arnoud Johann Baron van Heemstra',
  note: expect.stringContaining('spelled differently'),
};

it.each([
  [{ RealName: 'Eleanor' }, 'agrees'],
  [{ Nicknames: 'Ellie, Eleanor' }, 'agrees'],
  [{}, 'conflicts'],
  [{ RealName: 'Eleanor', LastNameAtBirth: 'Jones' }, 'conflicts'],
] as const)('requires recorded alternate evidence for a spouse %j', async (fields, status) => {
  const root = { ...child, Father: undefined };
  const spouse = {
    Id: 44,
    Name: 'Roosevelt-44',
    Privacy: 60,
    IsLiving: 0,
    FirstName: 'Anna',
    MiddleName: 'Eleanor',
    LastNameAtBirth: 'Roosevelt',
    ...fields,
  };
  const record = { year: '1905', month: 'MAR', day: '17', number: '6145', county: 'MANHATTAN' };
  const registered = { ...record, first_name: 'Ella', last_name: 'Six' };
  mockFetch((url) => {
    const q = url.searchParams;
    if (q.get('action') === 'getPeople')
      return [{ status: '', resultByKey: { 'Six-43': { Id: 43 } }, people: [root] }];
    if (q.get('action') === 'getRelatives')
      return [{ status: 0, items: [{ person: { ...root, Spouses: [spouse] } }] }];
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
    if (!q.has('$offset')) return [{ matches: '1' }];
    return q.get('$where')?.includes('number in')
      ? [registered, { ...record, first_name: 'Eleanor', last_name: 'Roosevelt' }]
      : [registered];
  });
  const result = await runToolContract(matchRecordsTool, {
    id: 'Six-43',
    sources: ['nyc_marriages'],
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    matches: [
      {
        comparison: expect.arrayContaining([
          expect.objectContaining({
            field: 'spouse',
            status,
            ...(status === 'agrees' && { note: expect.stringContaining('preferred') }),
          }),
        ]),
      },
    ],
  });
});

it('pairs visible relatives by birth surname and given name, preserving both display names', async () => {
  const searches: (string | null)[] = [];
  mockFetch((url) => {
    const params = url.searchParams;
    if (params.get('action') === 'getRelatives')
      return [{ status: 0, items: [{ person: { ...child, Parents: [father] } }] }];
    if (params.get('action') === 'getPeople') {
      const key = params.get('keys') ?? '';
      const person = key === 'Six-43' ? child : father;
      return [
        { status: '', resultByKey: { [key]: { Id: person.Id } }, people: { [person.Id]: person } },
      ];
    }
    if (url.pathname.endsWith('/show.json')) return birth;
    searches.push(params.get('name'));
    return {
      response: {
        number_found: 1,
        docs: [
          {
            pid: 'p1',
            archive_code: 'gld',
            identifier,
            personname: 'Ella Six',
            relationtype: 'Kind',
            eventtype: 'Geboorte',
            eventdate: { year: 1900 },
          },
        ],
      },
    };
  });
  const result = await runToolContract(matchRecordsTool, {
    id: 'Six-43',
    sources: ['openarchieven'],
  });
  expectParity(result);
  expect(searches).toContain('Ella Six & Aarnoud van Heemstra');
  expect(result.structuredContent).toMatchObject({
    matches: [
      {
        comparison: expect.arrayContaining([
          expect.objectContaining({ field: 'father', ...fatherComparison }),
        ]),
      },
    ],
  });
});

it('removes archive titles from both parent filters and direct searches', async () => {
  const searches: URLSearchParams[] = [];
  mockFetch((url) => {
    if (url.origin === 'https://api.openarchieven.nl') return birth;
    searches.push(url.searchParams);
    const matches = url.searchParams.get('FirstName') === 'Arnoud Johann' ? [father] : [];
    return [{ status: 0, start: 0, limit: 10, total: matches.length, matches }];
  });
  const result = await runToolContract(matchProfilesTool, { record_id: `gld:${identifier}` });
  expectParity(result);
  expect(searches.map((p) => p.get('LastName'))).toContain('van Heemstra');
  expect(searches.map((p) => p.get('fatherLastName'))).toContain('van Heemstra');
  expect(result.structuredContent).toMatchObject({
    persons: [
      {
        candidates: [
          {
            comparison: expect.arrayContaining([
              expect.objectContaining({ field: 'name', ...fatherComparison }),
            ]),
          },
        ],
      },
    ],
  });
});
