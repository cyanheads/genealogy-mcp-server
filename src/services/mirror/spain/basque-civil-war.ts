/**
 * @fileoverview Read Basque Civil War fatalities published by Gogora (Open Data Euskadi, CC BY 4.0).
 * @module services/mirror/spain/basque-civil-war
 */
import type { GenealogyDate, RecordSource, SourceDescriptor } from '../../genealogy/records.js';
import { readPartialDate } from '../../genealogy/source-date.js';
import { jsonRows } from '../json-rows.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import { checkedBytes } from '../mirror-sync.js';
import { surnameIndex } from '../name-tokens.js';
import type { ProjectedRow } from '../project-row.js';
import { dated, joined, present, wordsIndex } from '../row-reader.js';

export const basqueLayout = 'es_basque_civil_war' as const;

/** Verified SHA-256 over the sorted 22-key schema of `victimas_guerra_civil.json`. */
export const basqueLayoutSignature =
  '6eb09cc823f22d4ab6c8792077cb41f619733af7a11b82f7df7c5a4d57af120f';

/** Exact 21 reviewed string keys projected from Gogora's fatality dataset. */
export const basqueAllowedKeys: ReadonlySet<string> = new Set([
  'Apellidos',
  'Batallon',
  'Biografia',
  'Causamuerte',
  'Edad',
  'Estadocivil',
  'Fechafallecimiento',
  'Fechanacimiento',
  'Filiacionpoliticasocial',
  'Fuentes',
  'Lugarfallecimiento',
  'Lugarinhumacion',
  'Municipiodomicilio',
  'Municipiofallecimiento',
  'Municipionacimiento',
  'Nombre',
  'Numhijos',
  'Profesion',
  'Provinciadomicilio',
  'Provinciafallecimiento',
  'Provincianacimiento',
]);

/** Hard-excluded keys stripped before projection, storage, or FTS indexing in every policy mode. */
export const basqueIgnoredKeys: ReadonlySet<string> = new Set(['Nombrehijos']);

export type BasqueMirrorFile = Omit<MirrorFile, 'layout'> & {
  layout: typeof basqueLayout;
};

type MirrorTraits = Pick<RecordSource, 'pageLimit'> & Partial<RecordSource>;

const basquePage =
  'https://opendata.euskadi.eus/catalogo/-/victimas-mortales-de-la-guerra-civil-en-euskadi/';

const basqueAttribution =
  'Gogora - Instituto de la Memoria, la Convivencia y los Derechos Humanos (Open Data Euskadi, CC BY 4.0)';

const deathYears = [1936, 1955] as const;
const birthYears = [1850, 1945] as const;

const maritalStatuses = new Map<string, string>([
  ['C', 'married'],
  ['S', 'single'],
  ['V', 'widowed'],
  ['D', 'divorced'],
]);

/** Castilian and Basque province equivalents so either spelling matches in place search. */
const provinceAliases = new Map<string, readonly string[]>([
  ['gipuzkoa', ['Guipúzcoa']],
  ['guipuzcoa', ['Gipuzkoa']],
  ['bizkaia', ['Vizcaya']],
  ['vizcaya', ['Bizkaia']],
  ['araba', ['Álava']],
  ['alava', ['Araba']],
  ['araba/alava', ['Araba', 'Álava']],
  ['nafarroa', ['Navarra']],
  ['navarra', ['Nafarroa']],
]);

const namePlaceholder =
  /^(?:identifikatu\s+gabe\s*\/\s*sin\s+identificar|(?:soldado|cabo|requet[eé])\s+sin\s+identificar|sin\s+identificar|ezezaguna\s*\/\s*desconocid[oa]|ezezaguna|desconocid[oa])$/iu;

const placePlaceholder =
  /^(?:ezezaguna\s*\/\s*desconocid[oa]|desconocid[oa]|ezezaguna|identifikatu\s+gabe\s*\/\s*sin\s+identificar|sin\s+identificar)$/iu;

function cleanText(raw: string | undefined): string {
  const text = (raw ?? '').trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : '';
}

function cleanName(raw: string | undefined): string {
  const text = cleanText(raw);
  return !text || namePlaceholder.test(text) ? '' : text;
}

