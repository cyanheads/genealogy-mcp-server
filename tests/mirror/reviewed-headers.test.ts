/** @fileoverview Reviewed Archive headers exercised through the real signature and projection path. */
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { csvRows } from '../../src/services/mirror/csv-rows.js';
import { sourceVersion } from '../../src/services/mirror/mirror-snapshot.js';
import {
  layoutSignatures,
  type MirrorFile,
  mirrorFiles,
  mirrorSources,
} from '../../src/services/mirror/mirror-sources.js';
import { mirrorSync } from '../../src/services/mirror/mirror-sync.js';
import { allowedColumns } from '../../src/services/mirror/project-row.js';
import { ensureMirrorSourcesRegistered } from '../../src/services/mirror/register-sources.js';

import { minnesota2016Header, minnesota2020Header } from './minnesota-headers.js';

afterEach(() => vi.unstubAllGlobals());

function download(file: MirrorFile, body: Buffer) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(new Uint8Array(body))),
  );
  const sample = { ...file, bytes: body.length, md5: createHash('md5').update(body).digest('hex') };
  const sync = mirrorSync([sample], 'death');
  return sync({ mode: 'init', signal: new AbortController().signal });
}

const minnesotaLegacyHeader = minnesota2016Header.replace(/,decd_embalmed$/u, '');

function csvRowFromColumns(header: string, values: Readonly<Record<string, string>>): string {
  return header
    .split(',')
    .map((column) => values[column] ?? '')
    .join(',');
}

it.each([2016, 2017, 2018, 2019])(
  'imports the reviewed Minnesota %i header and decodes Windows-1252 bytes (#91)',
  async (year) => {
    const heading = minnesota2016Header;
    const file = mirrorFiles.find(({ name }) => name.includes(`${year}_Minnesota_Death_file`));
    if (!file) throw new Error(`Missing reviewed Minnesota ${year} fixture`);

    const asciiRow = csvRowFromColumns(heading, {
      decd_first_name: 'Plain',
      decd_last_name: 'Ascii',
      death_date: `${year}-01-01`,
      decd_embalmed: 'MN-OMIT',
    });
    const row = csvRowFromColumns(heading, {
      decd_first_name: 'Fixture',
      decd_last_name: 'Person',
      death_date: `${year}-01-02`,
      disposition_cemetery_place: 'OTHER',
      disp_cemetery_place_other: 'ST FRAN\xC7OIS CEMETERY',
      decedent_occupation: 'OWNER\x92S CLERK',
      decd_marital_status: 'WIDOWED',
      decd_marital_status_code: 'W',
      spouse_first_name: 'PAT',
      spouse_last_name: 'O\x92NEIL',
      decd_embalmed: 'MN-OMIT',
    });
    const gen = download(file, Buffer.from(`${heading}\r\n${asciiRow}\r\n${row}\r\n`, 'latin1'));
    const page = await gen.next();
    expect(page.value).toMatchObject({
      records: [
        { body: expect.stringContaining('Plain Ascii'), year },
        { body: expect.stringContaining('Fixture Person'), year },
      ],
      checkpoint: '01/[{"input":2,"accepted":2}]',
    });
    const record = JSON.parse(
      (page.value as { records: Array<{ body: string }> }).records[1]?.body ?? '{}',
    ) as {
      details: Record<string, unknown>;
      persons: Array<{ name: string; role: string }>;
    };
    expect(record.details.cemetery).toBe('ST FRANÇOIS CEMETERY');
    expect(record.details.occupation).toBe('OWNER’S CLERK');
    expect(record.persons).toContainEqual({ name: 'PAT O’NEIL', role: 'spouse' });
    expect(JSON.stringify(page.value)).not.toContain('MN-OMIT');
    expect((await gen.next()).done).toBe(true);
  },
);

