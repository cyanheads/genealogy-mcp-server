/** @fileoverview WikiTree photographic evidence through the profile contract. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getProfilesTool } from '../../src/mcp-server/tools/definitions/get-profiles.tool.js';
import { expectParity, mockWikiTree, peoplePage, person, resultText } from './fixtures.js';

beforeEach(() => {
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', 'true');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const original = '/photo.php/4/4f/Van_Gogh-3.jpg';
const thumbnail = '/photo.php/thumb/4/4f/Van_Gogh-3.jpg/300px-Van_Gogh-3.jpg';
const url = 'https://www.wikitree.com';
const primary = person(1, {
  Photo: 'Van_Gogh-3.jpg',
  PhotoData: { path: original, url: thumbnail },
  bio: 'Text',
});

it('distinguishes denied, empty and available evidence across aliases', async () => {
  const fetch = mockWikiTree((q) => {
    if (q.get('action') === 'getPeople')
      return peoplePage({ 1: { Id: 1 }, 2: { Id: 2 }, 3: { Id: 3 }, 'Fixture-2': { Id: 2 } }, [
        primary,
        person(2, { PhotoData: [] }),
        person(3),
      ]);
    if (q.get('key') === 'Fixture-2') return [{ status: 'Permission denied' }];
    if (q.get('action') === 'getCategories') return [{ status: 0, categories: [] }];
    return [{ status: 0, photos: q.get('key') === 'Fixture-1' ? [{ Title: 'Portrait' }] : [] }];
  });
  const result = await runToolContract(getProfilesTool, {
    ids: [1, 2, 'Fixture-2', 3],
    include: ['photos', 'categories', 'biography'],
  });
  expectParity(result);
  const { profiles, guidance } = getProfilesTool.output.parse(result.structuredContent);
  expect(profiles.map((p) => p.photos)).toEqual([
    [{ title: 'Portrait' }],
    undefined,
    undefined,
    [],
  ]);
  expect(profiles.map((p) => p.categories)).toEqual([[], undefined, undefined, []]);
  expect(profiles[1]?.photo_url).toBeUndefined();
  expect(guidance).toContain('Fixture-2');
  expect(guidance).toMatch(/photos/i);
  expect(guidance).toMatch(/categories/i);
  expect(fetch).toHaveBeenCalledTimes(7);
});

it('rejects populated arrays where an image object belongs', async () => {
  mockWikiTree(() =>
    peoplePage({ 1: { Id: 1 } }, [person(1, { PhotoData: [{ path: original }] })]),
  );
  expect(resultText(await runToolContract(getProfilesTool, { ids: [1] }))).toContain(
    'invalid_response',
  );
});

it('discards partial evidence if a continuation denies gallery access', async () => {
  mockWikiTree((q) =>
    q.get('action') === 'getPeople'
      ? peoplePage({ 1: { Id: 1 } }, [primary])
      : q.get('start') === '0'
        ? [{ status: 0, photos: Array.from({ length: 100 }, () => ({ Title: 'Private' })) }]
        : [{ status: 'Permission denied' }],
  );
  const result = await runToolContract(getProfilesTool, { ids: [1], include: ['photos'] });
  expectParity(result);
  expect(resultText(result)).not.toContain('Private');
  expect(resultText(result)).toContain('Fixture-1');
  expect(
    getProfilesTool.output.parse(result.structuredContent).profiles[0]?.photos,
  ).toBeUndefined();
});

it('returns a main image without an extra request and omits absent or external paths', async () => {
  const fetch = mockWikiTree(() =>
    peoplePage({ '1': { Id: 1 }, '2': { Id: 2 }, '3': { Id: 3 } }, [
      primary,
      person(2, { PhotoData: null }),
      person(3, { PhotoData: { path: '//other.example/img' } }),
    ]),
  );
  const result = await runToolContract(getProfilesTool, { ids: [1, 2, 3] });
  expectParity(result);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[0].searchParams.get('fields')?.split(',')).toEqual(
    expect.arrayContaining(['Photo', 'PhotoData']),
  );
  const profiles = getProfilesTool.output.parse(result.structuredContent).profiles;
  expect(profiles.map((p) => p.photo_url)).toEqual([url + original, undefined, undefined]);
  expect(profiles[0]?.photos).toBeUndefined();
});

it('reads distinct visible profiles in order and keeps confirmed empty photos separate from omissions', async () => {
  const ids = [1, 'Fixture-1', 12, ...Array.from({ length: 10 }, (_, i) => i + 2)];
  const keys = Object.fromEntries(ids.map((id) => [id, { Id: Number(id) || 1 }]));
  const fetch = mockWikiTree((q) => {
    if (q.get('action') === 'getPeople')
      return peoplePage(keys, [
        primary,
        ...Array.from({ length: 10 }, (_, i) => person(i + 2)),
        person(12, { IsLiving: 1, PhotoData: { path: '/photo.php/h/hd/hidden.jpg' } }),
      ]);
    if (q.get('action') === 'getCategories') return [{ status: 0, categories: ['History'] }];
    switch (q.get('key')) {
      case 'Fixture-1':
        return [
          {
            status: 0,
            start: 0,
            photos: [
              {
                Title: 'Portrait',
                Width: '344',
                Height: 454,
                Size: '41686',
                Type: 'photo',
                Date: '1872-00-00',
                Location: '0',
                URL: '/photo/jpg/Van_Gogh-3',
                URL_300: thumbnail,
              },
              {
                Title: ' ',
                Date: '0000-00-00',
                Location: 'Leiden',
                Type: 'source',
                URL_300: original,
              },
              {
                URL: '//other.example/photo',
                URL_300: '/photo.php/../unrelated.jpg',
                Title: 'Text only',
              },
            ],
          },
        ];
      case 'Fixture-2':
        return [{ status: 0, photos: [] }];
      case 'Fixture-3':
        return [{ status: 0 }];
      default:
        return [{ status: 'Invalid WikiTree ID' }];
    }
  });
  const result = await runToolContract(getProfilesTool, {
    ids,
    include: ['photos', 'categories', 'biography'],
  });
  expectParity(result);
  const r = getProfilesTool.output.parse(result.structuredContent);
  expect(r).toMatchObject({
    deferred_photo_ids: [11],
    deferred_category_ids: [11],
    not_found: [12],
    guidance: expect.stringContaining('additional batches'),
  });
  expect(r.profiles[0]).toMatchObject({ biography: 'Text', categories: ['History'] });
  expect(r.profiles[0]?.photos).toEqual([
    {
      title: 'Portrait',
      width: 344,
      height: 454,
      size_bytes: 41686,
      type: 'photo',
      date: '1872-00-00',
      url: `${url}/photo/jpg/Van_Gogh-3`,
      image_url: url + original,
    },
    { location: 'Leiden', type: 'source', image_url: url + original },
    { title: 'Text only' },
  ]);
  expect(r.profiles[1]?.photos).toEqual(r.profiles[0]?.photos);
  expect(r.profiles[2]?.photos).toEqual([]);
  expect(r.profiles[3]?.photos).toBeUndefined();
  expect(r.profiles[4]?.photos).toBeUndefined();
  expect(resultText(result)).not.toMatch(/hidden|other\.example/);
  expect(
    fetch.mock.calls
      .filter(([u]) => u.searchParams.get('action') === 'getPhotos')
      .map(([u]) => u.searchParams.get('key')),
  ).toEqual(Array.from({ length: 10 }, (_, i) => `Fixture-${i + 1}`));
});

it.each([200, 205])('reads every photo in a gallery of %i', async (count) => {
  const fetch = mockWikiTree((q) => {
    if (q.get('action') === 'getPeople') return peoplePage({ '1': { Id: 1 } }, [primary]);
    const start = Number(q.get('start'));
    const limit = Number(q.get('limit'));
    return [
      {
        status: 0,
        start,
        limit,
        photos: Array.from({ length: Math.min(limit, count - start) }, (_, i) => ({
          PageId: String(start + i + 1),
          Title: String(start + i + 1),
        })),
      },
    ];
  });
  const result = await runToolContract(getProfilesTool, { ids: [1], include: ['photos'] });
  expectParity(result);
  expect(fetch.mock.calls.slice(1).map(([u]) => u.searchParams.get('start'))).toEqual([
    '0',
    '100',
    '200',
  ]);
  const photos = getProfilesTool.output.parse(result.structuredContent).profiles[0]?.photos;
  expect(photos).toHaveLength(count);
  expect(photos?.at(-1)?.title).toBe(String(count));
});

it('rejects stalled continuation pages instead of returning partial evidence', async () => {
  mockWikiTree((q) =>
    q.get('action') === 'getPeople'
      ? peoplePage({ '1': { Id: 1 } }, [primary])
      : [
          {
            status: 0,
            start: 0,
            photos: Array.from({ length: 100 }, (_, i) => ({ PageId: String(i + 1) })),
          },
        ],
  );
  const result = await runToolContract(getProfilesTool, { ids: [1], include: ['photos'] });
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_response' } },
  });
  expect(resultText(result)).toContain('invalid_response');
});
