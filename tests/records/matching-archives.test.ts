/**
 * @fileoverview Open Archives matching with country, kind and family-role constraints.
 * @module tests/records/matching-archives.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { findPersonTool } from '../../src/mcp-server/tools/definitions/find-person.tool.js';
import { matchRecordsTool } from '../../src/mcp-server/tools/definitions/match-records.tool.js';
import {
  classifyRole,
  isWitnessOrOfficialRole,
} from '../../src/services/genealogy/match-compare.js';
import { archiveEventGroup } from '../../src/services/open-archives/archive-event-group.js';
import { expectInvalid, expectParity, mockFetch, resultText } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const person = { first_name: 'Jan', last_name: 'Bakker' };
const sources = ['openarchieven'];
const row = (identifier: string, eventtype: string) => ({
  identifier,
  archive_code: 'abc',
  pid: 'child',
  personname: 'Jan Bakker',
  relationtype: 'Kind',
  eventtype,
});
const page = (docs: unknown[], total = docs.length) => ({
  response: { docs, number_found: total },
});
const detail = {
  Source: {},
  Person: {
    '@pid': 'child',
    PersonName: { PersonNameFirstName: 'Jan', PersonNameLastName: 'Bakker' },
    BirthDate: { Year: '1851' },
  },
};

it('keeps mixed events without kinds and preserves explicit discovery and country conflicts', async () => {
  const f = mockFetch((url) =>
    url.pathname.endsWith('/search.json')
      ? page([row('a', 'Doop'), row('b', 'Registratie')])
      : detail,
  );
  expectInvalid(
    await runToolContract(findPersonTool, { ...person, sources, kinds: ['birth'] }),
    'openarchieven',
    'conflicting_filters',
  );
  expectInvalid(
    await runToolContract(matchRecordsTool, { person, country: 'SE', sources, kinds: ['birth'] }),
    'country',
    'conflicting_filters',
  );
  expect(f).not.toHaveBeenCalled();
  const result = await runToolContract(matchRecordsTool, { person, sources });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    sources: [{ compared: 2, matched: 2 }],
    matches: expect.arrayContaining([
      expect.objectContaining({ record_type: 'Doop' }),
      expect.objectContaining({ record_type: 'Registratie' }),
    ]),
  });
});

it.each([
  ['Echtgenoot van', 'spouse'],
  ['Echtgenote van', 'spouse'],
  ['Vader kind', 'father'],
  ['Moeder kind', 'mother'],
  ['Vader overledene', 'father'],
  ['Moeder overledene', 'mother'],
  ['Vrouw van', 'spouse'],
  ['Echtgeno(o)t(e)', 'spouse'],
  ['Persoon in bevolkingsregister', 'registered'],
  ['Militie, landstorm of landweer geregistreerde', 'registered'],
  ['Bevolkingsregister geregistreerde', 'registered'],
  ['Militieregister geregistreerde', 'registered'],
  ['Vader van de bruid', 'father_of_bride'],
  ['Notaris', 'witness'],
  ['Getuige', 'witness'],
  ['Verkoper', 'other'],
  ['Koper', 'other'],
  ['Procuratiegever', 'other'],
  ['Vermeld', 'other'],
  ['Kolonisten zoon', 'other'],
  ['Onbekend', 'other'],
])('recognizes %s with or without one archive prefix', (value, role) => {
  for (const text of [value, ` Other: ${value} `]) {
    expect(classifyRole(text)).toBe(role);
    expect(isWitnessOrOfficialRole(text)).toBe(role === 'witness');
  }
  expect(classifyRole(`other:other:${value}`)).toBe('other');
});

it('uses a parent alongside an official role when comparing a full record', async () => {
  mockFetch((url) =>
    url.pathname.endsWith('/search.json')
      ? page([row('a', 'Geboorte')])
      : {
          ...detail,
          Event: { EventType: 'Geboorte' },
          Person: [
            detail.Person,
            {
              '@pid': 'dad',
              PersonName: { PersonNameFirstName: 'Piet', PersonNameLastName: 'Bakker' },
            },
          ],
          RelationEP: [
            { PersonKeyRef: 'child', RelationType: 'Kind' },
            { PersonKeyRef: 'dad', RelationType: 'other:Notaris' },
            { PersonKeyRef: 'dad', RelationType: 'other:Vermeld' },
            { PersonKeyRef: 'dad', RelationType: 'other:Vader kind' },
          ],
        },
  );
  const result = await runToolContract(matchRecordsTool, {
    person: { ...person, father: 'Piet Bakker' },
    sources,
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    matches: [
      {
        comparison: expect.arrayContaining([
          expect.objectContaining({ field: 'father', status: 'agrees' }),
        ]),
      },
    ],
  });
});

it('filters mixed rows before the detail budget, then rechecks detail and counts excluded IDs once', async () => {
  const f = mockFetch((url) => {
    if (url.pathname.endsWith('/search.json'))
      return page(
        [
          ...Array.from({ length: 12 }, (_, i) => row(String(i), 'Registratie')),
          row('0', 'Registratie'),
          row('a', 'Doop'),
          row('b', 'Begraafinschrijving'),
          row('c', 'Geboorte'),
        ],
        101,
      );
    return {
      ...detail,
      Event: { EventType: url.searchParams.get('identifier') === 'c' ? 'Huwelijk' : undefined },
    };
  });
  const result = await runToolContract(matchRecordsTool, {
    person,
    country: 'NL',
    kinds: ['birth', 'death'],
  });
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    truncated: true,
    sources: [
      {
        source: 'openarchieven',
        compared: 2,
        matched: 2,
        total: 101,
        notices: expect.arrayContaining([expect.stringMatching(/13 .*kinds/)]),
      },
    ],
    matches: [{ record_id: 'abc:a' }, { record_id: 'abc:b' }],
  });
  expect(f.mock.calls.filter(([url]) => url.pathname.endsWith('/show.json'))).toHaveLength(3);
});

it('distinguishes specific register events from ordinary registrations and unknown records', async () => {
  const f = mockFetch((url) =>
    url.pathname.endsWith('/search.json')
      ? page([
          row('a', 'registratie gevangenisregister'),
          row('b', 'registratie militieregister'),
          row('c', 'Registratie'),
          row('d', 'Notariële inschrijving'),
          row('e', 'Onbekend'),
        ])
      : detail,
  );
  for (const [kinds, expected] of [
    [
      ['court', 'military'],
      ['abc:a', 'abc:b'],
    ],
    [['other'], ['abc:c', 'abc:d', 'abc:e']],
    [['marriage'], []],
  ] as const) {
    const result = await runToolContract(matchRecordsTool, { person, sources, kinds: [...kinds] });
    expectParity(result);
    expect(
      matchRecordsTool.output.parse(result.structuredContent).matches?.map((m) => m.record_id),
    ).toEqual(expected);
  }
  expect(f.mock.calls.filter(([url]) => url.pathname.endsWith('/show.json'))).toHaveLength(5);
});

it('suggests the mixed archive group only when kinds alone excluded it from discovery', async () => {
  const f = mockFetch(() => page([]));
  for (const country of ['NL', 'XX']) {
    const result = await runToolContract(findPersonTool, { ...person, country, kinds: ['birth'] });
    expectParity(result);
    expect(resultText(result).includes('openarchieven')).toBe(country === 'NL');
  }
  expect(f).not.toHaveBeenCalled();
});

it.each([
  ['DTB Dopen', 'birth'],
  ['Doop', 'birth'],
  ['Geboorte', 'birth'],
  ['Attestaties Doopsgezinden', 'other'],
  ['Echtscheiding', 'marriage'],
  ['Ondertrouw', 'marriage'],
  ['Memorie van successie', 'probate'],
  ['Testament', 'probate'],
  ['Emigranten inschrijving', 'migration'],
  ['Vertrokken personen 1924-1929', 'migration'],
  ['Begraafinschrijving', 'death'],
  ['DTB Begraven', 'death'],
  ['Doodsbriefjes akten', 'death'],
  ['Militieregister registratie', 'military'],
  ['Militie, landstorm of landweer registratie', 'military'],
  ['Militairen 1795-1815 inschrijving', 'military'],
  ['Garnizoenregister registratie', 'military'],
  ['militieregistratie', 'military'],
  ['Gevangenisregister inschrijving', 'court'],
  ['Rechterlijke akte', 'court'],
  ['Nedergerechten inschrijving', 'court'],
  ['Rolboeken arr. rechtbanken inschrijving', 'court'],
  ['Vonnis', 'court'],
  ['Proces', 'court'],
  ['Rechtszitting', 'court'],
  ['Huis van Bewaring Akten', 'court'],
  ['Notariële inschrijving', 'other'],
  ['Registratie', 'other'],
])('groups %s consistently across index and detail', (event, group) => {
  expect(archiveEventGroup(event)).toBe(group);
  expect(archiveEventGroup(`other:${event}`)).toBe(group);
});

const dated = { ...person, birth_date: '1851' };
it('verifies only missing countries by ID with one scoped page and respects supplemental event kinds', async () => {
  vi.useFakeTimers();
  const f = mockFetch((url) => {
    const params = url.searchParams;
    if (url.pathname.endsWith('/search.json'))
      return params.get('name') === 'Jan Bakker 1851' && params.get('country_code') === 'nl'
        ? page([row('A', 'Doop'), row('b', 'Doop'), row('d', 'Doop')], 150)
        : page([]);
    if (url.pathname.endsWith('/match.json'))
      return page(
        ['a', 'b', 'c', 'd', 'e'].map((id) => ({
          uri: `https://www.openarchieven.nl/abc:${id}`,
          eventtype: id === 'e' ? 'Overlijden' : 'Doop',
        })),
      );
    const id = params.get('identifier');
    return {
      ...detail,
      Event: {
        EventType: id === 'd' ? 'Registratie' : 'Doop',
        EventPlace: { Country: id === 'b' ? 'Belgium' : undefined },
      },
    };
  });
  const pending = runToolContract(matchRecordsTool, {
    person: dated,
    sources,
    country: 'nl',
    kinds: ['birth'],
  });
  await vi.advanceTimersByTimeAsync(15000);
  const result = await pending;
  expectParity(result);
  expect(result.structuredContent).toMatchObject({
    matches: [{ record_id: 'abc:a' }],
    sources: [
      {
        compared: 1,
        matched: 1,
        notices: expect.arrayContaining([expect.stringContaining('country could not be verified')]),
      },
    ],
  });
  const checks = f.mock.calls.filter(([url]) => url.searchParams.get('name') === 'Jan Bakker 1851');
  expect(checks).toHaveLength(1);
  expect(checks[0]?.[0].searchParams.get('number_show')).toBe('100');
  expect(f.mock.calls.some(([url]) => url.searchParams.get('identifier') === 'e')).toBe(false);
});

it.each([false, true])(
  'retains ordinary records on failed verification and honors cancellation (abort: %s)',
  async (abort) => {
    const controller = new AbortController();
    mockFetch((url) => {
      if (url.pathname.endsWith('/match.json'))
        return page([{ uri: 'https://www.openarchieven.nl/abc:extra' }]);
      if (url.pathname.endsWith('/show.json')) return detail;
      if (url.searchParams.get('name') === 'Jan Bakker 1851') {
        if (abort) controller.abort(new DOMException('Stop', 'AbortError'));
        return new Response(null, { status: 404 });
      }
      return page([row('regular', 'Registratie')]);
    });
    const result = await runToolContract(
      matchRecordsTool,
      { person: dated, sources, country: 'NL' },
      { context: { signal: controller.signal } },
    );
    if (abort) {
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.RequestCancelled },
      });
      expect(resultText(result)).toBe('Error: Stop');
    } else {
      expectParity(result);
      expect(result.structuredContent).toMatchObject({ matches: [{ record_id: 'abc:regular' }] });
      expect(resultText(result)).toContain('country could not be verified');
    }
  },
);
