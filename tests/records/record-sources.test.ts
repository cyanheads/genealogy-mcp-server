/** @fileoverview Region names in places, and record sources whose response cannot be used. */
import { JsonRpcErrorCode, timeout } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { getRecordTool } from '../../src/mcp-server/tools/definitions/get-record.tool.js';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { recordProviders } from '../../src/services/genealogy/record-providers.js';
import {
  recordSource,
  recordSources,
  resolveRecordPlace,
} from '../../src/services/genealogy/search-records.js';
import { unavailableHint } from '../../src/services/genealogy/upstream.js';
import * as mirror from '../../src/services/mirror/mirror-service.js';
import { expectParity, mockFetch, resultText } from './fixtures.js';

beforeEach(() => {
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'false');
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'http');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const place = (source: string, value: string) =>
  resolveRecordPlace(recordSource(source).descriptor, value);

it('registers every source once, under a page cap of 2,000 rows or fewer', () => {
  const ids = recordProviders.flatMap(({ sources }) => sources.map((s) => s.descriptor.id));
  expect(new Set(ids).size).toBe(ids.length);
  expect(recordSources.map(({ id }) => id)).toEqual(ids);
  for (const id of ids) {
    expect(recordSource(id).pageLimit).toBeGreaterThan(0);
    expect(recordSource(id).pageLimit).toBeLessThanOrEqual(2000);
  }
});

it.each([
  ['ct_deaths', 'Hartford', 'Hartford'],
  ['ct_deaths', 'Hartford, CT', 'Hartford'],
  ['ct_deaths', 'Hartford, Connecticut, U.S.A.', 'Hartford'],
  // A town that shares another state's name is still a town.
  ['ct_deaths', 'Washington, Connecticut', 'Washington'],
  ['ct_deaths', 'Hartford, VT', 'Hartford, VT'],
  ['nj_deaths', 'Newark, NJ', 'Newark'],
  ['nj_deaths', 'PA', 'PA'],
  ['mn_deaths', 'Duluth, MN, USA', 'Duluth'],
  ['mn_deaths', 'St. Paul, WI', 'St. Paul, WI'],
  ['ny_deaths_pre1957', 'New York, NY', 'New York'],
  ['ny_deaths_pre1957', 'New York, NY, USA', 'New York'],
  ['ny_deaths_pre1957', 'Albany, New York', 'Albany'],
  ['ny_deaths_pre1957', 'Albany, NY', 'Albany'],
  ['va_gravesites', 'Arlington, VA', 'Arlington, VA'],
  ['nyc_deaths', 'Brooklyn, NY, USA', 'Kings'],
  ['openarchieven', 'Gent, Belgium', 'Gent, Belgium'],
  ['ns_births', 'New Glasgow, Pictou County, Nova Scotia', 'New Glasgow, Pictou County'],
  ['calgary_burials', 'Queens Park, Calgary, AB, Canada', 'Queens Park'],
  ['winnipeg_burials', 'Brookside, Winnipeg, MB', 'Brookside'],
  ['canberra_burials', 'Woden, Canberra, ACT, Australia', 'Woden'],
  ['es_catalonia_trials', 'Lérida, Spain', 'Lérida'],
  ['se_births', 'Bräcke, Jämtland, Sweden', 'Bräcke, Jämtland'],
  ['vic_probate', 'Ballarat, VIC, Australia', 'Ballarat'],
  ['be_seneffe_births', 'Feluy, Hainaut, Belgium', 'Feluy, Hainaut'],
  ['be_namur_burials', 'Flawinne, Namur, Wallonie', 'Flawinne'],
  ['ne_deaths', 'Douglas, NE, USA', 'Douglas'],
  ['oh_births', 'Cleveland, OH', 'Cleveland'],
  ['sd_births', 'Sioux Falls, South Dakota', 'Sioux Falls'],
  ['nsw_estates', 'Marrickville, NSW, Australia', 'Marrickville'],
  ['nsw_convicts', 'Parramatta, New South Wales', 'Parramatta'],
  ['de_ww1_casualties', 'Berlin, Germany', 'Berlin'],
  ['es_basque_civil_war', 'Bilbao, Basque Country, Spain', 'Bilbao'],
  ['ro_war_dead', 'Iași, Romania', 'Iași'],
  ['za_cape_opgaaf', 'Stellenbosch, Cape Colony, South Africa', 'Stellenbosch'],
])('reads %s place %j as %j', (source, given, expected) => {
  expect(place(source, given)).toEqual({ place: expected });
});

