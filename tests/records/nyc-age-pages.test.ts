/** @fileoverview NYC birth estimates across broad, sparsely populated death-index pages. */
import { afterEach, expect, it, vi } from 'vitest';
import { mockFetch, search } from './fixtures.js';

afterEach(() => vi.unstubAllGlobals());

it('reads only age and year outside the requested NYC death page', async () => {
  const ranges: [number, number, boolean][] = [];
  const groups: number[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1700000000 };
    const p = url.searchParams;
    if (p.has('$group')) {
      expect(p.get('$group')).toBe('year,age');
      expect(p.get('$select')).toBe('year,age,count(*) as matches');
      expect(p.get('$where')).toContain("'JOHN'");
      const offset = Number(p.get('$offset'));
      groups.push(offset);
      expect(p.get('$order')).toBe('year,age');
      if (!offset)
        return Array.from({ length: 50_000 }, (_, i) => ({
          year: '1900',
          age: `Unreadable ${i}`,
          matches: '1',
        }));
      return [
        { year: '1910', age: '40 y', matches: '8002' },
        { year: '1910', age: 'Unk', matches: '4002' },
        { year: '1900', age: '110 y', matches: '6' },
      ];
    }
    expect(p.get('$order')).toBe(':id');
    const at = Number(p.get('$offset'));
    const take = Number(p.get('$limit'));
    const compact = p.get('$select') === 'year,age';
    ranges.push([at, take, compact]);
    return Array.from({ length: Math.min(take, 12004 - at) }, (_, i) => ({
      age: (i + at) % 3 ? '40 y' : 'Unk',
      year: '1910',
      ...(!compact && { first_name: 'John', last_name: 'Baker', number: String(i + at) }),
    }));
  });
  const result = await search({
    source: 'nyc_deaths',
    first_name: 'John',
    birth_year_from: 1800,
    offset: 5000,
    limit: 2,
  });
  expect(result).toMatchObject({ total: 8002, next_offset: 5002, has_more: true });
  expect(result.records.map((r) => r.details.number)).toEqual(['7501', '7502']);
  expect(groups).toEqual([0, 50_000]);
  expect(ranges).toEqual([
    [0, 5000, true],
    [5000, 5000, false],
  ]);
});