it('keeps mn_legacy on strict UTF-8 and retains mn_deaths sourceVersion 2 (#91)', async () => {
  expect(sourceVersion('mn_deaths')).toBe(2);
  expect(layoutSignatures.mn_2019).toBe(
    '041ede498f60d7a693ae671837e375d9074da904f1520809c7b55267b8927ce8',
  );

  const mn2012File = mirrorFiles.find(({ name }) => name.includes('2012_Minnesota_Death_file'));
  if (!mn2012File) throw new Error('Missing MN 2012 file');
  const row = csvRowFromColumns(minnesotaLegacyHeader, {
    decd_first_name: 'Fixture',
    decd_last_name: 'Person',
    death_date: '2012-01-02',
    disp_cemetery_place_other: 'ST FRAN\xC7OIS',
  });
  const gen = download(mn2012File, Buffer.from(`${minnesotaLegacyHeader}\r\n${row}\r\n`, 'latin1'));
  await expect(gen.next()).rejects.toThrow(`Invalid text encoding in ${mn2012File.name}.`);
});

it('decodes Minnesota 2020 YTD city text as Windows-1252', async () => {
  const heading = minnesota2020Header;
  const file = mirrorFiles.find(({ layout }) => layout === 'mn_modern');
  if (!file) throw new Error('Missing reviewed Minnesota 2020 fixture');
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

it('preserves Vermont interior quotes and projects FatherLastName without shifting columns (#53)', async () => {
  const file = mirrorFiles.find(({ layout }) => layout === 'vt');
  if (!file) throw new Error('Missing reviewed Vermont fixture');
  const row = 'Fixture,Middle "Nick",Person,01,02,2020,F,Fixture Town,St. "George",';
  const gen = download(file, Buffer.from(`${vermontHeader}\r\n${row}\r\n`));
  const page = await gen.next();
  expect(page.value).toMatchObject({
    records: [
      {
        body: expect.stringContaining('Fixture Middle \\"Nick\\" Person'),
        year: 2020,
      },
    ],
    checkpoint: '01/[{"input":1,"accepted":1}]',
  });
  const body = JSON.parse(
    (page.value as { records: Array<{ body: string }> }).records[0]?.body ?? '{}',
  ) as { details: Record<string, unknown> };
  expect(body.details).toEqual({ sex: 'F', father_surname: 'St. "George"' });
});

it('rejects quote syntax at the start of a Vermont field even when raw row width matches', async () => {
  const file = mirrorFiles.find(({ layout }) => layout === 'vt');
  if (!file) throw new Error('Missing reviewed Vermont fixture');
  const row = 'Fixture,"Private,Person,01,02,2020,F,Fixture Town,VT-OMIT,';
  const gen = download(file, Buffer.from(`${vermontHeader}\r\n${row}\r\n`));
  await expect(gen.next()).rejects.toHaveProperty(
    'message',
    `Unexpected quoted CSV field in ${file.name}.`,
  );
});

it('imports synthetic Minnesota legacy (mn_legacy) and Vermont rows through real layoutSignatures (#53)', async () => {
  const mn2012File = mirrorFiles.find(({ name }) => name.includes('2012_Minnesota_Death_file'));
  if (!mn2012File) throw new Error('Missing MN 2012 file');
  const mnRows = [
    // Row 0: born 1928 (< 1942) -> parents kept, OTHER cemetery fallback resolved, excluded medical/street/informant scrubbed.
    csvRowFromColumns(minnesotaLegacyHeader, {
      st_file_nbr: '2012-MN-000001',
      decd_first_name: 'ALEX',
      decd_middle_name: 'LORENZ',
      decd_last_name: 'FIXTURE',
      birth_date: '1928-05-10',
      death_date: '2012-01-15',
      father_first_name: 'PAT',
      father_last_name: 'FIXTURE',
      mother_first_name: 'CLARA',
      mother_maiden_name: 'EXAMPLE',
      disposition_cemetery_place: 'OTHER',
      disp_cemetery_place_other: 'OAKWOOD CEMETERY',
      disposition_cemetery_city: 'RIVERTON',
      decedent_occupation: 'CARPENTER',
      decedent_industry: 'CONSTRUCTION',
      decd_armed_flag: 'Y',
      residence_street: '100 MAIN ST',
      residence_city: 'RIVERTON',
      residence_county: 'EXAMPLE',
      residence_state: 'MINNESOTA',
      cause_of_death_line_a: 'SYNTHETIC-MEDICAL-VALUE',
      informant_last_name: 'SYNTHETIC-INFORMANT',
    }),
    // Row 1: born 1984 (>= 1942) -> parents withheld under cutoff 1942.
    csvRowFromColumns(minnesotaLegacyHeader, {
      st_file_nbr: '2012-MN-000002',
      decd_first_name: 'JANE',
      decd_middle_name: 'J',
      decd_last_name: 'FIXTURE',
      birth_date: '1984-03-15',
      death_date: '2012-02-20',
      father_first_name: 'WITHHELD',
      father_last_name: 'PARENT',
      mother_first_name: 'WITHHELD',
      mother_maiden_name: 'PARENT',
    }),
    // Row 2: placeholder mother surname (`NOT KNOWN`) stripped to `ANN`.
    csvRowFromColumns(minnesotaLegacyHeader, {
      st_file_nbr: '2012-MN-000003',
      decd_first_name: 'SAM',
      decd_last_name: 'EXAMPLE',
      birth_date: '1930-01-12',
      death_date: '2012-03-04',
      mother_first_name: 'ANN',
      mother_maiden_name: 'NOT KNOWN',
    }),
    // Row 3: MARRIED (M) -> living spouse withheld under cutoff 1942.
    csvRowFromColumns(minnesotaLegacyHeader, {
      st_file_nbr: '2012-MN-000004',
      decd_first_name: 'ROBIN',
      decd_last_name: 'FIXTURE',
      birth_date: '1935-04-20',
      death_date: '2012-04-10',
      decd_marital_status: 'MARRIED',
      decd_marital_status_code: 'M',
      spouse_first_name: 'TAYLOR',
      spouse_last_name: 'LIVINGFIXTURE',
    }),
    // Row 4: WIDOWED (W) -> predeceased spouse retained under cutoff 1942.
    csvRowFromColumns(minnesotaLegacyHeader, {
      st_file_nbr: '2012-MN-000005',
      decd_first_name: 'CASEY',
      decd_last_name: 'EXAMPLE',
      birth_date: '1931-08-08',
      death_date: '2012-05-01',
      decd_marital_status: 'WIDOWED',
      decd_marital_status_code: 'W',
      spouse_first_name: 'MORGAN',
      spouse_last_name: 'WIDOWEDFIXTURE',
    }),
  ];
  const mn2012Buf = Buffer.from(`${minnesotaLegacyHeader}\r\n${mnRows.join('\r\n')}\r\n`, 'utf8');
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(new Uint8Array(mn2012Buf))),
  );
  const mn2012Sample = {
    ...mn2012File,
    bytes: mn2012Buf.length,
    md5: createHash('md5').update(mn2012Buf).digest('hex'),
  };
  const mn2012Page = (
    await mirrorSync(
      [mn2012Sample],
      'death',
      1942,
    )({
      mode: 'init',
      signal: new AbortController().signal,
    }).next()
  ).value as { records: Array<{ body: string }> };
  expect(mn2012Page.records).toHaveLength(5);
  const bodies = mn2012Page.records.map(
    (r) =>
      JSON.parse(r.body) as {
        persons: Array<{ name: string; role: string }>;
        details: Record<string, unknown>;
      },
  );
  expect(bodies[0]).toMatchObject({
    persons: [
      { name: 'ALEX LORENZ FIXTURE', role: 'decedent' },
      { name: 'PAT FIXTURE', role: 'father' },
      { name: 'CLARA EXAMPLE', role: 'mother' },
    ],
    details: {
      state_file_number: '2012-MN-000001',
      cemetery: 'OAKWOOD CEMETERY',
      cemetery_city: 'RIVERTON',
      occupation: 'CARPENTER',
      industry: 'CONSTRUCTION',
      armed_forces: 'Y',
      residence_city: 'RIVERTON',
      residence_county: 'EXAMPLE',
      residence_state: 'MINNESOTA',
    },
  });
  expect(bodies[1]?.persons).toEqual([{ name: 'JANE J FIXTURE', role: 'decedent' }]);
  expect(bodies[2]?.persons).toContainEqual({ name: 'ANN', role: 'mother' });
  expect(bodies[3]?.persons.some((p) => p.role === 'spouse')).toBe(false);
  expect(bodies[4]?.persons).toContainEqual({ name: 'MORGAN WIDOWEDFIXTURE', role: 'spouse' });
  // Zero excluded or withheld data (medical causes, streets, informants, living spouse, withheld parents) in any projected record.
  expect(JSON.stringify(bodies)).not.toContain('SYNTHETIC-MEDICAL-VALUE');
  expect(JSON.stringify(bodies)).not.toContain('SYNTHETIC-INFORMANT');
  expect(JSON.stringify(bodies)).not.toContain('100 MAIN ST');
  expect(JSON.stringify(bodies)).not.toContain('LIVINGFIXTURE');
  expect(JSON.stringify(bodies)).not.toContain('WITHHELD');

  // Synthetic VT fixture: FatherLastName projected cleanly and blank FatherLastName omitted.
  const vtFile = mirrorFiles.find(({ layout }) => layout === 'vt');
  if (!vtFile) throw new Error('Missing VT file');
  const vtRows = [
    'Alex,M,Fixture,01,05,2015,M,Montpelier,St. George,',
    'Jane,,Example,06,12,2018,F,Burlington,,',
  ];
  const vtBuf = Buffer.from(`${vermontHeader}\r\n${vtRows.join('\r\n')}\r\n`, 'utf8');
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Response(new Uint8Array(vtBuf))),
  );
  const vtSample = {
    ...vtFile,
    bytes: vtBuf.length,
    md5: createHash('md5').update(vtBuf).digest('hex'),
  };
  const vtPage = (
    await mirrorSync(
      [vtSample],
      'death',
    )({
      mode: 'init',
      signal: new AbortController().signal,
    }).next()
  ).value as { records: Array<{ body: string }> };
  expect(vtPage.records).toHaveLength(2);
  const vtBodies = vtPage.records.map(
    (r) => JSON.parse(r.body) as { details: Record<string, unknown> },
  );
  expect(vtBodies[0]?.details).toEqual({ sex: 'M', father_surname: 'St. George' });
  expect(vtBodies[1]?.details).toEqual({ sex: 'F' });
});