it.each([
  ['ct_deaths', 'Connecticut'],
  ['ct_marriages', 'CT, USA'],
  ['vt_deaths', 'vermont'],
  ['va_gravesites', 'United States'],
  ['ns_deaths', 'Nova Scotia, Canada'],
  ['calgary_burials', 'Calgary, AB'],
  ['winnipeg_burials', 'Winnipeg, Manitoba'],
  ['canberra_burials', 'Canberra, ACT'],
  ['es_catalonia_trials', 'Catalunya, España'],
  ['se_marriages', 'Sweden'],
  ['vic_inquests', 'Victoria, Australia'],
  ['be_namur_burials', 'Namur'],
  ['ne_deaths', 'Nebraska'],
  ['oh_births', 'OH, USA'],
  ['sd_births', 'South Dakota'],
  ['nsw_estates', 'New South Wales'],
  ['nj_deaths', 'NJ'],
  ['nj_deaths', 'New Jersey'],
  ['nj_deaths', 'NJ, USA'],
  ['nj_deaths', 'USA'],
  ['mn_deaths', 'MN'],
  ['mn_deaths', 'Minnesota'],
  ['mn_deaths', 'MN, USA'],
  ['mn_deaths', 'USA'],
  ['mn_deaths', 'United States'],
  ['ny_deaths_pre1957', 'NY'],
  ['ny_deaths_pre1957', 'NY, USA'],
  ['ny_deaths_pre1957', 'New York State'],
  ['ny_deaths_pre1957', 'USA'],
  ['ny_deaths_pre1957', 'United States'],
  ['es_basque_civil_war', 'Euskadi, Spain'],
  ['za_cape_opgaaf', 'Cape of Good Hope, South Africa'],
  ['de_ww1_casualties', 'Deutschland'],
  ['ro_war_dead', 'Romania'],
])('searches all of %s for %j and says so', (source, given) => {
  expect(place(source, given)).toEqual({
    place: undefined,
    notice: `${given} covers every ${source} record, so the search ran without a place filter.`,
  });
});

it.each(['New York', 'New York, USA'])(
  'keeps ny_deaths_pre1957 place %j as New York with a whole-state disambiguation notice',
  (given) => {
    const resolved = place('ny_deaths_pre1957', given);
    expect(resolved).toMatchObject({
      place: 'New York',
      notice: expect.stringContaining('omit place or pass NY'),
    });
  },
);

it('drops the place filter for a whole state and carries the notice to the caller', async () => {
  const wheres: string[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    wheres.push(url.searchParams.get('$where') ?? '');
    return url.searchParams.get('$select')?.startsWith('count(')
      ? [{ matches: '1' }]
      : [{ firstname: 'ADA', lastname: 'FIXTURE', date: '1901-02-03', city: 'HARTFORD' }];
  });
  const whole = await runToolContract(searchRecordsTool, {
    source: 'ct_deaths',
    last_name: 'Fixture',
    place: 'Connecticut',
  });
  expectParity(whole);
  expect(whole.structuredContent).toMatchObject({
    total: 1,
    notices: [
      'Connecticut covers every ct_deaths record, so the search ran without a place filter.',
    ],
  });
  expect(wheres).toHaveLength(2);
  for (const where of wheres) expect(where).not.toContain('upper(city)');
});