function cleanPlace(raw: string | undefined): string {
  const text = cleanText(raw);
  if (!text || placePlaceholder.test(text)) return '';
  if (!text.includes(',')) return text;
  const parts = text.split(',').map((part) => part.trim());
  if (!parts.some((part) => !part || placePlaceholder.test(part))) return text;
  return parts.filter((part) => part && !placePlaceholder.test(part)).join(', ');
}

/**
 * Parse a `YYYY-MM-DD` or `YYYY` date clamped to `[first, last]`. Out-of-range typos and
 * impossible calendar dates remain in `raw` only so they never pollute year filters.
 */
function readBasqueDate(
  raw: string,
  [first, last]: readonly [from: number, to: number],
): GenealogyDate | undefined {
  if (!raw) return undefined;
  const date = readPartialDate(raw);
  if (date.year === undefined || date.year < first || date.year > last) return { raw };
  if (date.month !== undefined && date.day !== undefined) {
    const probe = new Date(Date.UTC(date.year, date.month - 1, date.day));
    if (
      probe.getUTCFullYear() !== date.year ||
      probe.getUTCMonth() !== date.month - 1 ||
      probe.getUTCDate() !== date.day
    ) {
      return { raw };
    }
  }
  return date;
}

const particleSurname = /\b(?:de(?:\s+(?:la|las|los))?|del|san|santa)\s+[\p{L}\p{N}'’-]+/giu;

/**
 * Index compound surnames alongside bracketed `[...]` and parenthesized `(...)` Basque/Castilian
 * spelling variants so every individual surname token, particle-joined surname (`De la Torre`),
 * and stripped compound form matches.
 */
function basqueSurnameIndex(apellidos: string): string {
  if (!apellidos) return '';
  const stripped = apellidos.replace(/\[[^\]]*\]|\([^)]*\)/gu, ' ').trim();
  const segments = apellidos.split(/\[[^\]]*\]|\([^)]*\)/gu);
  const variants = [...apellidos.matchAll(/\[([^\]]+)\]|\(([^)]+)\)/gu)]
    .map((match) => (match[1] ?? match[2] ?? '').trim())
    .filter(Boolean);
  const particleRuns = [...stripped.matchAll(particleSurname)].map((match) => match[0]);
  const parts = [apellidos, stripped, ...segments, ...variants, ...particleRuns]
    .flatMap((part) => part.split(/[;,/]/u))
    .map((part) => part.trim())
    .filter(Boolean);
  return [...new Set(parts.flatMap((part) => surnameIndex(part).split(' ')))]
    .filter(Boolean)
    .join(' ');
}

function foldKey(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, '');
}

function basquePlacesIndex(...places: string[]): string {
  const expanded = places.flatMap((place) => {
    if (!place) return [];
    const aliases = provinceAliases.get(foldKey(place));
    return aliases ? [place, ...aliases] : [place];
  });
  return wordsIndex(...expanded);
}