it('supports Wave 3 csvRows extensions: UTF-8 headers, unquoted TSV with quotes, looseQuotes, headerless columns, and explicit encodings (#55, #60, #66)', async () => {
  const signal = new AbortController().signal;
  const fromBytes = (buf: Buffer) =>
    (async function* () {
      yield buf;
    })();

  // 1. UTF-8 header (`Reg. o.ä.`) + unquoted TSV allowing literal `"` mid-field AND at field start (#55).
  const tsvHeaders = ['Name', 'Reg. o.ä.', 'Ort'];
  const tsvSig = createHash('sha256').update(JSON.stringify(tsvHeaders)).digest('hex');
  const tsvBuf = Buffer.from('Name\tReg. o.ä.\tOrt\nMüller\tS.M.S. "Magdeburg"\t"Kiel"\n', 'utf8');
  const tsvRows: Record<string, string>[] = [];
  for await (const read of csvRows(
    fromBytes(tsvBuf),
    {
      name: 'verlustlisten.tsv',
      signature: tsvSig,
      dialect: { delimiter: '\t', encoding: 'utf8', quote: null },
    },
    new Set(['Name', 'Reg. o.ä.', 'Ort']),
    signal,
  )) {
    tsvRows.push(read());
  }
  expect(tsvRows).toEqual([{ Name: 'Müller', 'Reg. o.ä.': 'S.M.S. "Magdeburg"', Ort: '"Kiel"' }]);

  // 2. Windows-1252 with non-ASCII header (`Löpnr`) + looseQuotes (#66).
  const looseHeaders = ['Löpnr', 'Namn'];
  const looseSig = createHash('sha256').update(JSON.stringify(looseHeaders)).digest('hex');
  const looseBuf = Buffer.from('L\xf6pnr;Namn\r\n42;"Anders "Smed" Persson"\r\n', 'latin1');
  const looseRows: Record<string, string>[] = [];
  for await (const read of csvRows(
    fromBytes(looseBuf),
    {
      name: 'Person.csv',
      signature: looseSig,
      dialect: { delimiter: ';', encoding: 'windows-1252', looseQuotes: true },
    },
    new Set(['Löpnr', 'Namn']),
    signal,
  )) {
    looseRows.push(read());
  }
  expect(looseRows).toEqual([{ Löpnr: '42', Namn: '"Anders "Smed" Persson"' }]);

  // 3. Headerless fixed-column CSV mode (`columns`, #66 Faangrullor.csv) + exact width validation.
  const fixedCols = ['EFTERNAMN', 'FOERNAMN', 'RULLANS_AAR'] as const;
  const headerlessBuf = Buffer.from('J\xf6nsson;Olof;1845\r\nSvensson;Per;1850\r\n', 'latin1');
  const headerlessRows: Record<string, string>[] = [];
  for await (const read of csvRows(
    fromBytes(headerlessBuf),
    {
      name: 'Faangrullor.csv',
      dialect: { delimiter: ';', encoding: 'windows-1252', columns: fixedCols },
    },
    new Set(['EFTERNAMN', 'RULLANS_AAR']),
    signal,
  )) {
    headerlessRows.push(read());
  }
  expect(headerlessRows).toEqual([
    { EFTERNAMN: 'Jönsson', RULLANS_AAR: '1845' },
    { EFTERNAMN: 'Svensson', RULLANS_AAR: '1850' },
  ]);

  // Wrong column count in headerless mode fails closed.
  const badHeaderless = csvRows(
    fromBytes(Buffer.from('Only;Two\r\n', 'latin1')),
    {
      name: 'Faangrullor.csv',
      dialect: { delimiter: ';', encoding: 'windows-1252', columns: fixedCols },
    },
    new Set(['EFTERNAMN']),
    signal,
  );
  await expect(badHeaderless.next()).rejects.toThrow('Unexpected CSV column count');
});