it.each([
  [
    'a rejected request',
    () => new Response('No such column', { status: 400 }),
    'upstream_rejected',
  ],
  ['a missing dataset', () => new Response('Not found', { status: 404 }), 'upstream_rejected'],
  ['a changed layout', () => [{ matches: 12 }], 'invalid_response'],
  ['a page that is not JSON', () => new Response('<html>'), 'invalid_response'],
])(
  'reports %s from one record source as unavailable and keeps the others',
  async (_case, reply, reason) => {
    mockFetch((url) => {
      if (url.origin === 'https://api.wikitree.com')
        return [{ status: 0, start: 0, limit: 10, total: 0, matches: [] }];
      if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
      if (url.pathname === '/resource/vafa-pf2s.json') return reply();
      return url.searchParams.get('$select')?.startsWith('count(') ? [{ matches: '0' }] : [];
    });
    const result = await runToolContract(findPersonTool, {
      last_name: 'Fixture',
      country: 'US',
      birth_year: 1890,
      death_year: 1960,
    });
    expectParity(result);
    const { records } = findPersonTool.output.parse(result.structuredContent);
    expect(records.find(({ source }) => source === 'ny_deaths')).toEqual({
      source: 'ny_deaths',
      status: 'unavailable',
      reason,
    });
    expect(records.find(({ source }) => source === 'ct_deaths')).toMatchObject({
      status: 'ok',
      total: 0,
    });
  },
);

it('folds composed and decomposed accents alike in names and places', async () => {
  const wheres: string[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return new Response(null, { status: 404 });
    const where = url.searchParams.get('$where') ?? '';
    if (!url.searchParams.get('$select')?.startsWith('count(')) return [];
    wheres.push(where);
    return [{ matches: '0' }];
  });
  for (const last_name of ['Müller'.normalize('NFC'), 'Müller'.normalize('NFD')])
    await runToolContract(searchRecordsTool, { source: 'ct_deaths', last_name });
  expect(wheres).toHaveLength(2);
  for (const where of wheres) expect(where).toContain("'MULLER'");
  expect(place('ct_deaths', 'Hartford, Connecti\u0301cut')).toEqual({ place: 'Hartford' });
});

it('keeps folding cheap for a long name and a long place', async () => {
  mockFetch((url) =>
    url.searchParams.get('$select')?.startsWith('count(') ? [{ matches: '0' }] : [],
  );
  const long = `a${'\u0301\u0323'.repeat(10_000)}`;
  const before = process.cpuUsage();
  const result = await runToolContract(searchRecordsTool, {
    source: 'ct_deaths',
    last_name: long,
    place: long,
  });
  const { user } = process.cpuUsage(before);
  expectParity(result);
  expect(user / 1000).toBeLessThan(1000);
}, 0);

