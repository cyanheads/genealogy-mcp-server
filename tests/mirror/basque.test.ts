/** @fileoverview Basque Civil War (Gogora) mirror projection, privacy hard-exclusion, and SQLite search tests. */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineMirror } from '@cyanheads/mcp-ts-core/mirror';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { recordSchema } from '../../src/services/genealogy/records.js';
import { formatData } from '../../src/services/genealogy/tool-fields.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import { jsonLayoutSignature } from '../../src/services/mirror/json-rows.js';
import { executeSearchQuery } from '../../src/services/mirror/mirror-query-worker.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { sourceStore, verifyStore } from '../../src/services/mirror/mirror-store.js';
import { mirrorSync, verifiedFileStats } from '../../src/services/mirror/mirror-sync.js';
import { nameTokens } from '../../src/services/mirror/name-tokens.js';
import {
  basqueAllowedKeys,
  basqueFiles,
  basqueHook,
  basqueIgnoredKeys,
  basqueLayoutSignature,
  basqueSeveralPlaces,
  basqueSource,
  basqueTraits,
  projectBasqueRow,
} from '../../src/services/mirror/spain/basque-civil-war.js';
import { words } from './row-fixture.js';

const signal = () => new AbortController().signal;

/** Real rows captured from `victimas_guerra_civil.json` (issue-63 `sample-25.json`). */
const capturedSampleRows: Record<string, string>[] = [
  {
    Apellidos: 'Ezezaguna/Desconocido',
    Nombre: 'Mariano',
    Provinciadomicilio: 'Gipuzkoa',
    Municipiodomicilio: 'Donostia / San Sebastián',
    Fechafallecimiento: '1936-09-23',
    Lugarfallecimiento: 'Donostia / San Sebastián',
    Provinciafallecimiento: 'Gipuzkoa',
    Lugarinhumacion: 'Donostia / San Sebastián, Cementerio de Polloe',
    Fuentes: 'Libro de cementerio Polloe',
  },
  {
    Apellidos: 'Ezezaguna/Desconocido',
    Nombre: 'Damián',
    Provinciadomicilio: 'Gipuzkoa',
    Municipiodomicilio: 'Donostia / San Sebastián',
    Causamuerte: 'Gudari/miliciano muerto en combate',
    Fechafallecimiento: '1936-09-23',
    Lugarfallecimiento: 'Donostia / San Sebastián, Egia',
    Provinciafallecimiento: 'Gipuzkoa',
    Lugarinhumacion: 'Donostia / San Sebastián, Cementerio de Polloe',
    Fuentes: 'Libro de cementerio Polloe',
  },
  {
    Apellidos: 'Ezezaguna/Desconocido',
    Nombre: 'Manuel',
    Provincianacimiento: 'Ezezaguna / Desconocida',
    Provinciadomicilio: 'Ezezaguna / Desconocida',
    Causamuerte: 'Muerto en el frente sublevado',
    Fechafallecimiento: '1936-08-11',
    Lugarfallecimiento: 'Alto de Izaskun',
    Provinciafallecimiento: 'Gipuzkoa',
    Lugarinhumacion: 'Ibarra, Cementerio',
    Fuentes: 'AHDSS-DEAH San Bartolomé de Ibarra T.4 f.71 nº10 tres',
  },
  {
    Apellidos: 'Ezezaguna/Desconocido',
    Nombre: 'Félix',
    Provincianacimiento: 'Ezezaguna / Desconocida',
    Provinciadomicilio: 'Ezezaguna / Desconocida',
    Batallon: 'Artilería',
    Causamuerte: 'Muerto en el frente sublevado',
    Provinciafallecimiento: 'Ezezaguna / Desconocida',
    Lugarinhumacion: 'Bergara, Cementerio',
    Fuentes: 'AHDSS-DEAH San Pedro Apóstol, Bergara T.12 hojas sueltas',
  },
  {
    Apellidos: 'Identifikatu gabe/Sin identificar',
    Nombre: 'Soldado sin identificar',
    Provincianacimiento: 'Cáceres',
    Municipionacimiento: 'Cáceres',
    Causamuerte: 'Muerto en el frente sublevado',
    Provinciafallecimiento: 'Ezezaguna / Desconocida',
    Lugarinhumacion: 'Bergara, Cementerio',
    Fuentes: 'AHDSS-DEAH San Pedro Apóstol, Bergara T.12 hojas sueltas',
  },
  {
    Apellidos: 'Identifikatu gabe/Sin identificar',
    Nombre: 'Requete sin identificar',
    Causamuerte: 'Muerto en el frente sublevado',
    Provinciafallecimiento: 'Ezezaguna / Desconocida',
    Lugarinhumacion: 'Bergara, Cementerio',
    Fuentes: 'AHDSS-DEAH San Pedro Apóstol, Bergara T.12 hojas sueltas',
  },
  {
    Apellidos: 'Identifikatu gabe/Sin identificar',
    Nombre: 'Identifikatu gabe/Sin identificar',
    Provincianacimiento: 'Ezezaguna / Desconocida',
    Provinciadomicilio: 'Ezezaguna / Desconocida',
    Batallon: 'Regulares',
    Causamuerte: 'Muerto en el frente sublevado',
    Provinciafallecimiento: 'Ezezaguna / Desconocida',
    Lugarinhumacion: 'Bergara, Cementerio',
    Fuentes: 'AHDSS-DEAH San Pedro Apóstol, Bergara T.12 hojas sueltas',
  },
  {
    Apellidos: 'Identifikatu gabe/Sin identificar',
    Nombre: 'Soldado Sin Identificar',
    Provincianacimiento: 'Ezezaguna / Desconocida',
    Provinciadomicilio: 'Ezezaguna / Desconocida',
    Municipiodomicilio: 'Desconocido',
    Causamuerte: 'Muerto en el frente sublevado',
    Provinciafallecimiento: 'Ezezaguna / Desconocida',
    Lugarinhumacion: 'Bergara, Cementerio',
    Fuentes: 'AHDSS-DEAH San Pedro Apóstol, Bergara T.12 hojas sueltas',
  },
  {
    Apellidos: 'Identifikatu gabe/Sin identificar',
    Nombre: 'Cabo Sin Identificar',
    Provincianacimiento: 'Ezezaguna / Desconocida',
    Provinciadomicilio: 'Ezezaguna / Desconocida',
    Causamuerte: 'Muerto en el frente sublevado',
    Provinciafallecimiento: 'Ezezaguna / Desconocida',
    Lugarinhumacion: 'Bergara, Cementerio',
    Fuentes: 'AHDSS-DEAH San Pedro Apóstol, Bergara T.12 hojas sueltas',
  },
];

