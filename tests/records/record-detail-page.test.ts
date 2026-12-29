/** @fileoverview Full archival record paging, relations and lossless field projection. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { getRecordTool } from '../../src/mcp-server/tools/definitions/get-record.tool.js';
import { expectInvalid, expectParity, mockFetch } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});
async function read(offset = 0, limit?: number) {
  const result = await runToolContract(getRecordTool, { record_id: 'abc:fixture', offset, limit });
  expectParity(result);
  return getRecordTool.output.parse(result.structuredContent);
}

it('keeps duplicate scan associations and source-only evidence in a sparse record', async () => {
  const link = 'https://example.org/scan';
  const viewer = 'https://example.org/view';
  const preview = 'https://example.org/preview';
  const SourceAvailableScans = {
    Note: 'other',
    Scan: [
      { Uri: link, UriViewer: viewer, OrderSequenceNumber: '1', UriPreview: preview },
      { Uri: link, OrderSequenceNumber: '2' },
      { UriPreview: preview, Uri: 'unknown' },
    ],
  };
  const PersonRemark = { Value: 'A<br/>B' };
  mockFetch(() => ({
    Source: {
      SourceDigitalOriginal: viewer,
      SourceAvailableScans,
      SourceReference: { InstitutionName: 'Archive', Other: true },
    },
    Person: [
      {
        '@pid': 'A',
        PersonName: 'Alpha',
        Profession: 'Clerk',
        Residence: { Place: 'Town' },
        PersonRemark: { '@Key': 'Role', Value: 'Clerk' },
      },
      {
        Age: { PersonAgeMonths: '2' },
        Residence: { Place: 'Town', Street: 'Road' },
        PersonRemark,
        Other: 0,
      },
    ],
    Event: [
      { '@eid': 'E', EventType: 'Death', EventRemark: 'text' },
      { EventRemark: '<i>text</i>', Other: false },
    ],
    RelationEP: { PersonKeyRef: 'unknown' },
  }));
  const first = await read(0, 1);
  expect(first.citation).toEqual(
    expect.objectContaining({
      original_index: 0,
      links: [viewer],
      institution: 'Archive',
      source_metadata: {
        SourceAvailableScans: { Note: 'other' },
        SourceReference: { Other: true },
      },
      scans: [{ position: 2, attributes: { UriPreview: preview, Uri: 'unknown' } }],
    }),
  );
  expect(first.persons?.[0]).not.toHaveProperty('attributes');
  expect(first.event).not.toHaveProperty('attributes');
  expect(first.additional_events?.[0]?.attributes).toEqual({
    EventRemark: '<i>text</i>',
    Other: false,
  });
  expect(first.relations).toEqual([{ PersonKeyRef: 'unknown' }]);
  const second = await read(1, 1);
  expect(second.citation?.links).toEqual([link]);
  expect(second.citation?.scans).toEqual([
    {
      position: 0,
      uri_index: 1,
      viewer_index: 0,
      attributes: { OrderSequenceNumber: '1', UriPreview: preview },
    },
    { position: 1, uri_index: 1, attributes: { OrderSequenceNumber: '2' } },
  ]);
  expect(second.persons?.[0]?.attributes).toEqual({
    Age: { PersonAgeMonths: '2' },
    Residence: { Place: 'Town', Street: 'Road' },
    PersonRemark,
    Other: 0,
  });
  expect(second.relations).toEqual([]);
  expect(second.next_offset).toBeUndefined();
});

it('keeps cross-page relations and follows links after people run out', async () => {
  const pair = { PersonKeyRef: ['P0', 'P120'] };
  const numbered = { PersonKeyRef1: 'P1', PersonKeyRef2: 'P219' };
  const link = (i: number) => `https://example.org/${i}`;
  mockFetch(() => ({
    Person: Array.from({ length: 220 }, (_, i) => ({ '@pid': `P${i}`, PersonName: 'Example' })),
    Source: {
      SourceAvailableScans: { Scan: Array.from({ length: 365 }, (_, i) => ({ Uri: link(i) })) },
    },
    RelationPP: [pair, numbered],
    RelationEP: { PersonKeyRef: 'P120' },
  }));
  const first = await read();
  expect(first).toMatchObject({ persons_total: 220, links_total: 365, next_offset: 100 });
  expect(first.persons).toHaveLength(100);
  expect(first.citation?.links).toHaveLength(100);
  expect(first.relations).toEqual([pair, numbered]);
  expect(first.citation?.source_metadata).toBeUndefined();
  const second = await read(100);
  expect(second.relations).toEqual([{ PersonKeyRef: 'P120' }, pair]);
  expect(second.citation?.scans).toHaveLength(100);
  expect(second.next_offset).toBe(200);
  const third = await read(200);
  expect(third.persons).toHaveLength(20);
  expect(third.relations).toEqual([numbered]);
  expect(third.next_offset).toBe(300);
  const last = await read(300);
  expect(last.persons).toEqual([]);
  expect(last.citation?.links).toEqual(Array.from({ length: 65 }, (_, i) => link(300 + i)));
  expect(last.next_offset).toBeUndefined();
  expect(await read(365)).toMatchObject({
    persons: [],
    relations: [],
    citation: { links: [] },
    persons_total: 220,
    links_total: 365,
  });
  expect((await read(0, 500)).persons).toHaveLength(220);
});

it('retains unlinked scans and unresolved relations even with no people or links', async () => {
  mockFetch(() => ({
    Source: { SourceAvailableScans: { Scan: { UriPreview: 'preview' } } },
    RelationEP: { PersonKeyRef: 'missing' },
  }));
  expect(await read()).toMatchObject({
    persons_total: 0,
    links_total: 0,
    relations: [{ PersonKeyRef: 'missing' }],
    citation: { scans: [{ position: 0, attributes: { UriPreview: 'preview' } }] },
  });
});

it('rejects invalid page bounds before fetching', async () => {
  const fetch = mockFetch(() => ({ Source: {} }));
  for (const page of [{ limit: 0 }, { offset: -1 }, { limit: 1.2 }]) {
    expectInvalid(
      await runToolContract(getRecordTool, { record_id: 'abc:id', ...page }),
      'invalid_arguments',
      'invalid_arguments',
    );
  }
  expect(fetch).not.toHaveBeenCalled();
});
