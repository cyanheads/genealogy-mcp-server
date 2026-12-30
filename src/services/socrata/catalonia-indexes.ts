/**
 * @fileoverview People tried by Franco-era military courts in Catalonia, 1938–1978.
 * @module services/socrata/catalonia-indexes
 */

import { foldWords } from '../genealogy/name-folding.js';
import { readDateParts } from '../genealogy/source-date.js';
import type { Index } from './index-definition.js';
import { cell } from './socrata-row.js';

/** Spanish province names the source writes in Catalan with different words. */
const catalanProvinces = new Map([
  ['LERIDA', 'Lleida'],
  ['GERONA', 'Girona'],
  ['ALICANTE', 'Alacant'],
  ['ZARAGOZA', 'Saragossa'],
  ['HUESCA', 'Osca'],
  ['TERUEL', 'Terol'],
  ['CASTELLON', 'Castelló'],
  ['VIZCAYA', 'Biscaia'],
  ['GUIPUZCOA', 'Guipúscoa'],
  ['ALAVA', 'Àlaba'],
  ['CORUNA', 'Corunya'],
  ['ORENSE', 'Ourense'],
  ['LEON', 'Lleó'],
  ['CADIZ', 'Cadis'],
  ['CORDOBA', 'Còrdova'],
  ['CUENCA', 'Conca'],
  ['BALEARES', 'Illes Balears'],
]);

/** Towns are filed under their name with the article last (`Vendrell, el`), so a leading one is dropped. */
function catalanPlaces(place: string) {
  const bare = place.replace(/^(?:(?:els?|la|les|los|las|lo) |l['’] ?)/iu, '');
  const province = catalanProvinces.get(foldWords(bare));
  return [...(bare === place ? [] : [bare]), ...(province ? [province] : [])];
}

const knownAge = (value: string | undefined) => {
  const age = Number(value ?? Number.NaN);
  return age >= 12 && age <= 120 ? age : undefined;
};
const place = (column: string, key: string) =>
  [
    [`municipi_${column}`, `${key}_town`],
    [`pedanies_agregats_${column.replace('_ncia', 'encia')}`, `${key}_village`],
    [`comarca_${column}`, `${key}_county`],
    [`prov_ncia_${column}`, `${key}_province`],
    [`comunitat_aut_noma_${column}`, `${key}_region`],
    [`pa_s_${column}`, `${key}_country`],
  ] as const;

export const cataloniaIndexes: Index[] = [
  {
    id: 'es_catalonia_trials',
    country: 'ES',
    region: ['CATALONIA', 'CATALUNYA', 'CATALUNA'],
    portal: 'analisi.transparenciacatalunya.cat',
    dataset: '3bjt-k7vu',
    publisher: 'Arxiu Nacional de Catalunya',
    countDate: '2026-12-26',
    observedRows: 69834,
    pageLimit: 700,
    kind: 'court case',
    group: 'court',
    window: 'lifetime',
    catalogueYears: [1936, 1978],
    description:
      'People tried by Franco-era military courts in Catalonia, 1938–1978, most of them in 1938–1942. Years are the year the case opened. The archive reference identifies the file to request. Places and court terms are in Catalan. Given names often appear in Spanish. Try José as well as Josep.',
    parties: [{ role: 'defendant', first: 'nom', last: 'cognoms', wholeWords: true }],
    date: 'any_inicial',
    year: 'any_inicial',
    numericYear: true,
    readDate: (row) => readDateParts([cell(row, 'any_inicial')], [1936, 1978]),
    age: {
      read: (row) => knownAge(cell(row, 'edat')),
      year: (row) => Number(cell(row, 'any_inicial')) || undefined,
      sql: { age: 'case(edat between 12 and 120, edat)', year: 'any_inicial' },
    },
    withholdByBirth: true,
    places: [
      'municipi_naixement',
      'comarca_naixement',
      'prov_ncia_naixement',
      'municipi_resid_ncia',
      'comarca_resid_ncia',
      'prov_ncia_resid_ncia',
    ],
    eventPlaces: [],
    placeMatch: 'words',
    placeVariants: catalanPlaces,
    placeFilter:
      'whole words of the birthplace or residence at town, county (comarca) or province level, such as Reus or Baix Camp',
    detail: [
      ['codi', 'record_code'],
      ['sexe', 'sex', (value) => (value === 'Home' ? 'male' : value === 'Dona' ? 'female' : value)],
      ['edat', 'age', (value) => (knownAge(value) === undefined ? undefined : value)],
      ...place('naixement', 'birthplace'),
      ...place('resid_ncia', 'residence'),
      ['tipus_procediment_1', 'proceeding', (value) => value.replace(/ ?\[\]$/u, '')],
      ['tipus_procediment_2', 'proceeding_type'],
      ['num_causa', 'case_number'],
      ['any_aprovaci_sen_o_altra_resol', 'year_decided'],
      ['pena', 'outcome'],
      ['commutaci_indult_demanat', 'commuted_or_pardoned_to'],
      ['afusellades', 'executed'],
      ['ref_num_arxiu', 'archive_reference'],
    ],
  },
];