const livingChildSentinel = 'LIVING-CHILD-BASQUE-SENTINEL-9821';

/** Named rows exercising all remaining reviewed keys, surname variants, date typos, and `Nombrehijos`. */
const enrichedFixtureRows: Record<string, string>[] = [
  ...capturedSampleRows,
  {
    Apellidos: 'Etxebarria [Echevarría] Garay',
    Nombre: 'José [Jose] María',
    Fechanacimiento: '1908-04-12',
    Edad: '29',
    Provincianacimiento: 'Bizkaia',
    Municipionacimiento: 'Bilbao',
    Provinciadomicilio: 'Gipuzkoa',
    Municipiodomicilio: 'Eibar',
    Estadocivil: 'C',
    Profesion: 'Metalúrgico',
    Batallon: 'Batallón Larrañaga',
    Numhijos: '2',
    Nombrehijos: livingChildSentinel,
    Filiacionpoliticasocial: 'UGT',
    Biografia: 'Miliciano encuadrado en el frente de Bizkaia.',
    Causamuerte: 'Gudari/miliciano muerto en combate',
    Fechafallecimiento: '1937-05-19',
    Lugarfallecimiento: 'Monte Bizkargi',
    Municipiofallecimiento: 'Amorebieta-Etxano',
    Provinciafallecimiento: 'Bizkaia',
    Lugarinhumacion: 'Derio, Cementerio de Vista Alegre',
    Fuentes: 'Registro Civil de Bilbao; Archivo Gogora',
  },
  {
    Apellidos: 'De la Torre (Latorre) Mendizabal',
    Nombre: 'Ezezaguna/Desconocido',
    Fechanacimiento: '2015-01-02',
    Estadocivil: 'S',
    Fechafallecimiento: '1036-09-03',
    Lugarfallecimiento: 'Desconocido,Desconocido',
    Provinciafallecimiento: 'Araba',
    Lugarinhumacion: 'Vitoria-Gasteiz, Cementerio de Santa Isabel',
    Fuentes: 'Archivo Histórico Provincial de Álava',
  },
  {
    Apellidos: 'Aguirre / Agirre',
    Nombre: 'desconocido',
    Fechanacimiento: '1895',
    Estadocivil: 'V',
    Fechafallecimiento: '1937',
    Municipiofallecimiento: 'Gernika-Lumo',
    Provinciafallecimiento: 'Bizkaia',
    Fuentes: 'Registro Civil de Gernika-Lumo',
  },
  {
    Apellidos: 'Zubizarreta Ormaetxea',
    Nombre: 'Miren',
    Fechanacimiento: '1916-04-06',
    Estadocivil: 'D',
    Fechafallecimiento: '1917-06-17',
    Municipiodomicilio: 'Tolosa',
    Provinciadomicilio: 'Gipuzkoa',
    Fuentes: 'Libro parroquial de Tolosa',
  },
];

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'genealogy-basque-test-'));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(tempDir, { recursive: true, force: true });
});