it('wires all 19 Wave 3 mirror sources, bound layoutSignatures, readers, dialects, and CLI-path registrations', async () => {
  ensureMirrorSourcesRegistered();
  const wave3Ids = [
    'de_ww1_casualties',
    'us_german_arrivals',
    'us_italian_arrivals',
    'us_russian_arrivals',
    'es_basque_civil_war',
    'se_medelstad_court',
    'se_vastra_harad_court',
    'se_ostersund_prison',
    'se_ostersund_hospital',
    'ro_war_dead',
    'za_cape_opgaaf',
    'za_cape_almanacs',
    'za_cape_emancipation',
    'za_cape_voortrekkers',
    'za_cape_voortrekker_marriages',
    'za_cape_runaways',
    'za_cape_petition_1779',
    'enslaved_org',
    'us_ssdi',
  ] as const;

  expect(mirrorSources).toHaveLength(55);
  for (const id of wave3Ids) {
    expect(
      mirrorSources.some((s) => s.id === id),
      id,
    ).toBe(true);
    expect(
      mirrorFiles.some((f) => f.source === id),
      id,
    ).toBe(true);
  }
  for (const [layout, digest] of Object.entries(layoutSignatures)) {
    expect(digest, layout).toMatch(/^[0-9a-f]{64}$/u);
  }

  // Bound layoutSignatures + registered dialects work via `layout` alone (no custom `signature` or `dialect`).
  const signal = new AbortController().signal;
  const fromBytes = (buf: Buffer) =>
    (async function* () {
      yield buf;
    })();
  const petitionBuf = Buffer.from(
    'chdr_id,name,name_suffix,rank,note\nPET-1,Jan van Riebeeck,,,\n',
  );
  const petitionRows: Record<string, string>[] = [];
  for await (const read of csvRows(
    fromBytes(petitionBuf),
    { name: 'petition1779_signatories.csv', layout: 'za_cape_petition_1779' },
    allowedColumns('za_cape_petition_1779'),
    signal,
  )) {
    petitionRows.push(read());
  }
  expect(petitionRows).toEqual([
    { chdr_id: 'PET-1', name: 'Jan van Riebeeck', name_suffix: '', rank: '', note: '' },
  ]);

  const prisonBuf = Buffer.from('Svensson;Per;30;Sunne;St\xf6ld;1;1850\r\n', 'latin1');
  const prisonRows: Record<string, string>[] = [];
  for await (const read of csvRows(
    fromBytes(prisonBuf),
    { name: 'Faangrullor.csv', layout: 'se_ostersund_prison' },
    allowedColumns('se_ostersund_prison'),
    signal,
  )) {
    prisonRows.push(read());
  }
  expect(prisonRows[0]).toMatchObject({ EFTERNAMN: 'Svensson', FOERNAMN: 'Per', BROTT: 'Stöld' });

  // Importing `mirror-build.ts` alone (the mirror-cli entry path, without mirror-provider.ts) registers everything.
  vi.resetModules();
  await import('../../src/services/mirror/mirror-build.js');
  const snapshotMod = await import('../../src/services/mirror/mirror-snapshot.js');
  const projectMod = await import('../../src/services/mirror/project-row.js');
  for (const hooked of [
    'us_ww2_pows',
    'us_wra_internees',
    'fi_ww2_casualties',
    'fi_ww2_pows',
    'fi_war_victims_1914_1922',
    'uk_middlesex_prisoners',
    'wa_biographical_index',
    'ie_galway_burials',
    'us_irish_famine_arrivals',
    'us_army_enlistments',
    'de_ww1_casualties',
    'us_german_arrivals',
    'us_italian_arrivals',
    'us_russian_arrivals',
    'es_basque_civil_war',
    'se_medelstad_court',
    'se_vastra_harad_court',
    'se_ostersund_prison',
    'se_ostersund_hospital',
    'ro_war_dead',
    'za_cape_opgaaf',
    'za_cape_emancipation',
    'za_cape_voortrekker_marriages',
    'za_cape_runaways',
    'enslaved_org',
    'us_ssdi',
    'us_census_1940',
  ]) {
    expect(snapshotMod.getSourceHook(hooked), hooked).toBeDefined();
  }
  expect(projectMod.protectedSource('enslaved_org')).toBe(true);
  expect(projectMod.protectedSource('us_army_enlistments')).toBe(true);
  expect(projectMod.protectedSource('us_census_1940')).toBe(true);
  expect(projectMod.allowedColumns('za_cape_opgaaf').has('chdr_id')).toBe(true);
  expect(projectMod.allowedColumns('de_ww1_casualties').has('Reg. o.ä.')).toBe(true);
  expect(snapshotMod.hasSeveralPlaces('ro_war_dead')).toBe(true);
  expect(snapshotMod.hasSeveralPlaces('enslaved_org')).toBe(true);
});
