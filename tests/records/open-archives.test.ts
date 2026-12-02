/** @fileoverview Open Archives search, detail, pagination and cache behavior through MCP. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { getRecordTool } from '../../src/mcp-server/tools/definitions/get-record.tool.js';
import { getTranscriptionTool } from '../../src/mcp-server/tools/definitions/get-transcription.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { searchTranscriptionsTool } from '../../src/mcp-server/tools/definitions/search-transcriptions.tool.js';
import { expectInvalid, expectParity, mockFetch, resultText } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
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
            { '@eid': 'E1', EventType: 'Doop' },
            { '@eid': 'E2', EventType: 'Geboorte' },
          ],
          RelationEP: [
            { PersonKeyRef: 'P1', EventKeyRef: 'E2', RelationType: 'other:Kind' },
            { PersonKeyRef: 'unresolved', EventKeyRef: 'E1', RelationType: 'Vader' },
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
    archive_code: 'abc',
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
      institution: 'Fixture Archive',
      collection: 'Baptisms',
      registry_number: '17',
      scan_url: scan,
      links: [scan, viewer],
    },
    event: { id: 'E1', place: { Place: 'Fixture County' } },
    additional_events: [{ id: 'E2', type: { value: 'Geboorte' } }],
    persons: [
      { id: 'P1', name: 'Ada Fixture', roles: [{ value: 'other:Kind', label_en: 'Child' }] },
    ],
    relations: [
      { EventKeyRef: 'E2' },
      { PersonKeyRef: 'unresolved' },
      { PersonKeyRef2: 'unresolved' },
    ],
  });
  expect(fetch).toHaveBeenCalledTimes(3);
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
        { '@eid': 'E1', EventDate: eventDate },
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
      place: { Place: 'Holding place' },
      attributes: { EventDate: eventDate },
    },
    additional_events: [{ date: { raw: '1892-02-09', year: 1892, month: 2, day: 9 } }],
    persons: [
      {
        id: 'P1',
        birth_date: { raw: 'omstreeks 1880', year: 1880 },
        birth_place: { Place: 'Birth village' },
        roles: [{ value: 'Kind', label_en: 'Child' }],
        attributes: { BirthDate: birth, BirthPlace: { Place: 'Birth village' } },
      },
      {
        id: 'P2',
        birth_date: { raw: 'voor 1881' },
        roles: [{ value: 'Getuige', label_en: 'Witness' }],
      },
    ],
    relations: [{ EventKeyRef: 'E1' }, { PersonKeyRef: 'Missing' }, { EventKeyRef: 'E2' }],
  });
  expect(resultText(result).match(/Holding place/g)).toHaveLength(2);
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

it.each(['120', 'Sun, 06 Nov 1994 08:49:37 GMT'])(
  'preserves valid provider retry advice %s',
  async (value) => {
    mockFetch(() => new Response(null, { status: 403, headers: { 'Retry-After': value } }));
    const result = await runToolContract(searchRecordsTool, {
      source: 'openarchieven',
      last_name: 'Fixture',
    });
    expect(result.structuredContent).toMatchObject({ error: { data: { retryAfter: value } } });
    expect(resultText(result)).toContain(value);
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
    await runToolContract(searchRecordsTool, { ...args, relation_type: 'Unknown role' }),
    'topic=relation_types',
    'unknown_reference_value',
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
    archive_code: 'abc',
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