function fixtureFile(payload: string): MirrorFile {
  const bytes = Buffer.from(payload, 'utf8');
  return {
    ...basqueFiles[0]!,
    bytes: bytes.length,
    md5: createHash('md5').update(bytes).digest('hex'),
  } as unknown as MirrorFile;
}

function tokenMatch(field: 'first_name' | 'last_name' | 'place', term: string): string {
  const tokens = nameTokens(term);
  if (field === 'place') return `place : "${tokens.join(' ')}"`;
  const all = tokens.map((t) => `${field} : "${t}"`).join(' AND ');
  return field === 'last_name' && tokens.length > 1
    ? `((${all}) OR last_name : "${tokens.join('')}")`
    : all;
}

it('declares verified Basque metadata, 22-key SHA-256 layout signature, and traits', () => {
  expect(basqueAllowedKeys.size).toBe(21);
  expect(basqueAllowedKeys.has('Nombrehijos')).toBe(false);
  expect(basqueIgnoredKeys).toEqual(new Set(['Nombrehijos']));
  expect(jsonLayoutSignature([...basqueAllowedKeys, ...basqueIgnoredKeys])).toBe(
    basqueLayoutSignature,
  );
  expect(basqueLayoutSignature).toBe(
    '6eb09cc823f22d4ab6c8792077cb41f619733af7a11b82f7df7c5a4d57af120f',
  );
  expect(basqueSource).toMatchObject({
    id: 'es_basque_civil_war',
    kind: 'death',
    country: ['ES'],
    year_from: 1936,
    year_to: 1955,
    access: 'mirror',
  });
  expect(basqueFiles[0]).toMatchObject({
    source: 'es_basque_civil_war',
    name: 'victimas_guerra_civil.json',
    date: '2026-12-15',
    bytes: 14_599_263,
    md5: '4d3f90257f166fb3c3872763639a5176',
    layout: 'es_basque_civil_war',
  });
  expect(basqueTraits).toEqual({
    pageLimit: 600,
    group: 'death',
    window: 'death',
    historical: false,
    region: ['BASQUE COUNTRY', 'EUSKADI', 'PAIS VASCO'],
    sparseBirthYears: true,
  });
  expect(basqueSeveralPlaces).toBe(true);
});

