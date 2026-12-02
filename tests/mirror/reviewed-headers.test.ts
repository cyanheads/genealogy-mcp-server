/** @fileoverview Reviewed Archive headers exercised through the real signature and projection path. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { archiveSync } from '../../src/services/mirror/archive-ingest.js';
import { type MirrorFile, mirrorFiles } from '../../src/services/mirror/mirror-sources.js';

const archiveEvidence = readFileSync(
  new URL('../../docs/api/index-sources.md', import.meta.url),
  'utf8',
);

afterEach(() => vi.unstubAllGlobals());

function download(file: MirrorFile, body: Buffer) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(new Uint8Array(body))),
  );
  const sample = { ...file, bytes: body.length, md5: createHash('md5').update(body).digest('hex') };
  const sync = archiveSync([sample], 'death');
  return sync({ mode: 'init', signal: new AbortController().signal });
}

it.each([2016, 2017, 2018])('imports the reviewed Minnesota %i header', async (year) => {
  const heading = archiveEvidence.match(/^ {2}(st_file_nbr,.*,decd_embalmed)$/m)?.[1];
  const file = mirrorFiles.find(({ name }) => name.includes(`${year}_Minnesota_Death_file`));
  if (!heading || !file) throw new Error(`Missing reviewed Minnesota ${year} fixture`);

  const row = heading.split(',').map((column) => {
    switch (column) {
      case 'decd_first_name':
        return 'Fixture';
      case 'decd_last_name':
        return 'Person';
      case 'death_date':
        return `${year}-01-02`;
      case 'decd_embalmed':
        return 'MN-OMIT';
      default:
        return '';
    }
  });
  const gen = download(file, Buffer.from(`${heading}\r\n${row.join(',')}\r\n`));
  const page = await gen.next();
  expect(page.value).toMatchObject({
    records: [{ body: expect.stringContaining('Fixture Person'), year }],
    checkpoint: '01/[{"input":1,"accepted":1}]',
  });
  expect(JSON.stringify(page.value)).not.toContain('MN-OMIT');
  expect((await gen.next()).done).toBe(true);
});

it('decodes Minnesota 2020 YTD city text as Windows-1252', async () => {
  const heading = archiveEvidence.match(
    /^ {2}(st_file_nbr,.*,was_or_will_decedent_be_embalmed)$/m,
  )?.[1];
  const file = mirrorFiles.find(({ layout }) => layout === 'mn_modern');
  if (!heading || !file) throw new Error('Missing reviewed Minnesota 2020 fixture');
  const fixture = new Map([
    ['decd_first_name', 'Fixture'],
    ['decd_last_name', 'Person'],
    ['death_date', '2020-01-02'],
    ['decd_birth_city', 'Town\x92s End'],
    ['was_or_will_decedent_be_embalmed', 'MN-OMIT'],
  ]);
  const row = heading.split(',').map((column) => fixture.get(column) ?? '');
  const gen = download(file, Buffer.from(`${heading}\r\n${row.join(',')}\r\n`, 'latin1'));
  const page = await gen.next();
  expect(page.value).toMatchObject({
    records: [{ body: expect.stringContaining('Town’s End'), year: 2020 }],
    checkpoint: '01/[{"input":1,"accepted":1}]',
  });
  expect(JSON.stringify(page.value)).not.toContain('MN-OMIT');
});

const vermontHeader =
  'FirstName,MiddleName,LastName,DOD_Month,DOD_Day,DOD_Year,Sex,Town of Death,FatherLastName';

it('preserves Vermont interior quotes and drops the father field without shifting columns', async () => {
  const file = mirrorFiles.find(({ layout }) => layout === 'vt');
  if (!file) throw new Error('Missing reviewed Vermont fixture');
  const row = 'Fixture,Middle "Nick",Person,01,02,2020,F,Fixture Town,VT"OMIT,';
  const gen = download(file, Buffer.from(`${vermontHeader}\r\n${row}\r\n`));
  const page = await gen.next();
  expect(page.value).toMatchObject({
    records: [{ body: expect.stringContaining('Fixture Middle \\"Nick\\" Person'), year: 2020 }],
    checkpoint: '01/[{"input":1,"accepted":1}]',
  });
  expect(JSON.stringify(page.value)).not.toContain('OMIT');
});

it('rejects quote syntax at the start of a Vermont field even when raw row width matches', async () => {
  const file = mirrorFiles.find(({ layout }) => layout === 'vt');
  if (!file) throw new Error('Missing reviewed Vermont fixture');
  const row = 'Fixture,"Private,Person,01,02,2020,F,Fixture Town,VT-OMIT,';
  const gen = download(file, Buffer.from(`${vermontHeader}\r\n${row}\r\n`));
  await expect(gen.next()).rejects.toHaveProperty(
    'message',
    `Unexpected quoted Vermont CSV field in ${file.name}.`,
  );
});
