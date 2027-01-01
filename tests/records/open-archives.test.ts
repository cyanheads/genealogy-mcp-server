/** @fileoverview Open Archives search, detail, pagination and cache behavior through MCP. */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { getRecordTool } from '../../src/mcp-server/tools/definitions/get-record.tool.js';
import { getTranscriptionTool } from '../../src/mcp-server/tools/definitions/get-transcription.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { searchTranscriptionsTool } from '../../src/mcp-server/tools/definitions/search-transcriptions.tool.js';
import { resolveLabel } from '../../src/services/open-archives/reference.js';
import { normalizeArchivePlace } from '../../src/services/open-archives/search-records.js';
import { normalizeTranscriptionQuery } from '../../src/services/open-archives/transcriptions.js';
import { expectInvalid, expectParity, mockFetch, resultText } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('reads unrecognized events and roles without consulting the catalog when the source type is absent', async () => {
  const fetch = mockFetch((url) => {
    expect(url.pathname).toBe('/1.1/records/show.json');
    return {
      Source: {},
      Event: { EventType: 'Onbekende gebeurtenis' },
      Person: { '@pid': 'P1' },
      RelationEP: { PersonKeyRef: 'P1', RelationType: 'other:Onbekende rol' },
    };
  });
  const result = await runToolContract(getRecordTool, { record_id: 'abc:unlisted-types' });
  expectParity(result);
  const detail = getRecordTool.output.parse(result.structuredContent);
  expect(detail.citation?.type).toBeUndefined();
  expect(detail.event?.type).toEqual({ value: 'Onbekende gebeurtenis' });
  expect(detail.persons?.[0]?.roles).toEqual([{ value: 'other:Onbekende rol' }]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('propagates caller cancellation during a record read without loading the catalog', async () => {
  const caller = new AbortController();
  const fetch = mockFetch((url) => {
    expect(url.pathname).toBe('/1.1/records/show.json');
    caller.abort();
    return { Source: { SourceType: 'BS Huwelijk' } };
  });
  const result = await runToolContract(
    getRecordTool,
    { record_id: 'abc:catalog-cancelled' },
    { context: { signal: caller.signal } },
  );
  expect(result).toMatchObject({
    isError: true,
    structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
  });
  expect(resultText(result)).toContain('aborted');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('labels concurrent cold record reads without fetching a catalog, then uses the last good live catalog', async () => {
  vi.resetModules();
  const [{ getRecordTool: isolatedGetRecordTool }, { listReferenceTool: isolatedReferenceTool }] =
    await Promise.all([
      import('../../src/mcp-server/tools/definitions/get-record.tool.js'),
      import('../../src/mcp-server/tools/definitions/list-reference.tool.js'),
    ]);
  const systemTime = Date.now;
  let clockOffsetMs = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => systemTime() + clockOffsetMs);
  let english: string | null = 'Live marriage catalog';
  let catalogAvailable = true;
  const fetch = mockFetch((url) => {
    if (url.pathname === '/1.1/stats/sources.json') {
      if (!catalogAvailable) return new Response(null, { status: 404 });
      return [
        { sourcetype: 'BS Huwelijk', sourcetypeenglish: english, count: 1 },
        { sourcetype: 'Doopboek', sourcetypeenglish: 'Baptism register', count: 12 },
        { sourcetype: 'Parochieregister', sourcetypeenglish: 'Parochieregister', count: 12 },
      ];
    }
    expect(url.pathname).toBe('/1.1/records/show.json');
    const sourceType =
      url.searchParams.get('identifier') === 'marriage-types' ? 'BS Huwelijk' : 'Parochieregister';
    return { Source: { SourceType: sourceType }, Event: { EventType: 'Huwelijk' } };
  });
  const read = (id: string) => runToolContract(isolatedGetRecordTool, { record_id: id });
  const cold = await Promise.all([read('abc:marriage-types'), read('abc:marriage-types')]);
  for (const detail of cold) {
    expectParity(detail);
    expect(detail.structuredContent).toMatchObject({
      citation: { type: { value: 'BS Huwelijk', label_en: 'Civil registration marriages' } },
      event: { type: { value: 'Huwelijk', label_en: 'Marriage' } },
    });
  }
  expect(fetch.mock.calls.map(([url]) => url.pathname)).toEqual([
    '/1.1/records/show.json',
    '/1.1/records/show.json',
  ]);
  expectParity(await runToolContract(isolatedReferenceTool, { topic: 'source_types' }));
  const live = await read('abc:marriage-types');
  expect(live.structuredContent).toMatchObject({
    citation: { type: { value: 'BS Huwelijk', label_en: 'Live marriage catalog' } },
  });
  const untranslated = await runToolContract(isolatedGetRecordTool, {
    record_id: 'abc:untranslated-type',
  });
  expectParity(untranslated);
  expect(getRecordTool.output.parse(untranslated.structuredContent).citation?.type).toEqual({
    value: 'Parochieregister',
  });
  clockOffsetMs = 86_400_001;
  catalogAvailable = false;
  const requestsBeforeStale = fetch.mock.calls.length;
  const stale = await read('abc:marriage-types');
  expectParity(stale);
  expect(stale.structuredContent).toEqual(live.structuredContent);
  expect(fetch.mock.calls.slice(requestsBeforeStale).map(([url]) => url.pathname)).toEqual([
    '/1.1/records/show.json',
  ]);
  catalogAvailable = true;
  english = null;
  expectParity(await runToolContract(isolatedReferenceTool, { topic: 'source_types' }));
  const removed = await read('abc:marriage-types');
  expect(getRecordTool.output.parse(removed.structuredContent).citation?.type).toEqual({
    value: 'BS Huwelijk',
  });
});

it('rejects a country the archive silently ignores instead of returning unrelated records', async () => {
  const fetch = mockFetch(() => ({ response: { number_found: 0 } }));
  const result = await runToolContract(searchRecordsTool, {
    source: 'openarchieven',
    last_name: 'Fixture',
    country: 'DE',
  });
  expectInvalid(result, 'country', 'unsupported_filter');
  expect(fetch).not.toHaveBeenCalled();
});

it('normalizes a filtered Open Archives match and reads its original A2A citation', async () => {
  const scan = 'https://example.org/scan/17';
  const viewer = 'https://example.org/viewer/17';
  const fetch = mockFetch((url) => {
    expect(url.origin).toBe('https://api.openarchieven.nl');
    switch (url.pathname) {
      case '/1.1/stats/sources.json':
        return [{ sourcetype: 'Doopboek', sourcetypeenglish: 'Baptism register', count: '12' }];
      case '/1.1/records/search.json':
        expect(Object.fromEntries(url.searchParams)).toEqual({
          name: 'Ada Fixture 1880-1890',
          archive_code: 'abc',
          sourcetype: 'Doopboek',
          relationtype: 'Kind',
          eventplace: 'Fixture County',
          birthplace: 'Sample Village',
          country_code: 'nl',
          sort: '-4',
          number_show: '100',
          start: '12',
          lang: 'nl',
        });
        return {
          response: {
            number_found: 25,
            docs: [
              {
                archive_code: 'abc',
                identifier: 'fixture-17',
                personname: 'Ada Fixture',
                _relationtype: 'Kind',
                _eventtype: 'Doop',
                eventdate: { year: 1885, month: '2', day: 0 },
                eventplace: ['Fixture County', 'Sample Village'],
                sourcetype: 'Doopboek',
              },
            ],
          },
        };
      case '/1.1/records/show.json':
        expect(Object.fromEntries(url.searchParams)).toEqual({
          archive: 'abc',
          identifier: 'fixture-17',
          lang: 'nl',
        });
        return {
          Source: {
            SourceType: 'Doopboek',
            SourcePlace: { Place: 'Fixture County' },
            SourceDigitalOriginal: 'javascript:alert(1)',
            SourceReference: {
              InstitutionName: 'Fixture Archive',
              Archive: '4',
              Collection: 'Baptisms',
              RegistryNumber: '17',
              url: 'https://example.org/opaque-metadata',
            },
            SourceAvailableScans: { Scan: { Uri: scan, UriViewer: viewer } },
          },
          Person: {
            '@pid': 'P1',
            PersonName: { PersonNameFirstName: 'Ada', PersonNameLastName: 'Fixture' },
          },
          Event: [
            { '@eid': 'E1', EventType: 'Doop', EventPlace: { Place: 'Fixture County' } },
            { '@eid': 'E2', EventType: 'Geboorte' },
          ],
          RelationEP: [
            { PersonKeyRef: 'P1', EventKeyRef: 'E1', RelationType: 'other:Vader van de bruidegom' },
            { PersonKeyRef: 'P1', EventKeyRef: 'E2', RelationType: 'other:Kind' },
            { PersonKeyRef: 'unresolved', EventKeyRef: 'E1', RelationType: 'Vader' },
            { PersonKeyRef: 'P1', EventKeyRef: 'E1', RelationType: 'other:Dopeling' },
          ],
          RelationPP: { PersonKeyRef1: 'P1', PersonKeyRef2: 'unresolved', RelationType: 'Moeder' },
        };
      default:
        throw new Error(`Unexpected fixture route: ${url.pathname}`);
    }
  });
  const page = await runToolContract(searchRecordsTool, {
    source: 'openarchieven',
    first_name: 'Ada',
    last_name: 'Fixture',
    year_from: 1880,
    year_to: 1890,
    archive_code: 'AbC',
    source_type: 'BAPTISM REGISTER',
    relation_type: 'Child',
    event_place: 'Fixture County',
    birth_place: 'Sample Village',
    country: 'NL',
    sort: -4,
    limit: 125,
    offset: 12,
  });
  expectParity(page);
  expect(page.structuredContent).toMatchObject({
    total: 25,
    offset: 12,
    limit: 100,
    has_more: true,
    next_offset: 13,
    records: [
      {
        record_id: 'abc:fixture-17',
        record_type: 'Doop',
        persons: [{ name: 'Ada Fixture', role: 'Kind' }],
        event_date: { raw: '1885-02', year: 1885, month: 2 },
        event_place: 'Fixture County, Sample Village',
        details: { source_type: 'Doopboek', role_en: 'Child' },
      },
    ],
  });
  expect(resultText(page)).toContain('up to 100');
  const args = searchRecordsTool.output.parse(page.structuredContent).records[0];
  if (!args?.url) throw new Error('Search did not return the record URL.');
  const requestsBeforeDetail = fetch.mock.calls.length;
  const detail = await runToolContract(getRecordTool, { record_id: args.url });
  expectParity(detail);
  const citations = resultText(detail).split('\n\n').at(-1);
  expect(citations?.split('\n')).toEqual([
    '[Source](<https://www.openarchieven.nl/abc:fixture-17>)',
    `[Scan](<${scan}>)`,
    `[Source citation](<${viewer}>)`,
  ]);
  expect(detail.structuredContent).toMatchObject({
    record_id: 'abc:fixture-17',
    found: true,
    citation: {
      type: { value: 'Doopboek', label_en: 'Baptism register' },
      institution: 'Fixture Archive',
      collection: 'Baptisms',
      registry_number: '17',
      scan_url: scan,
      links: [scan, viewer],
    },
    event: {
      id: 'E1',
      type: { value: 'Doop', label_en: 'Baptism' },
      place: { Place: 'Fixture County' },
    },
    additional_events: [{ id: 'E2', type: { value: 'Geboorte', label_en: 'Birth' } }],
    persons: [
      {
        id: 'P1',
        name: 'Ada Fixture',
        roles: [
          { value: 'other:Vader van de bruidegom', label_en: 'Father of groom' },
          { value: 'other:Kind', label_en: 'Child' },
          { value: 'other:Dopeling', label_en: 'Baptized' },
        ],
      },
    ],
    relations: [
      { EventKeyRef: 'E1' },
      { EventKeyRef: 'E2' },
      { PersonKeyRef: 'unresolved' },
      { PersonKeyRef: 'P1', EventKeyRef: 'E1' },
      { PersonKeyRef2: 'unresolved' },
    ],
  });
  expect(fetch).toHaveBeenCalledTimes(requestsBeforeDetail + 1);
});

it.each([
  ['dOPELING', 'Dopeling', 'Baptized', 'Doop', 'Baptism'],
  ['Buried', 'Begravene', 'Buried', 'Begraven', 'Burial'],
  ['Travelers', 'Reiziger', 'Traveler', 'Vertrek', 'Departure'],
  ['Traveler', 'Reiziger', 'Traveler', 'Vertrek', 'Departure'],
  ['Passenger', 'Passagier', 'Passenger', 'Vertrek', 'Departure'],
  ['Forced labourer', 'Tewerkgestelde', 'Forced labourer', 'Registratie', 'Registration'],
  ['Relatie', 'Relatie', 'Relation', 'Immigratie', undefined],
  ['Father of bride', 'Vader van de bruid', 'Father of bride', 'Huwelijk', 'Marriage'],
])(
  'filters role %s and retains Dutch source fields and known English labels',
  async (inputRole, role, roleEn, event, eventEn) => {
    const fetch = mockFetch((url) => {
      expect(url.pathname).toBe('/1.1/records/search.json');
      expect(url.searchParams.get('relationtype')).toBe(role);
      expect(url.searchParams.get('lang')).toBe('nl');
      return {
        response: {
          number_found: 1,
          docs: [
            {
              archive_code: 'abc',
              identifier: 'Fixture-17',
              personname: 'Ada Fixture',
              archive: 'Stadsarchief',
              archive_org: 'Stadsarchief (organisatie)',
              sourcetype: 'Parochieregister',
              relationtype: 'Weergavenaam',
              _relationtype: role,
              _eventtype: event,
            },
          ],
        },
      };
    });
    const result = await runToolContract(searchRecordsTool, {
      source: 'openarchieven',
      last_name: 'Fixture',
      relation_type: inputRole,
    });
    expectParity(result);
    const { records } = searchRecordsTool.output.parse(result.structuredContent);
    expect(records).toMatchObject([
      {
        record_type: event,
        persons: [{ role }],
        details: {
          archive: 'Stadsarchief',
          institution: 'Stadsarchief (organisatie)',
          source_type: 'Parochieregister',
          role_en: roleEn,
        },
      },
    ]);
    expect(records[0]?.details?.event_type_en).toBe(eventEn);
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it('adds labels to unfiltered rows without borrowing events from a different row', async () => {
  mockFetch((url) => {
    expect(url.searchParams.has('relationtype')).toBe(false);
    return {
      response: {
        number_found: 2,
        docs: [
          {
            archive_code: 'abc',
            identifier: 'A',
            personname: 'Ada Fixture',
            _relationtype: 'Dopeling',
            _eventtype: 'Doop',
          },
          {
            archive_code: 'abc',
            identifier: 'B',
            personname: 'Bea Fixture',
            _relationtype: 'Vader van de bruidegom',
            _eventtype: 'Immigratie',
          },
        ],
      },
    };
  });
  const result = await runToolContract(searchRecordsTool, {
    source: 'openarchieven',
    last_name: 'Fixture',
  });
  expectParity(result);
  const { records } = searchRecordsTool.output.parse(result.structuredContent);
  expect(records.map((r) => r.details)).toEqual([
    { archive_code: 'abc', role_en: 'Baptized', event_type_en: 'Baptism' },
    { archive_code: 'abc', role_en: 'Father of groom' },
  ]);
});

it.each(['Vader van de getuige', 'onbekende rol'])(
  'forwards the exact unlisted role %s without widening the query',
  async (role) => {
    const fetch = mockFetch((url) => {
      expect(url.pathname).toBe('/1.1/records/search.json');
      expect(url.searchParams.get('relationtype')).toBe(role);
      return { response: { number_found: 0 } };
    });
    const result = await runToolContract(searchRecordsTool, {
      source: 'openarchieven',
      last_name: 'Fixture',
      relation_type: role,
    });
    expectParity(result);
    expect(result.structuredContent).toMatchObject({ total: 0, records: [], has_more: false });
    expect(resultText(result)).toContain('exact Dutch spelling and capitalization');
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it('rejects ambiguous aliases while giving canonical Dutch role values precedence', () => {
  const entries = [
    { value: 'Rol A', label_en: 'Shared' },
    { value: 'Rol B', label_en: 'Shared' },
    { value: 'Rol C', label_en: 'Rol A' },
  ];
  expect(resolveLabel('rol a', entries, 'relation_types')).toBe('Rol A');
  expect(() => resolveLabel('Shared', entries, 'relation_types')).toThrow(
    expect.objectContaining({ data: { reason: 'unknown_reference_value' } }),
  );
});

it('keeps the source type vocabulary strict when a role can pass through', async () => {
  const fetch = mockFetch((url) => {
    expect(url.pathname).toBe('/1.1/stats/sources.json');
    return [{ sourcetype: 'Doopboek', sourcetypeenglish: 'Baptism register', count: '12' }];
  });
  const result = await runToolContract(searchRecordsTool, {
    source: 'openarchieven',
    last_name: 'Fixture',
    relation_type: 'Vader van de bruidegom',
    source_type: 'Unknown source type',
  });
  expectInvalid(result, 'topic=source_types', 'unknown_reference_value');
  expect(fetch.mock.calls.some(([url]) => url.pathname.endsWith('/records/search.json'))).toBe(
    false,
  );
});

it('reads a same-origin replacement record and returns its canonical identifier', async () => {
  const replacement =
    'https://api.openarchieven.nl/1.1/records/show.json?archive=abc&identifier=new-17&lang=nl';
  const fetch = mockFetch((url) => {
    if (url.searchParams.get('identifier') === 'old-17') return Response.redirect(replacement, 302);
    expect(url.href).toBe(replacement);
    return { Source: { SourceReference: { RegistryNumber: '17' } } };
  });
  const result = await runToolContract(getRecordTool, { record_id: 'abc:old-17' });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    found: true,
    record_id: 'abc:new-17',
    url: 'https://www.openarchieven.nl/abc:new-17',
    citation: { registry_number: '17' },
  });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('keeps identifier case through query-language URLs and chained replacement records', async () => {
  const fetch = mockFetch((url) => {
    expect(url.origin + url.pathname).toBe('https://api.openarchieven.nl/1.1/records/show.json');
    expect(url.searchParams.get('archive')).toBe('abc');
    const identifier = url.searchParams.get('identifier');
    if (identifier === 'Old-17' || identifier === 'Next-17') {
      const replacement = new URL(url);
      replacement.searchParams.set('identifier', identifier === 'Old-17' ? 'Next-17' : 'Final-17');
      return Response.redirect(replacement, 302);
    }
    expect(identifier).toBe('Final-17');
    return { Source: {} };
  });
  const result = await runToolContract(getRecordTool, {
    record_id: 'https://www.openarchieven.nl/abc:Old-17?lang=fr',
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    found: true,
    record_id: 'abc:Final-17',
    url: 'https://www.openarchieven.nl/abc:Final-17',
  });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each([
  'AbC:Fixture-17',
  'https://www.openarchieven.nl/AbC:Fixture-17/en',
  'https://www.openarchieven.be/AbC:Fixture-17/fr',
  'https://www.openarchieven.eu/AbC:Fixture-17/de',
  'https://www.openarchieven.nl/AbC:Fixture-17/nl?lang=fr',
])('reads %s using its canonical archive and original identifier', async (record_id) => {
  const fetch = mockFetch((url) => {
    expect(url.origin + url.pathname).toBe('https://api.openarchieven.nl/1.1/records/show.json');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      archive: 'abc',
      identifier: 'Fixture-17',
      lang: 'nl',
    });
    return { Source: {} };
  });
  const result = await runToolContract(getRecordTool, { record_id });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    found: true,
    record_id: 'abc:Fixture-17',
    url: 'https://www.openarchieven.nl/abc:Fixture-17',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('rejects unsupported record URL paths and retains the canonical key on an allowed miss', async () => {
  const fetch = mockFetch(() => new Response(null, { status: 410 }));
  for (const record_id of [
    'https://www.openarchieven.nl/abc:Fixture-17/es',
    'https://www.openarchieven.nl/abc:Fixture-17/en/extra',
    'https://example.org/abc:Fixture-17/en',
    'https://user@www.openarchieven.nl/abc:Fixture-17/en',
  ]) {
    expectInvalid(await runToolContract(getRecordTool, { record_id }), 'canonical URL');
  }
  expect(fetch).not.toHaveBeenCalled();
  const missing = await runToolContract(getRecordTool, {
    record_id: 'https://www.openarchieven.nl/AbC:Fixture-17/fr',
  });
  expectParity(missing);
  expect(missing.structuredContent).toMatchObject({ found: false, record_id: 'abc:Fixture-17' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('normalizes A2A dates and birthplaces while preserving source attributes and person links', async () => {
  const birth = { LiteralDate: 'omstreeks 1880', Year: '1880', Month: '00', Day: '00' };
  const eventDate = { Year: '1895', Day: '5' };
  const fetch = mockFetch((url) => {
    expect(url.pathname).toBe('/1.1/records/show.json');
    return {
      Source: { SourcePlace: { Place: 'Holding place' } },
      Person: [
        {
          '@pid': 'P1',
          PersonName: 'Ada Fixture',
          BirthDate: birth,
          BirthPlace: { Place: 'Birth village' },
        },
        { '@pid': 'P2', PersonName: 'Bea Fixture', BirthDate: { LiteralDate: 'voor 1881' } },
      ],
      Event: [
        { '@eid': 'E1', EventDate: eventDate, EventPlace: { Place: 'Event village' } },
        { '@eid': 'E2', EventDate: { Year: '1892', Month: '2', Day: '9' } },
      ],
      RelationEP: [
        { PersonKeyRef: 'P2', EventKeyRef: 'E1', RelationType: 'Getuige' },
        { PersonKeyRef: 'Missing', EventKeyRef: 'E2', RelationType: 'Vader' },
        { PersonKeyRef: 'P1', EventKeyRef: 'E2', RelationType: 'Kind' },
      ],
    };
  });
  const result = await runToolContract(getRecordTool, { record_id: 'abc:fixture-17' });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    event: {
      date: { raw: '1895-XX-05', year: 1895, day: 5 },
      place: { Place: 'Event village' },
      attributes: { EventDate: eventDate },
    },
    additional_events: [{ date: { raw: '1892-02-09', year: 1892, month: 2, day: 9 } }],
    persons: [
      {
        id: 'P1',
        birth_date: { raw: 'omstreeks 1880', year: 1880 },
        birth_place: { Place: 'Birth village' },
        roles: [{ value: 'Kind', label_en: 'Child' }],
        attributes: { BirthDate: birth },
      },
      {
        id: 'P2',
        birth_date: { raw: 'voor 1881' },
        roles: [{ value: 'Getuige', label_en: 'Witness' }],
      },
    ],
    relations: [{ EventKeyRef: 'E1' }, { PersonKeyRef: 'Missing' }, { EventKeyRef: 'E2' }],
  });
  expect(resultText(result).match(/Holding place/g)).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('keeps search date positions when the provider sends a missing year or month', async () => {
  mockFetch(() => ({
    response: {
      number_found: 3,
      docs: [
        { year: '1885', month: '0', day: '4' },
        { year: '0', month: '2', day: '4' },
        { year: '0', month: '0', day: '0' },
      ].map((eventdate, i) => ({
        archive_code: 'abc',
        identifier: `fixture-${i}`,
        personname: 'Ada Fixture',
        eventdate,
      })),
    },
  }));
  const result = await runToolContract(searchRecordsTool, {
    source: 'openarchieven',
    last_name: 'Fixture',
  });
  expectParity(result);
  const { records } = searchRecordsTool.output.parse(result.structuredContent);
  expect(records.map(({ event_date }) => event_date)).toEqual([
    { raw: '1885-XX-04', year: 1885, day: 4 },
    { raw: 'XXXX-02-04', month: 2, day: 4 },
    undefined,
  ]);
});

it('reports permanent HTTP failures without the requested name, upstream body or invalid retry advice', async () => {
  const fetch = mockFetch(
    () =>
      new Response('Private source body', {
        status: 403,
        headers: { 'Retry-After': 'Private header value' },
      }),
  );
  const result = await runToolContract(searchRecordsTool, {
    source: 'openarchieven',
    last_name: 'PrivateFixture',
  });
  expectInvalid(result, 'Open Archives returned HTTP 403', 'upstream_rejected');
  expect(JSON.stringify(result)).not.toMatch(
    /PrivateFixture|Private source body|Private header value/,
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  [403, '120', 120],
  [429, '120', 120],
  [403, 'Sun, 01 Jan 2040 00:02:00 GMT', 120],
  [429, 'Sun, 01 Jan 2040 00:02:00 GMT', 120],
  [403, 'Sun, 06 Nov 1994 08:49:37 GMT', 0],
])(
  'reports HTTP %i retry advice %s in whole seconds without retrying',
  async (status, value, seconds) => {
    // The pacer keeps request times from this clock, so the pinned one needs its own instance.
    vi.resetModules();
    const { searchRecordsTool: isolatedSearchTool } = await import(
      '../../src/mcp-server/tools/definitions/search-records.tool.js'
    );
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2040, 0, 1) + 1);
    const fetch = mockFetch(
      () => new Response(null, { status, headers: { 'Retry-After': value } }),
    );
    const result = await runToolContract(isolatedSearchTool, {
      source: 'openarchieven',
      last_name: 'Fixture',
    });
    expect(result.structuredContent).toMatchObject({ error: { data: { retryAfter: seconds } } });
    expect(resultText(result)).toContain(`retry after ${seconds} s`);
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it('distinguishes invalid archive arguments, out-of-window and empty pages, and missing IDs', async () => {
  const fetch = mockFetch((url) => {
    if (url.pathname.endsWith('/show.json')) return new Response(null, { status: 404 });
    if (url.searchParams.has('archive_code')) return { error_code: 1 };
    return { response: { number_found: 2 } };
  });
  const args = { source: 'openarchieven', query: 'Ada & Bea' };
  expectInvalid(
    await runToolContract(searchRecordsTool, { ...args, offset: 10001 }),
    'restart at offset 0',
    'page_out_of_range',
  );
  expectInvalid(
    await runToolContract(searchRecordsTool, { ...args, place: 'A', event_place: 'B' }),
    'only one event-place filter',
  );
  expectInvalid(
    await runToolContract(getRecordTool, { record_id: 'https://example.org/abc:missing' }),
    'canonical URL',
  );
  expect(fetch).not.toHaveBeenCalled();
  const badArchive = await runToolContract(searchRecordsTool, { ...args, archive_code: 'missing' });
  expectInvalid(badArchive, 'genealogy_list_reference', 'unknown_reference_value');
  const empty = await runToolContract(searchRecordsTool, { ...args, offset: 2 });
  expectParity(empty);
  expect(empty.structuredContent).toMatchObject({ total: 2, records: [], has_more: false });
  expect(resultText(empty)).toContain('smaller offset');
  const missing = await runToolContract(getRecordTool, { record_id: 'abc:missing' });
  expectParity(missing);
  expect(missing.structuredContent).toMatchObject({ found: false, record_id: 'abc:missing' });
  expect(resultText(missing)).toContain('genealogy_search_records');
});

it('names the input and archive-code recovery when the archive filter or key is invalid', async () => {
  const fetch = mockFetch((url) =>
    url.pathname.endsWith('/stats/archives.json')
      ? [{ archive_code: 'far', name: 'FelixArchief' }]
      : { error_code: 1, error_description: 'Invalid archive' },
  );
  const search = await runToolContract(searchRecordsTool, {
    source: 'openarchieven',
    query: 'Ada',
    archive_code: 'UNKNOWN',
  });
  const transcript = await runToolContract(searchTranscriptionsTool, {
    query: 'Ada',
    archive_code: 'UNKNOWN',
  });
  const detail = await runToolContract(getRecordTool, { record_id: 'UNKNOWN:Fixture-17' });
  for (const [result, field] of [
    [search, 'archive_code'],
    [transcript, 'archive_code'],
    [detail, 'record_id'],
  ] as const) {
    expectInvalid(result, 'archive code', 'unknown_reference_value');
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          field,
          provider_code: 1,
          recovery: { hint: expect.stringContaining('topic=archives') },
        },
      },
    });
    expect(resultText(result)).toContain('topic=archives');
  }
  expect(fetch.mock.calls.map(([url]) => url.pathname)).toEqual([
    '/1.1/records/search.json',
    '/1.1/transcriptions/search.json',
    '/1.1/stats/archives.json',
    '/1.1/records/show.json',
  ]);
});

it('distinguishes listed archives from unverified ones only after transcription rejection', async () => {
  vi.resetModules();
  const { searchTranscriptionsTool: tool } = await import(
    '../../src/mcp-server/tools/definitions/search-transcriptions.tool.js'
  );
  let available = false;
  const fetch = mockFetch((url) => {
    if (url.pathname.endsWith('/stats/archives.json'))
      return available
        ? [{ archive_code: 'far', name: 'FelixArchief' }]
        : new Response(null, { status: 404 });
    return url.searchParams.get('archive_code') === 'ok'
      ? { response: { number_found: 0 } }
      : { error_code: 1, error_description: 'Invalid archive' };
  });
  const run = (archive_code: string) => runToolContract(tool, { query: 'Janssens', archive_code });
  expectParity(await run('ok'));
  expect(fetch).toHaveBeenCalledTimes(1);
  const uncertain = await run('far');
  expectInvalid(uncertain, 'could not be checked', 'unknown_reference_value');
  available = true;
  for (const code of ['FAR', 'far']) {
    const listed = await run(code);
    expectInvalid(listed, 'genealogy_search_records', 'transcription_archive_unavailable');
    expect(resultText(listed)).not.toContain('topic=archives');
    expect(listed.structuredContent).toMatchObject({
      error: {
        data: {
          field: 'archive_code',
          provider_code: 1,
          recovery: { hint: expect.stringContaining('genealogy_search_records') },
        },
      },
    });
  }
  expectInvalid(await run('no-such-archive'), 'topic=archives', 'unknown_reference_value');
  expect(
    fetch.mock.calls.filter(([url]) => url.pathname.endsWith('/stats/archives.json')),
  ).toHaveLength(2);
});

it('searches the transcription window and round-trips a search ID and full text', async () => {
  const pageFixture = {
    id: 'fixture-17',
    uri: 'https://www.openarchieven.nl/transcripties/toon/fixture-17',
    source_archive: { archive_code: 'abc', name: 'Fixture Archive', isil: 'NL-ABC' },
    archive_number: { nr: 4, title: 'Registers' },
    inventory_number: { nr: '17-b', url: 'https://example.org/inventory' },
    page: 21,
  };
  const snippets = ['<em>Ada Fixture</em> was mentioned'];
  const transcript = 'Full text\n````quoted mark````\nSecond line';
  const scan = 'https://example.org/scan/21';
  const fetch = mockFetch((url) => {
    expect(url.origin).toBe('https://api.openarchieven.nl');
    if (url.pathname === '/1.1/transcriptions/search.json') {
      expect(Object.fromEntries(url.searchParams)).toEqual({
        q: '"Ada Fixture" doct*',
        archive_code: 'abc',
        archive_number: '4',
        inventory_number: '17-b',
        year_start: '1880',
        year_end: '1890',
        number_show: '1',
        start: '9999',
      });
      return { response: { number_found: 10000, docs: [{ ...pageFixture, snippets }] } };
    }
    expect(url.pathname).toBe('/1.1/transcriptions/show.json');
    if (url.searchParams.get('id') === 'missing') return new Response(null, { status: 410 });
    expect(url.searchParams.get('id')).toBe('fixture-17');
    return { ...pageFixture, transcript, source_url: scan };
  });
  const args = {
    query: '"Ada Fixture" doct*',
    archive_code: 'AbC',
    archive_number: '4',
    inventory_number: '17-b',
    year_from: 1880,
    year_to: 1890,
  };
  expectInvalid(
    await runToolContract(searchTranscriptionsTool, { ...args, offset: 10000 }),
    'start below offset 10000',
    'page_out_of_range',
  );
  expectInvalid(
    await runToolContract(searchTranscriptionsTool, { query: 'Ada', inventory_number: '17-b' }),
    'both for an inventory',
  );
  expectInvalid(
    await runToolContract(getTranscriptionTool, { id: 'https://example.org/fixture-17' }),
    'canonical page URL',
  );
  expect(fetch).not.toHaveBeenCalled();
  const page = await runToolContract(searchTranscriptionsTool, {
    ...args,
    offset: 9999,
    limit: 200,
  });
  expectParity(page);
  expect(page.structuredContent).toMatchObject({
    total: 10000,
    total_is_lower_bound: true,
    offset: 9999,
    limit: 1,
    has_more: false,
    pages: [
      {
        id: 'fixture-17',
        page: '21',
        snippets,
        archive: { code: 'abc', isil: 'NL-ABC' },
        archive_number: { number: '4' },
        inventory: { number: '17-b', url: 'https://example.org/inventory' },
      },
    ],
  });
  expect(resultText(page)).toContain('10000-result search window');
  const last = await runToolContract(searchTranscriptionsTool, { ...args, offset: 9999, limit: 1 });
  expectParity(last);
  expect(last.structuredContent).toMatchObject({ has_more: false, total_is_lower_bound: true });
  expect(resultText(last)).toContain('More matches may lie beyond the search window');
  const [match] = searchTranscriptionsTool.output.parse(page.structuredContent).pages;
  if (!match) throw new Error('Search did not return the transcription ID.');
  const detail = await runToolContract(getTranscriptionTool, { id: match.id });
  expectParity(detail);
  expect(resultText(detail)).toContain(
    '\n`````\n\n[Source](<https://www.openarchieven.nl/transcripties/toon/fixture-17>)',
  );
  expect(resultText(detail)).toContain('\n[Scan](<https://example.org/scan/21>)');
  expect(detail.structuredContent).toMatchObject({
    found: true,
    id: 'fixture-17',
    text: transcript,
    scan_url: scan,
  });
  const missing = await runToolContract(getTranscriptionTool, {
    id: 'https://www.openarchieven.nl/transcripties/toon/missing',
  });
  expectParity(missing);
  expect(missing.structuredContent).toMatchObject({ found: false, id: 'missing' });
  expect(resultText(missing)).toContain('genealogy_search_transcriptions');
});

const sparsePage = {
  id: 'kronieken_932279_28',
  uri: 'https://www.openarchieven.nl/transcripties/toon/kronieken_932279_28',
  source_archive: { archive_code: 'kronieken', name: 'Local Chronicles' },
  archive_number: { nr: '1792_Brie_Klui_11', title: 'Historical yearbooks' },
  page: '28',
};

it('keeps sparse and inventoried transcription search hits in order across pages', async () => {
  mockFetch((url) => {
    expect(url.pathname).toBe('/1.1/transcriptions/search.json');
    const docs = [
      { ...sparsePage, id: 'before', inventory_number: { nr: 4 }, snippets: ['first'] },
      { ...sparsePage, snippets: ['<em>chronicle</em>'] },
      { ...sparsePage, id: 'after', inventory_number: { nr: '5-b' } },
    ];
    const offset = Number(url.searchParams.get('start'));
    const limit = Number(url.searchParams.get('number_show'));
    return { response: { number_found: docs.length, docs: docs.slice(offset, offset + limit) } };
  });
  const args = { query: 'kroniek', limit: 2 };
  const first = await runToolContract(searchTranscriptionsTool, args);
  expectParity(first);
  const output = searchTranscriptionsTool.output.parse(first.structuredContent);
  expect(output).toMatchObject({ total: 3, has_more: true, next_offset: 2 });
  expect(output.pages).toMatchObject([
    { id: 'before', inventory: { number: '4' }, snippets: ['first'] },
    {
      id: sparsePage.id,
      page: '28',
      archive: { code: 'kronieken' },
      archive_number: { number: '1792_Brie_Klui_11' },
      snippets: ['<em>chronicle</em>'],
    },
  ]);
  expect(output.pages[1]).not.toHaveProperty('inventory');
  const next = await runToolContract(searchTranscriptionsTool, {
    ...args,
    offset: output.next_offset,
  });
  expectParity(next);
  expect(next.structuredContent).toMatchObject({
    has_more: false,
    pages: [{ id: 'after', inventory: { number: '5-b' }, snippets: [] }],
  });
  const empty = await runToolContract(searchTranscriptionsTool, { ...args, offset: 4 });
  expectParity(empty);
  expect(empty.structuredContent).toMatchObject({ pages: [], has_more: false });
  expect(resultText(empty)).toContain('No pages at this offset');
});

it('reads a sparse transcription with all available citation data', async () => {
  const text = 'Complete transcription\nSecond line';
  const scan_url = 'https://kronieken.transkribus.eu/document/932279/pages/28';
  mockFetch((url) => {
    expect(url.pathname).toBe('/1.1/transcriptions/show.json');
    expect(url.searchParams.get('id')).toBe(sparsePage.id);
    return { ...sparsePage, transcript: text, source_url: scan_url };
  });
  const result = await runToolContract(getTranscriptionTool, { id: sparsePage.id });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    id: sparsePage.id,
    found: true,
    text,
    scan_url,
    url: sparsePage.uri,
    page: '28',
    archive: { name: 'Local Chronicles', code: 'kronieken' },
    archive_number: { number: '1792_Brie_Klui_11', title: 'Historical yearbooks' },
  });
  expect(result.structuredContent).not.toHaveProperty('inventory');
});

it.each([null, {}, { nr: false }])('still rejects malformed inventory %j', async (inventory) => {
  mockFetch((url) => {
    const page = { ...sparsePage, inventory_number: inventory };
    return url.pathname.endsWith('/show.json')
      ? { ...page, transcript: 'Text' }
      : { response: { number_found: 1, docs: [page] } };
  });
  const results = await Promise.all([
    runToolContract(searchTranscriptionsTool, { query: 'kroniek' }),
    runToolContract(getTranscriptionTool, { id: sparsePage.id }),
  ]);
  for (const result of results) {
    expect(result).toMatchObject({ isError: true });
    expect(resultText(result)).toContain('inventory_number');
  }
});

it('normalizes displayed search text and round-trips the Dutch and English source labels', async () => {
  vi.resetModules();
  const { searchRecordsTool: isolatedSearchTool } = await import(
    '../../src/mcp-server/tools/definitions/search-records.tool.js'
  );
  const id = 'wfa:256C354E-AA0C-4922-BBEB-885A31B4B591';
  const publicRecordUrl = `https://www.openarchieven.nl/${id}?a=1&amp;b=2`;
  mockFetch((url) => {
    if (url.pathname.endsWith('/stats/sources.json'))
      return [
        {
          sourcetype: 'Bidprentjesverzameling',
          sourcetypeenglish: 'Prayer card collection',
          count: 10643901,
        },
      ];
    expect(url.pathname).toBe('/1.1/records/search.json');
    expect(url.searchParams.get('sourcetype')).toBe('Bidprentjesverzameling');
    return {
      response: {
        number_found: 1,
        docs: [
          {
            archive_code: 'wfa',
            identifier: '256C354E-AA0C-4922-BBEB-885A31B4B591',
            pid: 'person-1',
            personname: '<br/><span title=">"><b>Jantje</b></span> Keizer',
            archive: 'Archief &amp; collectie',
            archive_org: 'A  &  B',
            _relationtype: '<i>Kind</i>',
            _eventtype: 'Do&#111;p',
            eventplace: ['Noord&#x2011;Holland', 'Dorp<br>Centrum'],
            sourcetype: 'Bidprentjes&shy;verzameling',
            url: publicRecordUrl,
          },
        ],
      },
    };
  });
  const search = (source_type: string) =>
    runToolContract(isolatedSearchTool, {
      source: 'openarchieven',
      last_name: 'Keizer',
      source_type,
    });
  const english = await search('Prayer card collection');
  expectParity(english);
  const { records } = isolatedSearchTool.output.parse(english.structuredContent);
  expect(records).toMatchObject([
    {
      record_id: id,
      record_type: 'Doop',
      url: publicRecordUrl,
      persons: [{ name: 'Jantje Keizer', role: 'Kind' }],
      event_place: 'Noord‑Holland, Dorp Centrum',
      details: {
        source_type: 'Bidprentjesverzameling',
        archive: 'Archief & collectie',
        institution: 'A  &  B',
        role_en: 'Child',
        event_type_en: 'Baptism',
        pid: 'person-1',
      },
    },
  ]);
  const displayed = records[0]?.details?.source_type;
  if (typeof displayed !== 'string') throw new Error('Expected a source type string.');
  for (const variant of [
    'Bidprentjes&shy;verzameling',
    'Bidprentjes\u00adverzameling',
    displayed,
  ]) {
    const result = await search(variant);
    expectParity(result);
    expect(result.structuredContent).toEqual(english.structuredContent);
  }
});

it('cleans displayed A2A names and resolves a prefixed source type without a catalog request', async () => {
  vi.resetModules();
  const { getRecordTool: isolatedGetRecordTool } = await import(
    '../../src/mcp-server/tools/definitions/get-record.tool.js'
  );
  const name_parts = { PersonNameFirstName: '<br/>Jantje', PersonNameLastName: 'Keizer' };
  const Source = {
    SourceType: 'other:Bidprentjesverzameling',
    SourceReference: {
      InstitutionName: '<strong>Archief</strong> &amp; collectie',
      Collection: 'Déjà  vu',
    },
  };
  const fetch = mockFetch((url) => {
    expect(url.pathname).toBe('/1.1/records/show.json');
    return {
      Source,
      Person: [
        { '@pid': 'P1', PersonName: name_parts },
        { '@pid': 'P2', PersonName: 'A  &  B < 3' },
      ],
    };
  });
  const result = await runToolContract(isolatedGetRecordTool, { record_id: 'wfa:fixture' });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    citation: {
      type: { value: 'other:Bidprentjesverzameling', label_en: 'Prayer card collection' },
      institution: 'Archief & collectie',
      collection: 'Déjà  vu',
      source_metadata: {
        SourceReference: { InstitutionName: Source.SourceReference.InstitutionName },
      },
    },
    persons: [
      { id: 'P1', name: 'Jantje Keizer', name_parts },
      { id: 'P2', name: 'A  &  B < 3', name_parts: 'A  &  B < 3' },
    ],
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('keeps source provenance out of both primary and additional event remarks', async () => {
  const Source = { SourceRemark: { '@Key': 'Provenance', Value: 'A2Acollection' } };
  const genuineRemarks = [
    { '@Key': 'Note', Value: '<i>Known</i> event detail' },
    { '@Key': 'Link', Value: 'https://example.org/?x=1&amp;y=2' },
  ];
  const eventPlace = { Country: 'Nederland', Place: 'Noord&#x2011;Holland' };
  mockFetch(() => ({
    Source,
    Event: [
      { '@eid': 'E1', EventType: 'Huwelijk' },
      { '@eid': 'E2', EventType: 'Geboorte' },
      {
        '@eid': 'E3',
        EventType: 'Overlijden',
        EventPlace: eventPlace,
        EventRemark: genuineRemarks,
      },
    ],
  }));
  const result = await runToolContract(getRecordTool, { record_id: 'nha:fixture' });
  expectParity(result);
  const detail = getRecordTool.output.parse(result.structuredContent);
  expect(detail.event?.remarks).toBeUndefined();
  expect(detail.additional_events?.[0]?.remarks).toBeUndefined();
  expect(detail.additional_events?.[1]).toMatchObject({
    remarks: [{ '@Key': 'Note', Value: 'Known event detail' }, genuineRemarks[1]],
    place: { Country: 'Nederland', Place: 'Noord‑Holland' },
    attributes: { EventPlace: eventPlace, EventRemark: genuineRemarks },
  });
  expect(detail.citation?.source_metadata).toEqual(Source);
});

it('keeps the location of the source document out of the death event', async () => {
  const Source = { SourceType: 'other:Dossier', SourcePlace: { Place: 'USA' } };
  mockFetch(() => ({
    Source,
    Event: [
      { EventType: 'Overlijden' },
      { EventType: 'Geboorte', EventPlace: { Place: 'Leiden' } },
    ],
  }));
  const result = await runToolContract(getRecordTool, { record_id: 'rtr:fixture' });
  expectParity(result);
  const detail = getRecordTool.output.parse(result.structuredContent);
  expect(detail.event?.place).toBeUndefined();
  expect(detail.additional_events?.[0]?.place).toEqual({ Place: 'Leiden' });
  expect(detail.citation?.source_metadata).toEqual({ SourcePlace: Source.SourcePlace });
});

it('preserves word boundaries and unfinished literal text in archival remarks', async () => {
  const remarks = [
    'Notes: <h2>Born</h2><h3>Leiden</h3>',
    '<pre>first</pre><section>second</section>',
    '<b>Names</b> <unknown date',
    'Before <circa year=1875',
  ];
  mockFetch(() => ({ Source: {}, Event: [{ EventRemark: remarks }] }));
  const result = await runToolContract(getRecordTool, { record_id: 'wfa:fixture' });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    event: {
      remarks: [
        'Notes: Born Leiden',
        'first second',
        'Names <unknown date',
        'Before <circa year=1875',
      ],
      attributes: { EventRemark: remarks },
    },
  });
});

it('surfaces normalized citation book/document_number/folio and person age/profession/residence/remarks (#33)', async () => {
  mockFetch(() => ({
    Source: {
      SourceType: 'Bevolkingsregister',
      SourceReference: {
        InstitutionName: 'Regionaal Historisch Centrum Eindhoven',
        Book: 'Geboorteregister Zundert 1853',
        DocumentNumber: '29',
        Folio: '112',
      },
    },
    Person: [
      {
        '@pid': 'P1',
        PersonName: { PersonNameFirstName: 'Jan', PersonNameLastName: 'Jansen' },
        Age: { PersonAgeLiteral: '24' },
        Profession: 'werktuigkundig ingenieur',
        Residence: { Place: 'Nuenen' },
        PersonRemark: [
          {
            '@Key': 'Details',
            Value:
              'Volgnummer: 1<br/>Adres: de Berg F 523<br/>Burg.Staat: gehuwd<br/>Rel.Hfd.Gezin: Hoofd(bewoner)',
          },
        ],
      },
      {
        '@pid': 'P2',
        PersonName: 'Pieter Pieters',
        PersonRemark: { '@Key': 'Adres', Value: 'Adres: Amsterdam &amp; Omstreken' },
      },
    ],
  }));
  const result = await runToolContract(getRecordTool, { record_id: 'rhe:fixture-33' });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    citation: {
      book: 'Geboorteregister Zundert 1853',
      document_number: '29',
      folio: '112',
    },
    persons: [
      {
        id: 'P1',
        age: '24',
        profession: 'werktuigkundig ingenieur',
        residence: 'Nuenen',
        remarks: [
          {
            key: 'Details',
            value:
              'Volgnummer: 1\nAdres: de Berg F 523\nBurg.Staat: gehuwd\nRel.Hfd.Gezin: Hoofd(bewoner)',
          },
        ],
      },
      {
        id: 'P2',
        remarks: [{ key: 'Adres', value: 'Adres: Amsterdam & Omstreken' }],
      },
    ],
  });
  const parsed = getRecordTool.output.parse(result.structuredContent);
  expect(parsed.persons?.[1]?.age).toBeUndefined();
  expect(parsed.persons?.[1]?.profession).toBeUndefined();
  expect(parsed.persons?.[1]?.residence).toBeUndefined();
});

it('reads an age recorded in units when the archive gives no literal age (#48)', async () => {
  const ages: [attributes: unknown, age: string | undefined][] = [
    [{ PersonAgeYears: '28' }, '28'],
    [{ PersonAgeYears: '12½' }, '12½'],
    [{ PersonAgeLiteral: '72 jaar', PersonAgeYears: '72' }, '72 jaar'],
    [{ PersonAgeLiteral: '', PersonAgeYears: '40' }, '40'],
    [{ PersonAgeMonths: '3' }, '3 months'],
    [{ PersonAgeWeeks: '1' }, '1 week'],
    [{ PersonAgeYears: '1', PersonAgeMonths: '6', PersonAgeDays: '' }, '1 year, 6 months'],
    ['35', '35'],
    [{ PersonAgeYears: '' }, undefined],
    [undefined, undefined],
  ];
  mockFetch(() => ({
    Source: {},
    Person: ages.map(([Age], index) => ({ '@pid': `P${index}`, PersonName: 'Jan', Age })),
  }));
  const result = await runToolContract(getRecordTool, { record_id: 'rhl:fixture-48' });
  expectParity(result);
  const { persons } = getRecordTool.output.parse(result.structuredContent);
  expect(persons?.map((person) => person.age)).toEqual(ages.map(([, age]) => age));
});

it('normalizes Open Archives place casing, retries on zero hits with a notice, and warns about archive spelling (#36)', async () => {
  expect(normalizeArchivePlace('BERGEN OP ZOOM')).toBe('Bergen op Zoom');
  expect(normalizeArchivePlace('bergen op zoom')).toBe('Bergen op Zoom');
  expect(normalizeArchivePlace('etten-leur')).toBe('Etten-Leur');
  expect(normalizeArchivePlace('capelle aan den ijssel')).toBe('Capelle aan den IJssel');
  expect(normalizeArchivePlace("'s-gravenhage")).toBe("'s-Gravenhage");
  expect(normalizeArchivePlace('’s-Gravenhage')).toBe("'s-Gravenhage");
  expect(normalizeArchivePlace('Kerkelijke gemeente Wildervank')).toBe(
    'Kerkelijke gemeente Wildervank',
  );
  expect(normalizeArchivePlace('Leiden, Hooglandse Kerk')).toBe('Leiden, Hooglandse Kerk');
  expect(normalizeArchivePlace('ZUNDERT')).toBe('Zundert');
  expect(normalizeArchivePlace('uden c.a.')).toBe('Uden c.a.');

  // Mixed-case comma place retries stripped/re-cased form on 0 hits, with notice.
  const sentPlaces: Array<string | null> = [];
  const fetch = mockFetch((url) => {
    const ep = url.searchParams.get('eventplace');
    sentPlaces.push(ep);
    if (ep === 'Zundert') {
      return {
        response: {
          number_found: 1,
          docs: [{ archive_code: 'bhi', identifier: '1', personname: 'Vincent van Gogh' }],
        },
      };
    }
    return { response: { number_found: 0, docs: [] } };
  });
  const retried = await runToolContract(searchRecordsTool, {
    source: 'openarchieven',
    last_name: 'van Gogh',
    event_place: 'Zundert, Noord-Brabant',
  });
  expectParity(retried);
  expect(sentPlaces).toEqual(['Zundert, Noord-Brabant', 'Zundert']);
  expect(retried.structuredContent).toMatchObject({
    total: 1,
    notices: ['Retried place search with event_place "Zundert".'],
  });

  // Skip retry when fallback equals the first attempt, and emit exact-spelling notice on 0 hits.
  sentPlaces.length = 0;
  const empty = await runToolContract(searchRecordsTool, {
    source: 'openarchieven',
    last_name: 'van Gogh',
    event_place: 'Den Haag',
  });
  expectParity(empty);
  expect(sentPlaces).toEqual(['Den Haag']);
  expect(empty.structuredContent).toMatchObject({
    total: 0,
    notices: expect.arrayContaining([
      "Open Archives matches place names strictly as spelled and capitalized by the holding archive (for example, 's-Gravenhage rather than Den Haag).",
    ]),
  });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('returns transcription facets from search and full scopes from browse.json for query="*" without years (#32)', async () => {
  const fiftyBuckets = Array.from({ length: 50 }, (_, i) => ({
    archive_code: `a${i}`,
    name: `Archive ${i}`,
    count: 50 - i,
  }));
  const fiftyFiveBrowse = Array.from({ length: 55 }, (_, i) => ({
    archive_code: `a${i}`,
    name: `Archive ${i}`,
    count: 55 - i,
  }));
  let browseFails = false;
  const fetch = mockFetch((url) => {
    if (url.pathname === '/1.1/transcriptions/browse.json') {
      if (browseFails) return new Response(null, { status: 503 });
      if (url.searchParams.has('archive_number')) {
        return {
          response: {
            level: 3,
            docs: [{ nr: '10', title: 'Inv 10', count: 12, url: 'https://example.org/inv/10' }],
          },
        };
      }
      return { response: { level: 1, docs: fiftyFiveBrowse } };
    }
    expect(url.pathname).toBe('/1.1/transcriptions/search.json');
    if (url.searchParams.has('inventory_number')) {
      return {
        response: {
          number_found: 1,
          docs: [sparsePage],
          facets: { inventory_number: [{ nr: '10', title: 'Inv 10', count: 1 }] },
        },
      };
    }
    return {
      response: {
        number_found: 200,
        docs: [sparsePage],
        facets: { source_archive: fiftyBuckets },
      },
    };
  });

  // Search with a word uses search.json facets and adds the 50-bucket notice when 50 buckets arrive.
  const wordSearch = await runToolContract(searchTranscriptionsTool, { query: 'kroniek' });
  expectParity(wordSearch);
  expect(wordSearch.structuredContent).toMatchObject({
    facets: {
      level: 'archive',
      buckets: expect.arrayContaining([{ code: 'a0', name: 'Archive 0', count: 50 }]),
    },
    notices: expect.arrayContaining([
      'Facet counts return at most 50 scopes, largest first; smaller scopes may be omitted.',
    ]),
  });

  // query="*" without years calls browse.json in parallel, returning >50 buckets without the 50-bucket notice.
  const browseAll = await runToolContract(searchTranscriptionsTool, { query: '*' });
  expectParity(browseAll);
  const browseData = searchTranscriptionsTool.output.parse(browseAll.structuredContent);
  expect(browseData.facets?.level).toBe('archive');
  expect(browseData.facets?.buckets).toHaveLength(55);
  expect(browseData.notices).not.toContain(
    'Facet counts return at most 50 scopes, largest first; smaller scopes may be omitted.',
  );

  // Inventory-level browse carries url without duplicating facet URLs in the markdown citation footer.
  const browseInv = await runToolContract(searchTranscriptionsTool, {
    query: '*',
    archive_code: 'abc',
    archive_number: '1',
  });
  expectParity(browseInv);
  expect(browseInv.structuredContent).toMatchObject({
    facets: {
      level: 'inventory',
      buckets: [{ number: '10', title: 'Inv 10', count: 12, url: 'https://example.org/inv/10' }],
    },
  });
  expect(resultText(browseInv)).not.toContain('[Source](<https://example.org/inv/10>)');

  // query="*" WITH years does not call browse.json and keeps search.json facets.
  const callsBeforeYears = fetch.mock.calls.length;
  const withYears = await runToolContract(searchTranscriptionsTool, {
    query: '*',
    year_from: 1800,
  });
  expectParity(withYears);
  expect(fetch.mock.calls.slice(callsBeforeYears).map(([u]) => u.pathname)).toEqual([
    '/1.1/transcriptions/search.json',
  ]);

  // Transient browse.json failure makes one attempt (no retry) and degrades cleanly to search.json facets.
  browseFails = true;
  const callsBeforeDegraded = fetch.mock.calls.length;
  const degraded = await runToolContract(searchTranscriptionsTool, { query: '*' });
  expectParity(degraded);
  expect(
    searchTranscriptionsTool.output.parse(degraded.structuredContent).facets?.buckets,
  ).toHaveLength(50);
  expect(
    fetch.mock.calls
      .slice(callsBeforeDegraded)
      .filter(([u]) => u.pathname === '/1.1/transcriptions/browse.json'),
  ).toHaveLength(1);

  // All three location filters omit facets.
  const scoped = await runToolContract(searchTranscriptionsTool, {
    query: '*',
    archive_code: 'abc',
    archive_number: '1',
    inventory_number: '10',
  });
  expectParity(scoped);
  expect(scoped.structuredContent).not.toHaveProperty('facets');

  // If search.json rejects, the sibling browse.json request is aborted before the call returns.
  let browseSignal: AbortSignal | undefined;
  vi.stubGlobal('fetch', (url: URL, options: RequestInit) => {
    if (url.pathname === '/1.1/transcriptions/browse.json') {
      browseSignal = options.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
          once: true,
        });
      });
    }
    return Promise.resolve(Response.json({ error_code: 1, error_description: 'Invalid archive' }));
  });
  const rejected = await runToolContract(searchTranscriptionsTool, {
    query: '*',
    archive_code: 'bad',
  });
  expectInvalid(rejected, 'archive code', 'unknown_reference_value');
  expect(browseSignal?.aborted).toBe(true);
});

it('normalizes transcription punctuation, hyphens, and curly quotes, and short-circuits empty queries (#39, #42)', async () => {
  expect(normalizeTranscriptionQuery('Etten-Leur')).toEqual({
    query: '"Etten Leur"',
    joined: ['EttenLeur'],
    empty: false,
  });
  expect(normalizeTranscriptionQuery('1606-1669')).toEqual({
    query: '"1606 1669"',
    joined: ['16061669'],
    empty: false,
  });
  expect(normalizeTranscriptionQuery('“Rembrandt van Rijn”')).toEqual({
    query: '"Rembrandt van Rijn"',
    joined: [],
    empty: false,
  });
  expect(normalizeTranscriptionQuery('Etten-Leur*')).toEqual({
    query: 'Etten Leur*',
    joined: [],
    empty: false,
  });
  expect(normalizeTranscriptionQuery('"Etten-Leur"')).toEqual({
    query: '"Etten Leur"',
    joined: [],
    empty: false,
  });
  // Must remain unchanged:
  for (const unchanged of ['Oud(Gastel', 'Oud:Gastel', '*', "'s Gravenhage", 'St. Jan']) {
    expect(normalizeTranscriptionQuery(unchanged)).toMatchObject({
      query: unchanged,
      empty: false,
    });
  }
  // Punctuation-only queries (except lone *) short-circuit without calling upstream.
  const fetch = mockFetch(() => ({ response: { number_found: 10000, docs: [] } }));
  for (const blankQuery of ['---', '()', '!!!', '/', '**', '.']) {
    const empty = await runToolContract(searchTranscriptionsTool, { query: blankQuery });
    expectParity(empty);
    expect(empty.structuredContent).toMatchObject({
      total: 0,
      pages: [],
      notices: [
        'The query has no word to search for. Supply at least one word, or * to list every page of an inventory.',
      ],
    });
  }
  expect(fetch).not.toHaveBeenCalled();

  // Hyphenated query sends phrase and emits joined-spelling notice.
  const hyphenated = await runToolContract(searchTranscriptionsTool, { query: 'Etten-Leur' });
  expectParity(hyphenated);
  expect(fetch.mock.calls[0]?.[0].searchParams.get('q')).toBe('"Etten Leur"');
  expect(hyphenated.structuredContent).toMatchObject({
    notices: expect.arrayContaining([
      'Query was searched as "Etten Leur". Search EttenLeur directly if the text prints it without a separator.',
    ]),
  });

  // Cross-field reason checks (#42).
  expectInvalid(
    await runToolContract(searchTranscriptionsTool, { query: 'Ada', archive_number: '4' }),
    'archive code',
    'archive_scope_required',
  );
  expectInvalid(
    await runToolContract(searchTranscriptionsTool, {
      query: 'Ada',
      year_from: 1900,
      year_to: 1850,
    }),
    'no later',
    'reversed_years',
  );
  expectInvalid(
    await runToolContract(getRecordTool, { record_id: 'invalid-id' }),
    'archive_code:identifier',
    'invalid_identifier',
  );
  expectInvalid(
    await runToolContract(getTranscriptionTool, { id: 'https://example.org/bad' }),
    'canonical page URL',
    'invalid_identifier',
  );
});

/** Microseconds of this thread's own CPU time across `runs` calls. */
function threadCpu(run: () => unknown, runs = 1) {
  const start = process.threadCpuUsage();
  for (let call = 0; call < runs; call++) run();
  const end = process.threadCpuUsage();
  return end.user - start.user + (end.system - start.system);
}

const linearShapes = {
  combining_marks: (n: number) => `a${'\u0301'.repeat(n / 2)}${'\u0316'.repeat(n / 2)}`,
  long_line_break: (n: number) => `${'a-b '.repeat(n / 4)}\ny`,
  breaks_throughout: (n: number) => `x${'  \r\n'.repeat(n / 4)}x`,
  hyphens_and_quotes: (n: number) => `“${'a-'.repeat(n / 4)}” ${'b/'.repeat(n / 4)}`,
};

it.each(Object.entries(linearShapes))(
  'normalizes transcription queries and archive places in linear thread CPU time for %s',
  (_shape, make) => {
    const small = make(5_000);
    for (let n = 10_000; n <= 320_000; n *= 2) {
      const large = make(n);
      let baseQ = Infinity;
      let cpuQ = Infinity;
      let baseP = Infinity;
      let cpuP = Infinity;
      for (let pair = 0; pair < 3; pair++) {
        baseQ = Math.min(baseQ, threadCpu(() => normalizeTranscriptionQuery(small), 2) / 2);
        cpuQ = Math.min(
          cpuQ,
          threadCpu(() => normalizeTranscriptionQuery(large)),
        );
        baseP = Math.min(baseP, threadCpu(() => normalizeArchivePlace(small), 2) / 2);
        cpuP = Math.min(
          cpuP,
          threadCpu(() => normalizeArchivePlace(large)),
        );
      }
      expect(cpuQ, `query ${n} chars`).toBeLessThan(30_000 + 4 * n);
      expect(cpuQ / baseQ, `query ${n} chars`).toBeLessThan((4 * n) / 5_000);
      expect(cpuP, `place ${n} chars`).toBeLessThan(30_000 + 4 * n);
      expect(cpuP / baseP, `place ${n} chars`).toBeLessThan((4 * n) / 5_000);
    }
  },
  0,
);