it('drops fully unidentified placeholders while keeping single-field-known rows and stripping place placeholders', () => {
  // Rows 4..8 of capturedSampleRows are fully unidentified soldiers/requetes/cabos.
  for (const unidentified of capturedSampleRows.slice(4)) {
    expect(projectBasqueRow(unidentified)).toBeUndefined();
  }

  // Row 0 (Mariano): surname is Ezezaguna/Desconocido -> keep given name only.
  const mariano = projectBasqueRow(capturedSampleRows[0]!);
  expect(mariano?.record).toEqual({
    record_type: 'death',
    persons: [{ name: 'Mariano', role: 'decedent' }],
    event_date: { raw: '1936-09-23', year: 1936, month: 9, day: 23 },
    event_place: 'Donostia / San Sebastián, Gipuzkoa',
    details: {
      burial_place: 'Donostia / San Sebastián, Cementerio de Polloe',
      residence: 'Donostia / San Sebastián, Gipuzkoa',
      sources: 'Libro de cementerio Polloe',
      license: 'CC BY 4.0',
      attribution:
        'Gogora - Instituto de la Memoria, la Convivencia y los Derechos Humanos (Open Data Euskadi, CC BY 4.0)',
    },
  });
  expect(words(mariano?.first)).toBe('mariano');
  expect(mariano?.last).toBe('');
  expect(words(mariano?.place)).toContain('guipuzcoa');
  expect(words(mariano?.place)).toContain('polloe');

  // Row 3 (Félix): undated death + Ezezaguna / Desconocida places stripped, Bergara burial retained.
  const felix = projectBasqueRow(capturedSampleRows[3]!);
  expect(felix?.record).not.toHaveProperty('event_date');
  expect(felix?.record).not.toHaveProperty('event_place');
  expect(felix?.record.details).toMatchObject({
    battalion: 'Artilería',
    cause_of_death: 'Muerto en el frente sublevado',
    burial_place: 'Bergara, Cementerio',
  });
  expect(felix?.record.details).not.toHaveProperty('birth_place');
  expect(felix?.record.details).not.toHaveProperty('residence');
  expect(words(felix?.place)).toBe('bergara cementerio');

  // Given-name-unknown rows ("Ezezaguna/Desconocido" and lowercase "desconocido") keep surname.
  const surnameOnly = projectBasqueRow(enrichedFixtureRows[11]!);
  expect(surnameOnly?.record.persons).toEqual([{ name: 'Aguirre / Agirre', role: 'decedent' }]);
  expect(surnameOnly?.first).toBe('');
  expect(words(surnameOnly?.last)).toContain('aguirre');
  expect(words(surnameOnly?.last)).toContain('agirre');
});

it('clamps death years to [1936, 1955], birth years to [1850, 1945], labels Estadocivil, and keeps typos in raw only', () => {
  // Typo death date 1036-09-03 and typo birth date 2015-01-02 stay in raw only.
  const typos = projectBasqueRow(enrichedFixtureRows[10]!);
  expect(typos?.record.event_date).toEqual({ raw: '1036-09-03' });
  expect(typos?.record.details.birth_date).toEqual({ raw: '2015-01-02' });
  expect(typos?.record.event_place).toBe('Araba');

  // Impossible calendar date stays in raw only.
  const badCal = projectBasqueRow({
    Apellidos: 'Ibarra',
    Nombre: 'Aitor',
    Fechafallecimiento: '1937-02-30',
    Fechanacimiento: '1963',
  });
  expect(badCal?.record.event_date).toEqual({ raw: '1937-02-30' });
  expect(badCal?.record.details.birth_date).toEqual({ raw: '1963' });

  // Boundary years included; just outside excluded.
  for (const [death, deathYear, birth, birthYear] of [
    ['1936-07-18', 1936, '1850', 1850],
    ['1955-12-31', 1955, '1945-01-01', 1945],
    ['1931-01-23', undefined, '1979-02-16', undefined],
    ['1837-06-09', undefined, '2018-10-02', undefined],
  ] as const) {
    const projected = projectBasqueRow({
      Apellidos: 'Uranga',
      Nombre: 'Jon',
      Fechafallecimiento: death,
      Fechanacimiento: birth,
    });
    expect(projected?.record.event_date?.year).toBe(deathYear);
    const parsedBirth = projected?.record.details.birth_date as { year?: number } | undefined;
    expect(parsedBirth?.year).toBe(birthYear);
  }

  // All four Estadocivil codes translate cleanly; unknown codes fall through unchanged.
  for (const [code, label] of [
    ['C', 'married'],
    ['S', 'single'],
    ['V', 'widowed'],
    ['D', 'divorced'],
    ['X', 'X'],
  ] as const) {
    const projected = projectBasqueRow({ Apellidos: 'Otero', Nombre: 'Luis', Estadocivil: code });
    expect(projected?.record.details.marital_status).toBe(label);
  }
});

