/** @fileoverview Connecticut count and page predicate parity across both surname layouts. */
import { afterEach, expect, it, vi } from 'vitest';
import { mockFetch, search } from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function surnameQuery(source: string, last: string) {
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'http');
  const wheres: string[] = [];
  mockFetch((url) => {
    if (url.pathname.startsWith('/api/views/')) return { rowsUpdatedAt: 1750000000 };
    wheres.push(url.searchParams.get('$where') ?? '');
    return url.searchParams.has('$offset') ? [] : [{ matches: '0' }];
  });
  await search({
    source,
    last_name: last,
    first_name: 'Mary',
    ...(source.startsWith('ct_') && { place: 'Hartford' }),
    year_from: 1910,
  });
  expect(wheres).toHaveLength(2);
  expect(wheres[0]).toBe(wheres[1]);
  return wheres[0] ?? '';
}

it('keeps the full folded surname, same-party given name, place, and privacy bound on both reads', async () => {
  const where = await surnameQuery('ct_marriages', 'O’Brien');
  for (const party of ['groom', 'bride']) {
    expect(where).toContain(`trim(${party}_first_name)`);
    expect(where).toContain(`unaccent(upper(trim(${party}_surname)))`);
    expect(where).toContain(`upper(trim(${party}_surname)) like '% JR.'`);
  }
  expect(where).toContain(
    "in ('OBRIEN', 'OBRIENJR', 'OBRIENSR', 'OBRIENII', 'OBRIENIII', 'OBRIENIV')",
  );
  expect(where).toContain("upper(city_town) = 'HARTFORD'");
  expect(where).toContain(`between '1910' and '${new Date().getUTCFullYear() - 85}'`);
});

it('narrows each Connecticut party before folding, retaining every non-ASCII or padded start', async () => {
  for (const [source, column, last, prefix] of [
    ['ct_marriages', 'bride_surname', 'Loomis', 'L'],
    ['ct_marriages', 'groom_surname', 'OBrien', 'O'],
    ['ct_deaths', 'lastname', 'Gustafson', 'G'],
  ] as const) {
    const where = await surnameQuery(source, last);
    const rejected = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
      .filter((letter) => letter !== prefix)
      .map((letter) => `'${letter}'`);
    const guard = `substring(${column},1,1) not in (${rejected.join(',')})`;
    expect(where).toContain(guard);
    expect(where.indexOf(guard)).toBeLessThan(where.indexOf(`unaccent(upper(trim(${column})))`));
    expect(where).not.toContain(`upper(${column}) like '${prefix}%'`);
  }
  expect(await surnameQuery('ct_deaths', '_%Doe')).not.toContain('substring(lastname,1,1)');
  expect(await surnameQuery('ny_deaths', 'Loomis')).not.toContain('substring(decedent_ln,1,1)');
});