/** Project one sanitized Basque Civil War record row, returning undefined for unidentified rows. */
export function projectBasqueRow(values: Record<string, string>): ProjectedRow | undefined {
  const given = cleanName(values.Nombre);
  const surname = cleanName(values.Apellidos);
  if (!given && !surname) return undefined;

  const deathDate = readBasqueDate(cleanText(values.Fechafallecimiento), deathYears);
  const birthDate = readBasqueDate(cleanText(values.Fechanacimiento), birthYears);

  const deathLocation = cleanPlace(values.Lugarfallecimiento);
  const deathMunicipality = cleanPlace(values.Municipiofallecimiento);
  const deathProvince = cleanPlace(values.Provinciafallecimiento);
  const burialPlace = cleanPlace(values.Lugarinhumacion);

  const birthMunicipality = cleanPlace(values.Municipionacimiento);
  const birthProvince = cleanPlace(values.Provincianacimiento);
  const residenceMunicipality = cleanPlace(values.Municipiodomicilio);
  const residenceProvince = cleanPlace(values.Provinciadomicilio);

  const eventPlace = joined(
    deathLocation,
    deathMunicipality && !deathLocation.toLowerCase().includes(deathMunicipality.toLowerCase())
      ? deathMunicipality
      : '',
    deathProvince,
  );
  const birthPlace = joined(birthMunicipality, birthProvince);
  const residence = joined(residenceMunicipality, residenceProvince);

  const maritalCode = cleanText(values.Estadocivil);
  const maritalStatus = maritalCode
    ? (maritalStatuses.get(maritalCode.toUpperCase()) ?? maritalCode)
    : '';

  return {
    first: wordsIndex(given),
    last: basqueSurnameIndex(surname),
    place: basquePlacesIndex(
      deathLocation,
      deathMunicipality,
      deathProvince,
      burialPlace,
      birthMunicipality,
      birthProvince,
      residenceMunicipality,
      residenceProvince,
    ),
    record: {
      record_type: 'death',
      persons: [{ name: [given, surname].filter(Boolean).join(' '), role: 'decedent' }],
      ...(deathDate && { event_date: deathDate }),
      ...(eventPlace && { event_place: eventPlace }),
      details: present({
        cause_of_death: cleanText(values.Causamuerte),
        burial_place: burialPlace,
        birth_date: dated(birthDate),
        age: cleanText(values.Edad),
        birth_place: birthPlace,
        residence,
        marital_status: maritalStatus,
        occupation: cleanText(values.Profesion),
        battalion: cleanText(values.Batallon),
        children_count: cleanText(values.Numhijos),
        political_affiliation: cleanText(values.Filiacionpoliticasocial),
        biography: cleanText(values.Biografia),
        sources: cleanText(values.Fuentes),
        license: 'CC BY 4.0',
        attribution: basqueAttribution,
      }),
    },
  };
}

/** Register `es_basque_civil_war` in `severalPlaces` so multi-part place queries split on commas. */
export const basqueSeveralPlaces = true;

export const basqueSource: SourceDescriptor = {
  id: 'es_basque_civil_war',
  kind: 'death',
  country: ['ES'],
  year_from: 1936,
  year_to: 1955,
  publisher: 'Gogora - Instituto de la Memoria, la Convivencia y los Derechos Humanos',
  url: basquePage,
  filters: [
    'first_name',
    'last_name',
    'year_from',
    'year_to',
    'birth_year_from',
    'birth_year_to',
    'place',
  ],
  place_filter:
    'the birthplace, residence, place of death or burial (Donostia, Bilbao, Gipuzkoa, Bizkaia, Araba)',
  access: 'mirror',
  description:
    'Spanish Civil War fatalities in the Basque Country (1936–1955, all sides, soldiers and civilians), compiled by Gogora under CC BY 4.0: 20,679 named entries with cause of death, battalion, occupation, political affiliation, biography, burial place, and archival sources. Compound surnames and bracketed or parenthesized Basque and Castilian spelling variants are indexed. About 1,406 entries lack a recorded death date and are omitted when filtering by year; out-of-range typo years remain in raw text only.',
};

export const basqueFiles: readonly BasqueMirrorFile[] = [
  {
    source: 'es_basque_civil_war',
    item: 'https://opendata.euskadi.eus/contenidos/ds_general/victimas_guerra_civil/opendata/',
    page: basquePage,
    name: 'victimas_guerra_civil.json',
    date: '2026-12-15',
    bytes: 14_599_263,
    md5: '4d3f90257f166fb3c3872763639a5176',
    layout: basqueLayout,
  },
];

export const basqueTraits: MirrorTraits = {
  pageLimit: 600,
  group: 'death',
  window: 'death',
  historical: false,
  region: ['BASQUE COUNTRY', 'EUSKADI', 'PAIS VASCO'],
  sparseBirthYears: true,
};

/** Build-time hook reading Gogora's JSON array in memory while hard-excluding `Nombrehijos`. */
export const basqueHook: SourceStoreHook = {
  async *readFileRows(file, chunks, context) {
    for await (const row of jsonRows(checkedBytes(file, chunks), {
      name: file.name,
      allowedKeys: basqueAllowedKeys,
      ignoredKeys: basqueIgnoredKeys,
      expectedSignature: basqueLayoutSignature,
      maxBytes: file.bytes,
      signal: context.signal,
    })) {
      yield projectBasqueRow(row);
    }
  },
};