it('ingests full 22-key JSON through sourceStore + mirrorSync, excludes Nombrehijos from SQLite/FTS in every policy mode, and serves searches', async () => {
  const payload = JSON.stringify(enrichedFixtureRows);
  const file = fixtureFile(payload);

  for (const cutoff of [1926, undefined] as const) {
    const dbPath = join(tempDir, `basque-${cutoff ?? 'unprotected'}.sqlite`);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Response(payload)),
    );
    const store = sourceStore(dbPath);
    try {
      const mirror = defineMirror({
        name: 'es_basque_civil_war',
        store,
        sync: mirrorSync([file], 'death', cutoff, {
          readFileRows: basqueHook.readFileRows,
          store,
        }),
      });
      await mirror.runSync({ mode: 'init', signal: signal() });
      const stats = verifiedFileStats((await store.readState()).checkpoint);
      // 13 total rows: 5 fully unidentified dropped -> 8 named rows accepted.
      expect(stats).toEqual([{ input: 13, accepted: 8 }]);
      await verifyStore(store, 'es_basque_civil_war', 8, true);
    } finally {
      await store.close();
    }

    // Raw SQLite file bytes must NEVER contain `Nombrehijos` or the child sentinel in either mode!
    const rawSqlite = await readFile(dbPath);
    expect(rawSqlite.includes(livingChildSentinel)).toBe(false);
    expect(rawSqlite.includes('Nombrehijos')).toBe(false);

    // FTS search for the excluded child sentinel returns 0.
    expect(
      executeSearchQuery({
        path: dbPath,
        match: tokenMatch('first_name', 'LIVING'),
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);

    // Compound surname + bracketed Basque/Castilian variant matching.
    for (const surname of [
      'Etxebarria',
      'Echevarria',
      'Garay',
      'Etxebarria Garay',
      'EtxebarriaGaray',
    ]) {
      const hit = executeSearchQuery({
        path: dbPath,
        match: `${tokenMatch('last_name', surname)} AND ${tokenMatch('place', 'Vizcaya')}`,
        yearFrom: 1936,
        yearTo: 1938,
        birthYearFrom: 1905,
        birthYearTo: 1910,
        limit: 10,
        offset: 0,
      });
      expect(hit.total, surname).toBe(1);
      const parsed = recordSchema.parse(JSON.parse(hit.rows[0]!.body));
      expect(parsed.details).toMatchObject({
        marital_status: 'married',
        occupation: 'Metalúrgico',
        battalion: 'Batallón Larrañaga',
        children_count: '2',
        political_affiliation: 'UGT',
        biography: 'Miliciano encuadrado en el frente de Bizkaia.',
        sources: 'Registro Civil de Bilbao; Archivo Gogora',
        license: 'CC BY 4.0',
      });
      expect(JSON.stringify(parsed)).not.toContain(livingChildSentinel);
      // Verify formatData renders exact JSON parity with structuredContent.
      const formatted = formatData(parsed)[0]!.text;
      const jsonBlock = /^(`{3,})json\n([\s\S]*?)\n\1(?:\n|$)/u.exec(formatted);
      expect(JSON.parse(jsonBlock?.[2] ?? '')).toEqual(parsed);
    }

    // Parenthesized surname variant & De la Torre compound join.
    for (const surname of ['Latorre', 'De la Torre', 'Delatorre', 'Mendizabal']) {
      expect(
        executeSearchQuery({
          path: dbPath,
          match: `${tokenMatch('last_name', surname)} AND ${tokenMatch('place', 'Alava')}`,
          limit: 10,
          offset: 0,
        }).total,
        surname,
      ).toBe(1);
    }

    // Clamped typos (death 1036 / 1917, birth 2015) are excluded by year filters yet still match by name!
    expect(
      executeSearchQuery({
        path: dbPath,
        match: tokenMatch('last_name', 'Latorre'),
        yearFrom: 1000,
        yearTo: 1955,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);
    expect(
      executeSearchQuery({
        path: dbPath,
        match: tokenMatch('last_name', 'Latorre'),
        birthYearFrom: 2000,
        birthYearTo: 2020,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);
    expect(
      executeSearchQuery({
        path: dbPath,
        match: tokenMatch('last_name', 'Zubizarreta'),
        yearFrom: 1910,
        yearTo: 1920,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);
    expect(
      executeSearchQuery({
        path: dbPath,
        match: tokenMatch('last_name', 'Zubizarreta'),
        birthYearFrom: 1915,
        birthYearTo: 1917,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);

    // Undated row (Félix) stays visible without year filter and matches burial place.
    const felixHit = executeSearchQuery({
      path: dbPath,
      match: `${tokenMatch('first_name', 'Felix')} AND ${tokenMatch('place', 'Bergara')}`,
      limit: 10,
      offset: 0,
    });
    expect(felixHit.total).toBe(1);

    // Place search hits Guipuzcoa (Castilian alias for Gipuzkoa) with pagination & offset past end.
    const page1 = executeSearchQuery({
      path: dbPath,
      match: tokenMatch('place', 'Guipuzcoa'),
      limit: 2,
      offset: 0,
    });
    expect(page1.total).toBe(5);
    expect(page1.rows).toHaveLength(2);
    const pastEnd = executeSearchQuery({
      path: dbPath,
      match: tokenMatch('place', 'Guipuzcoa'),
      limit: 2,
      offset: 10,
    });
    expect(pastEnd).toEqual({ total: 5, rows: [] });
  }
});

it('rejects unexpected JSON keys, layout drift, and MD5 mismatches with SourceIdentityError', async () => {
  const dbPath = join(tempDir, 'basque-errors.sqlite');
  const store = sourceStore(dbPath);
  try {
    // Unexpected key -> SourceIdentityError with zero value leakage.
    const withUnknown = JSON.stringify([
      ...enrichedFixtureRows,
      { Apellidos: 'Bad', Nombre: 'Row', SurpriseColumn: 'SECRET-BASQUE-LEAK' },
    ]);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Response(withUnknown)),
    );
    const badKeyGen = mirrorSync([fixtureFile(withUnknown)], 'death', undefined, {
      readFileRows: basqueHook.readFileRows,
      store,
    })({ mode: 'init', signal: signal() });
    await expect(badKeyGen.next()).rejects.toThrow(SourceIdentityError);

    // Missing keys (subset signature mismatch against expected 22-key signature) -> SourceIdentityError.
    const subsetOnly = JSON.stringify(capturedSampleRows);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Response(subsetOnly)),
    );
    const badSigGen = mirrorSync([fixtureFile(subsetOnly)], 'death', undefined, {
      readFileRows: basqueHook.readFileRows,
      store,
    })({ mode: 'init', signal: signal() });
    await expect(badSigGen.next()).rejects.toThrow('JSON layout changed');

    // Digest mismatch -> SourceIdentityError from checkedBytes.
    const valid = JSON.stringify(enrichedFixtureRows);
    const wrongDigestFile = { ...fixtureFile(valid), md5: '0'.repeat(32) };
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Response(valid)),
    );
    const badMd5Gen = mirrorSync([wrongDigestFile], 'death', undefined, {
      readFileRows: basqueHook.readFileRows,
      store,
    })({ mode: 'init', signal: signal() });
    await expect(badMd5Gen.next()).rejects.toThrow(SourceIdentityError);
  } finally {
    await store.close();
  }
});
