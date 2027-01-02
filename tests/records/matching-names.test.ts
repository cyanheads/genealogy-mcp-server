/** @fileoverview Recorded names, family searches and comparison evidence in both matching tools. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { matchProfilesTool } from '../../src/mcp-server/tools/definitions/match-profiles.tool.js';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import type { GenealogyRecord } from '../../src/services/genealogy/records.js';
import * as archiveAliasesModule from '../../src/services/mirror/archives/aliases.js';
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

it('does not treat a relative’s repeated multi-word RealName as a preferred name (#159)', async () => {
  const vanGogh = {
    Id: 101,
    Name: 'Van_Gogh-33',
    Privacy: 60,
    IsLiving: 0,
    FirstName: 'Vincent Willem',
    RealName: 'Vincent Willem',
    LastNameAtBirth: 'van Gogh',
    LastNameCurrent: 'van Gogh',
    Mother: 102,
  };
  const mother = {
    Id: 102,
    Name: 'Carbentus-1',
    Privacy: 60,
    IsLiving: 0,
    FirstName: 'Anna Cornelia',
    RealName: 'Anna Cornelia',
    LastNameAtBirth: 'Carbentus',
    LastNameCurrent: 'van Gogh',
  };
  const recordId = '11111111-2222-3333-4444-555555555555';
  mockFetch((url) => {
    if (url.hostname === 'api.wikitree.com') {
      const action = url.searchParams.get('action');
      if (action === 'getPeople') {
        const key = url.searchParams.get('keys') ?? '';
        const person = key === 'Van_Gogh-33' ? vanGogh : mother;
        return [
          {
            status: '',
            resultByKey: { [key]: { Id: person.Id } },
            people: { [person.Id]: person },
          },
        ];
      }
      if (action === 'getRelatives') {
        return [{ status: 0, items: [{ person: { ...vanGogh, Parents: [mother] } }] }];
      }
    }
    if (url.hostname === 'api.openarchieven.nl') {
      if (url.pathname.endsWith('/show.json')) {
        return {
          Person: [
            {
              '@pid': 'p1',
              PersonName: {
                PersonNameFirstName: 'Vincent Willem',
                PersonNamePrefixLastName: 'van',
                PersonNameLastName: 'Gogh',
              },
            },
            {
              '@pid': 'p2',
              PersonName: { PersonNameFirstName: 'Cornelia', PersonNameLastName: 'Carbentus' },
            },
          ],
          Event: { '@eid': 'e', EventType: 'Geboorte', EventDate: { Year: '1853' } },
          RelationEP: [
            { PersonKeyRef: 'p1', EventKeyRef: 'e', RelationType: 'Kind' },
            { PersonKeyRef: 'p2', EventKeyRef: 'e', RelationType: 'Moeder' },
          ],
          Source: { SourceType: 'BS Geboorte' },
        };
      }
      return {
        response: {
          number_found: 1,
          docs: [
            {
              pid: 'p1',
              archive_code: 'bhi',
              identifier: recordId,
              personname: 'Vincent Willem van Gogh',
              relationtype: 'Kind',
              eventtype: 'Geboorte',
              eventdate: { year: 1853 },
            },
          ],
        },
      };
    }
    return new Response(null, { status: 404 });
  });
  const result = await runToolContract(matchRecordsTool, {
    id: 'Van_Gogh-33',
    sources: ['openarchieven'],
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    matches: [
      {
        comparison: expect.arrayContaining([
          expect.objectContaining({
            field: 'mother',
            status: 'conflicts',
            note: 'Given names differ.',
          }),
        ]),
      },
    ],
  });
});

it('matches French, Swedish, and Finnish inverted/parenthesized surnames and uses publisher for se_sbl institution (#160, se_sbl fold-in)', async () => {
  vi.spyOn(mirrorProvider, 'search').mockImplementation(async ({ source, offset, limit }) => {
    const rows: Record<string, GenealogyRecord> = {
      fr_leonore: {
        record_type: 'honour dossier',
        persons: [{ name: 'Ferdinand LESSEPS DE', role: 'recipient' }],
        event_date: { year: 1805, month: 11, day: 19, raw: '1805-11-19' },
        details: { first_name: 'Ferdinand', last_name: 'LESSEPS DE', event_type: 'birth' },
      },
      se_sbl: {
        record_type: 'biographical dictionary',
        persons: [{ name: 'Baltzar B Platen, von', role: 'subject' }],
        event_date: { year: 1829, raw: '1829' },
        details: {
          first_name: 'Baltzar B',
          last_name: 'Platen, von',
          event_type: 'death',
          birth_date: { year: 1766, month: 5, day: 29, raw: '1766-05-29' },
          archive: 'Papper (bl a brev, anteckningar och handlingar i RA och UUB).',
        },
      },
      fi_ww2_pows: {
        record_type: 'prisoner of war',
        persons: [{ name: 'Paavo Karhos (ent. Krohin)', role: 'prisoner of war' }],
        details: {
          first_name: 'Paavo',
          last_name: 'Karhos (ent. Krohin)',
          birth_date: { year: 1913, month: 2, day: 17, raw: '1913-02-17' },
        },
      },
    };
    const row = rows[source];
    return {
      source,
      offset,
      limit,
      total: row ? 1 : 0,
      has_more: false,
      records: row ? [row] : [],
    };
  });

  const leonoreRes = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Ferdinand', last_name: 'de Lesseps', birth_date: '1805-11-19' },
    sources: ['fr_leonore'],
  });
  expectParity(leonoreRes);
  expect(leonoreRes.structuredContent).toMatchObject({
    matches: [
      {
        person_name: 'Ferdinand LESSEPS DE',
        conflicts_count: 0,
        comparison: expect.arrayContaining([
          expect.objectContaining({
            field: 'name',
            record: 'Ferdinand LESSEPS DE',
            status: 'agrees',
          }),
        ]),
      },
    ],
  });

  const sblRes = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Baltzar', last_name: 'von Platen', birth_date: '1766-05-29' },
    sources: ['se_sbl'],
  });
  expectParity(sblRes);
  expect(sblRes.structuredContent).toMatchObject({
    matches: [
      {
        person_name: 'Baltzar B Platen, von',
        institution: 'Swedish National Archives (Riksarkivet)',
        conflicts_count: 0,
        comparison: expect.arrayContaining([
          expect.objectContaining({
            field: 'name',
            record: 'Baltzar B Platen, von',
            status: 'agrees',
          }),
        ]),
      },
    ],
  });

  const fiPrimaryRes = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Paavo', last_name: 'Karhos', birth_date: '1913-02-17' },
    sources: ['fi_ww2_pows'],
  });
  expectParity(fiPrimaryRes);
  expect(fiPrimaryRes.structuredContent).toMatchObject({
    matches: [
      {
        person_name: 'Paavo Karhos (ent. Krohin)',
        conflicts_count: 0,
        comparison: expect.arrayContaining([
          expect.objectContaining({
            field: 'name',
            record: 'Paavo Karhos (ent. Krohin)',
            status: 'agrees',
          }),
        ]),
      },
    ],
  });

  const fiAltRes = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Paavo', last_name: 'Krohin', birth_date: '1913-02-17' },
    sources: ['fi_ww2_pows'],
  });
  expectParity(fiAltRes);
  expect(fiAltRes.structuredContent).toMatchObject({
    matches: [
      {
        person_name: 'Paavo Karhos (ent. Krohin)',
        conflicts_count: 0,
        comparison: expect.arrayContaining([
          expect.objectContaining({
            field: 'name',
            record: 'Paavo Karhos (ent. Krohin)',
            status: 'agrees',
            note: expect.stringContaining('former or variant surname'),
          }),
        ]),
      },
    ],
  });
});

it('matches titled Open Archives search rows even past the 10-record detail cap (#162)', async () => {
  const untitled = Array.from({ length: 12 }, (_, idx) => ({
    pid: `p-${idx}`,
    archive_code: 'saa',
    identifier: `id-${String(idx).padStart(2, '0')}`,
    personname: 'Jan Six',
    relationtype: 'Kind',
    eventtype: 'Geboorte',
    eventdate: { year: 1790 },
  }));
  const titled = [
    {
      pid: 'p-j1',
      archive_code: 'saa',
      identifier: 'titled-jonkheer',
      personname: 'Jonkheer Jan Six',
      relationtype: 'Kind',
      eventtype: 'Geboorte',
      eventdate: { year: 1790 },
    },
    {
      pid: 'p-j2',
      archive_code: 'saa',
      identifier: 'titled-jhr',
      personname: 'Jhr. Jan Six',
      relationtype: 'Kind',
      eventtype: 'Geboorte',
      eventdate: { year: 1790 },
    },
    {
      pid: 'p-j3',
      archive_code: 'saa',
      identifier: 'titled-paren',
      personname: 'Jan (Jonkheer) Six',
      relationtype: 'Kind',
      eventtype: 'Geboorte',
      eventdate: { year: 1790 },
    },
    {
      pid: 'p-j4',
      archive_code: 'saa',
      identifier: 'titled-post-comma',
      personname: 'Jan Six, Jhr.',
      relationtype: 'Kind',
      eventtype: 'Geboorte',
      eventdate: { year: 1790 },
    },
  ];
  mockFetch((url) => {
    if (url.hostname === 'api.openarchieven.nl' && url.pathname.endsWith('/search.json')) {
      return { response: { number_found: 16, docs: [...untitled, ...titled] } };
    }
    return new Response(null, { status: 404 });
  });
  const result = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Jan', last_name: 'Six', birth_date: '1790' },
    sources: ['openarchieven'],
    limit: 20,
  });
  expectParity(result);
  const matches = (result.structuredContent as { matches: Array<Record<string, unknown>> }).matches;
  for (const id of [
    'saa:titled-jonkheer',
    'saa:titled-jhr',
    'saa:titled-paren',
    'saa:titled-post-comma',
  ]) {
    const entry = matches.find((m) => m.record_id === id);
    expect(entry, id).toMatchObject({
      conflicts_count: 0,
      comparison: expect.arrayContaining([
        expect.objectContaining({ field: 'name', status: 'agrees' }),
      ]),
    });
  }
});

it.each([
  ['Gertrude Susanne', 'Six', 'Jkvr. Gertrude Susanne Six'],
  ['Aarnoud', 'van Heemstra', 'Aarnoud baron van Heemstra'],
  ['Anna Maria', 'van Elmpt', 'Anna Maria van Elmpt, Freule'],
] as const)(
  'strips noble title on Open Archives search row %s %s (%s) (#162)',
  async (first_name, last_name, personname) => {
    mockFetch((url) => {
      if (url.hostname === 'api.openarchieven.nl' && url.pathname.endsWith('/search.json')) {
        return {
          response: {
            number_found: 1,
            docs: [
              {
                pid: 'p-1',
                archive_code: 'rhl',
                identifier: 'titled-row',
                archive_org: 'Regionaal Historisch Centrum Limburg',
                personname,
                relationtype: 'Geregistreerde',
                eventtype: 'Registratie',
                eventdate: { year: 1850 },
              },
            ],
          },
        };
      }
      return new Response(null, { status: 404 });
    });
    const res = await runToolContract(matchRecordsTool, {
      person: { first_name, last_name },
      sources: ['openarchieven'],
    });
    expectParity(res);
    expect(res.structuredContent).toMatchObject({
      matches: [
        {
          institution: 'Regionaal Historisch Centrum Limburg',
          conflicts_count: 0,
          comparison: expect.arrayContaining([
            expect.objectContaining({ field: 'name', record: personname, status: 'agrees' }),
          ]),
        },
      ],
    });
  },
);

it('passes TNA_reference to archiveAliases and pairs given-only aliases with the primary surname (#157)', async () => {
  const aliasSpy = vi.spyOn(archiveAliasesModule, 'archiveAliases');
  vi.spyOn(mirrorProvider, 'search').mockImplementation(async ({ offset, limit }) => ({
    source: 'uk_habitual_criminals',
    offset,
    limit,
    total: 1,
    has_more: false,
    records: [
      {
        record_type: 'prison release',
        persons: [{ name: 'Mary Ann Royce', role: 'prisoner' }],
        details: {
          first_name: 'Mary Ann',
          last_name: 'Royce',
          aliases: 'or Elizabeth',
          TNA_reference: 'MEPO6/1',
        },
      },
    ],
  }));
  const result = await runToolContract(matchRecordsTool, {
    person: { first_name: 'Elizabeth', last_name: 'Royce' },
    sources: ['uk_habitual_criminals'],
  });
  expectParity(result);
  expect(aliasSpy).toHaveBeenCalledWith('uk_habitual_criminals', 'or Elizabeth', 'MEPO6/1');
  expect(result.structuredContent).toMatchObject({
    matches: [
      {
        conflicts_count: 0,
        comparison: expect.arrayContaining([
          expect.objectContaining({
            field: 'name',
            status: 'agrees',
            record: 'Elizabeth Royce',
            note: expect.stringContaining('Matched on a recorded alias.'),
          }),
        ]),
      },
    ],
  });
});