it('forwards a kept recorded-place notice on both search_records and find_person without duplicating or falsely triggering on New York, NY', async () => {
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  const lookup = vi.spyOn(mirror, 'searchMirror').mockImplementation(async (query) => ({
    ...query,
    total: 0,
    has_more: false,
    records: [],
    notices: ['Try widening the year range.'],
  }));
  const direct = await runToolContract(searchRecordsTool, {
    source: 'ny_deaths_pre1957',
    last_name: 'Smith',
    place: 'New York',
  });
  expectParity(direct);
  const directPage = searchRecordsTool.output.parse(direct.structuredContent);
  expect(directPage.notices?.[0]).toContain('omit place or pass NY');
  expect(lookup).toHaveBeenLastCalledWith(
    expect.objectContaining({ source: 'ny_deaths_pre1957', place: 'New York' }),
    expect.any(AbortSignal),
  );

  mockFetch((url) => {
    if (url.origin === 'https://api.wikitree.com')
      return [{ status: 0, start: 0, limit: 5, total: 0, matches: [] }];
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  const discoveryBare = await runToolContract(findPersonTool, {
    last_name: 'Smith',
    country: 'US',
    place: 'New York',
    death_year: 1920,
  });
  expectParity(discoveryBare);
  const bareOutcome = findPersonTool.output
    .parse(discoveryBare.structuredContent)
    .records.find((r) => r.source === 'ny_deaths_pre1957');
  expect(bareOutcome?.applied_filters).toMatchObject({ place: 'New York' });
  const disambigNotices = (bareOutcome?.notices ?? []).filter((n) =>
    n.includes('omit place or pass NY'),
  );
  expect(disambigNotices).toHaveLength(1);

  const discoveryQualified = await runToolContract(findPersonTool, {
    last_name: 'Smith',
    country: 'US',
    place: 'New York, NY',
    death_year: 1920,
  });
  expectParity(discoveryQualified);
  const qualifiedOutcome = findPersonTool.output
    .parse(discoveryQualified.structuredContent)
    .records.find((r) => r.source === 'ny_deaths_pre1957');
  expect(qualifiedOutcome?.applied_filters).toMatchObject({ place: 'New York' });
  expect(qualifiedOutcome?.notices?.some((n) => n.includes('omit place or pass NY'))).toBe(false);
});

it('allows a 1926 Swedish MarriageRecord under withholdLiving while still withholding a 1926 BirthRecord and 1942 MarriageRecord', async () => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
  vi.spyOn(Date.prototype, 'getUTCFullYear').mockReturnValue(2026);
  const marriage1926 = {
    caption: 'Abrahamsson, Egon Helmer - Johansson, Thorida Urania Evelina',
    groomsName: 'Abrahamsson, Egon Helmer',
    groomsOccupation: 'handlande',
    groomsHomePlace: 'Stubbarp N-o 6',
    groomsMaritalStatus: 'ogift',
    groomsBirthDateAge: '1901-10-20',
    bridesName: 'Johansson, Thorida Urania Evelina',
    bridesOccupation: 'handelsbiträde',
    bridesMaritalStatus: 'ogift',
    bridesBirthDateAge: '1902-10-03',
    date: '1926-05-23',
    dateRefersTo: 'vigsel',
    parish: 'Brunnby',
    volume: 'E I:4 s. 105',
    archive: 'Brunnby kyrkoarkiv (SE/LLA/13045)',
    register: 'Vigselregister - Skåne och Blekinge län',
    createdBy: 'Riksarkivet i Lund',
    type: 'MarriageRecord',
  };
  mockFetch((url) => {
    if (url.hostname !== 'data.riksarkivet.se') return new Response(null, { status: 404 });
    if (url.pathname === '/register/LcbdSsLiNpGpCZCoC0') return marriage1926;
    if (url.pathname === '/register/Marriage1942') return { ...marriage1926, date: '1942-01-01' };
    if (url.pathname === '/register/MarriageUndated')
      return { ...marriage1926, date: '19??-05-23' };
    if (url.pathname === '/register/Birth1926')
      return {
        type: 'BirthRecord',
        date: '1926-05-23',
        childsName: 'Anna',
        parish: 'Brunnby',
      };
    return new Response(null, { status: 404 });
  });

  const allowed = await runToolContract(getRecordTool, {
    record_id: 'riksarkivet:LcbdSsLiNpGpCZCoC0',
  });
  expectParity(allowed);
  const allowedData = getRecordTool.output.parse(allowed.structuredContent);
  expect(allowedData).toMatchObject({
    source: 'riksarkivet',
    record_id: 'riksarkivet:LcbdSsLiNpGpCZCoC0',
    found: true,
    event: { date: { raw: '1926-05-23', year: 1926, month: 5, day: 23 } },
  });

  const withheldBirth = await runToolContract(getRecordTool, {
    record_id: 'riksarkivet:Birth1926',
  });
  expectParity(withheldBirth);
  expect(getRecordTool.output.parse(withheldBirth.structuredContent)).toEqual({
    source: 'riksarkivet',
    record_id: 'riksarkivet:Birth1926',
    found: false,
    guidance:
      'Historical privacy filtering withholds this record. It shows known event years through 1925.',
  });

  const withheldMarriage = await runToolContract(getRecordTool, {
    record_id: 'riksarkivet:Marriage1942',
  });
  expectParity(withheldMarriage);
  expect(getRecordTool.output.parse(withheldMarriage.structuredContent)).toEqual({
    source: 'riksarkivet',
    record_id: 'riksarkivet:Marriage1942',
    found: false,
    guidance:
      'Historical privacy filtering withholds this record. It shows known event years through 1941.',
  });

  const undatedMarriage = await runToolContract(getRecordTool, {
    record_id: 'riksarkivet:MarriageUndated',
  });
  expectParity(undatedMarriage);
  expect(getRecordTool.output.parse(undatedMarriage.structuredContent)).toEqual({
    source: 'riksarkivet',
    record_id: 'riksarkivet:MarriageUndated',
    found: false,
    guidance:
      'Historical privacy filtering withholds this record. It shows known event years through 1941.',
  });
});

it('types the 48-second search_records deadline as upstream_timeout, preserves mirror_timeout, and keeps caller cancellation as RequestCancelled', async () => {
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 48_000
      ? AbortSignal.abort(new DOMException('The operation timed out.', 'TimeoutError'))
      : realTimeout(ms),
  );
  mockFetch(() => new Promise(() => {}));

  const timedOut = await runToolContract(searchRecordsTool, {
    source: 'ct_deaths',
    last_name: 'Smith',
  });
  expect(timedOut).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.Timeout,
        data: {
          reason: 'upstream_timeout',
          retryable: true,
          recovery: { hint: unavailableHint },
        },
      },
    },
  });
  expect(resultText(timedOut)).toContain('upstream_timeout');
  expect(resultText(timedOut)).toContain(unavailableHint);
  expect(resultText(timedOut)).toContain('retryable');

  vi.restoreAllMocks();
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.spyOn(mirror, 'searchMirror').mockRejectedValueOnce(
    timeout('The local mirror query timed out. Narrow the name or year range and retry.', {
      reason: 'mirror_timeout',
      retryable: true,
      recovery: { hint: 'Narrow the name or year range and retry.' },
    }),
  );
  const mirrorTimedOut = await runToolContract(searchRecordsTool, {
    source: 'nj_deaths',
    last_name: 'Smith',
  });
  expect(mirrorTimedOut).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.Timeout,
        data: {
          reason: 'mirror_timeout',
          retryable: true,
          recovery: { hint: 'Narrow the name or year range and retry.' },
        },
      },
    },
  });
  expect(resultText(mirrorTimedOut)).toContain('mirror_timeout');
  expect(resultText(mirrorTimedOut)).toContain('Narrow the name or year range and retry.');

  // Caller abort must remain RequestCancelled on wire and rethrow caller abort (not upstream_timeout) from handler.
  const controller = new AbortController();
  const callerReason = new DOMException('Caller cancelled.', 'AbortError');
  controller.abort(callerReason);
  const cancelledWire = await runToolContract(
    searchRecordsTool,
    { source: 'ct_deaths', last_name: 'Smith' },
    { context: { signal: controller.signal } },
  );
  expect(cancelledWire).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.RequestCancelled,
      },
    },
  });
  expect(resultText(cancelledWire)).not.toContain('upstream_timeout');

  const ctx = createMockContext({ signal: controller.signal, errors: searchRecordsTool.errors });
  const parsed = searchRecordsTool.input.parse({ source: 'ct_deaths', last_name: 'Smith' });
  await expect(searchRecordsTool.handler(parsed, ctx)).rejects.toBe(callerReason);
});

it('accepts optional manifest_id on schema and rejects it on sources that do not list it', async () => {
  const fetch = mockFetch(() => []);
  const rejected = await runToolContract(searchRecordsTool, {
    source: 'ct_deaths',
    manifest_id: '12345',
  });
  expect(rejected).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.InvalidParams,
        data: { reason: 'unsupported_filter', field: 'manifest_id' },
      },
    },
  });
  expect(fetch).not.toHaveBeenCalled();
});
