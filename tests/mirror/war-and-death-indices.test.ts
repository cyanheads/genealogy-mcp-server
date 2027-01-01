/**
 * @fileoverview Date and name rules shared by twentieth-century mirror records.
 * @module tests/mirror/war-and-death-indices
 */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { birthYearRange } from '../../src/services/genealogy/record-page.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import { readFinnish } from '../../src/services/mirror/finland/read-finnish.js';
import { finnishFiles, finnishSources } from '../../src/services/mirror/finland/sources.js';
import { splitArmyName } from '../../src/services/mirror/nara/army.js';
import { rawCards } from '../../src/services/mirror/nara/fixed-records.js';
import { projectPow } from '../../src/services/mirror/nara/pow.js';
import { projectWra } from '../../src/services/mirror/nara/wra.js';
import { nyDeathReader } from '../../src/services/mirror/new-york/deaths.js';
import { yearsOfAge } from '../../src/services/socrata/county-indexes.js';
import { zip } from './archive-fixture.js';
import { warFixture } from './war-fixtures.js';

it('keeps surname particles, infant units and the two possible birth years', () => {
  expect(splitArmyName('VAN DER MEER JOHN JR')).toEqual({ first: 'JOHN', last: 'VAN DER MEER' });
  expect(yearsOfAge('9 Min')).toBe(0);
  expect(yearsOfAge('18 Mon')).toBe(1);
  expect(yearsOfAge('150 Yrs')).toBeUndefined();
  expect(birthYearRange(1973, 55)).toEqual([1917, 1918]);
});

async function collect<T>(stream: AsyncIterable<T>) {
  const rows: T[] = [];
  for await (const row of stream) rows.push(row);
  return rows;
}

const decker = '19013600DECKER PAUL E           PFC     71MD 7007052174         4510015142501EDS';
const abe = 'ABE       CHIZUKA H8B130151&&000--000008878D6426136G6&         614   80239221101';
it('preserves fixed width across chunks and rejects broken framing', async () => {
  const input = Readable.from([
    Buffer.from(decker.slice(0, 17)),
    Buffer.from(`${decker.slice(17)}\r\n${abe}\r\n`),
  ]);
  const signal = new AbortController().signal;
  expect(await collect(rawCards(input, 80, 'card', signal))).toEqual([decker, abe]);
  const invalid = Readable.from([Buffer.from(`${decker}X\n`)]);
  await expect(collect(rawCards(invalid, 80, 'card', signal))).rejects.toThrow(SourceIdentityError);
});

it('checks the status column, never inferring death from ship data', () => {
  for (const code of ['0', '8', ' ', 'X']) {
    const card = decker.slice(0, 72) + code + decker.slice(73);
    expect(projectPow(card, 1927)).toBeUndefined();
    expect(projectPow(card, undefined)?.record.details.ship_sinking).toBe('EDS');
  }
  const damaged = `${decker.slice(0, 47)}9913@${decker.slice(52, 72)}5${decker.slice(73)}`;
  expect(projectPow(damaged, 1927)?.record.event_date).toEqual({ raw: '9913@' });
  expect(projectPow(damaged, 1927)?.record.details.status).toBe('Died as prisoner of war');
});

it('keeps birth precision and the two kinds of occupational codes on eligible Form 26 cards', () => {
  expect(projectWra(abe, 1926)).toBeUndefined();
  expect(projectWra(abe, 1927)?.record.details).toMatchObject({
    birth_date: { year: 1926 },
    birth_place: 'California',
    residence_county: 'Los Angeles',
    assembly_center: 'Santa Anita',
    relocation_center: 'Granada',
    potential_occupation_codes: ['614'],
  });
  for (const code of ['43', '46', '51', '  ', '--', '&&', 'I6']) {
    const card = abe.slice(0, 46) + code + abe.slice(48);
    expect(projectWra(card, 1927)).toBeUndefined();
    expect(projectWra(card, undefined)?.record.details).not.toHaveProperty('birth_date');
  }
  expect(
    projectWra(
      '1YAMAMOTO  HIROSHI  7B13-1415&000--060032392F1435136J91               7107011300',
      1927,
    ),
  ).toBeUndefined();
  expect(projectWra('*BEGIN FILE FROM CARDS'.padEnd(80), undefined)).toBeUndefined();
});

it.each([
  ['Mon', '18', '2015–2016'],
  ['Min', '3', '2016–2017'],
  ['Day', '1', '2016–2017'],
  ['Hrs', '10', '2016–2017'],
  ['Yrs', '150', undefined],
  ['Yrs', '', undefined],
  ['Unk', '2', undefined],
])('uses the recorded death year for age %s %s', (units, age, expected) => {
  const row = nyDeathReader.project(
    {
      'Decedent Last Name': 'Abar',
      'Date of Death': '1/2/2017',
      Year: '2016',
      Age: age,
      'Age Units': units,
    },
    undefined,
  );
  expect(row?.record.event_date).toMatchObject({ year: 2017, month: 1, day: 2 });
  expect(row?.record.details.estimated_birth_year).toBe(expected);
});

it('excludes redacted people even in private mode and gates missing or recent births before projection', async () => {
  const source = finnishSources.find((s) => s.id === 'fi_ww2_pows');
  const file = finnishFiles.find((f) => f.source === source?.id);
  if (!source || !file) throw new Error('Missing POW descriptor');
  const bytes = warFixture(file, zip);
  if (!bytes) throw new Error('Missing POW fixture');
  const count = async (cutoff: number | undefined) => {
    const data = {
      ...file,
      bytes: bytes.length,
      md5: createHash('md5').update(bytes).digest('hex'),
    };
    const rows = await collect(
      readFinnish(source, data, Readable.from([bytes]), new AbortController().signal, cutoff),
    );
    return rows.flatMap((row) => (row ? [row.record.details.last_name] : []));
  };
  expect(await count(1927)).toEqual(['Aalto']);
  expect(await count(1928)).toEqual(['Aalto', 'Recent']);
  expect(await count(undefined)).toEqual(['Aalto', 'Unknown', 'Recent']);
});

it('joins later vocabulary subjects across chunks, keeping the raw day and an explicit year', async () => {
  const source = finnishSources.find((s) => s.id === 'fi_war_victims_1914_1922');
  const file = finnishFiles.find((f) => f.source === source?.id);
  if (!source || !file) throw new Error('Missing SISO descriptor');
  const read = (body: string, signal: AbortSignal) => {
    const bytes = Buffer.from(body);
    const data = {
      ...file,
      bytes: bytes.length,
      md5: createHash('md5').update(bytes).digest('hex'),
    };
    const chunks = Readable.from([...bytes].map((b) => Buffer.from([b])));
    return collect(readFinnish(source, data, chunks, signal, undefined));
  };
  const graph = `@prefix s: <http://ldf.fi/siso/schema/> .
 <http://ldf.fi/siso/death_records/p_9> a s:Death_record ; s:familyName "Mäki" ; s:death_day "20.4." ; s:death_year "1918" ; s:birth_place <http://ldf.fi/siso/places/m1> .
 <http://ldf.fi/siso/places/m1> <http://www.w3.org/2004/02/skos/core#prefLabel> "Jyväskylä"@fi .
 <http://ldf.fi/siso/death_records/p_9> s:givenName "Väinö" .`;
  const signal = new AbortController().signal;
  expect(await read(graph, signal)).toMatchObject([
    {
      record: {
        persons: [{ name: 'Väinö Mäki' }],
        event_date: { year: 1918, month: 4, day: 20 },
        details: { birth_place: 'Jyväskylä' },
      },
    },
  ]);
  await expect(read('invalid turtle', signal)).rejects.toThrow(SourceIdentityError);
  await expect(read('<http://example.org/x> a <http://example.org/y> .', signal)).rejects.toThrow(
    SourceIdentityError,
  );
  await expect(read(graph, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
});
