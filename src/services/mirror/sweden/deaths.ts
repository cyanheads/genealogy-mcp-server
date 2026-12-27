/**
 * @fileoverview Read entries of the Swedish death and burial registers.
 * @module services/mirror/sweden/deaths
 */
import { dated, joined, present, wordsIndex } from '../row-reader.js';
import {
  placesIndex,
  readRegisterDate,
  registerReader,
  standardized,
  surnamesIndex,
  viewerUrl,
} from './fields.js';

/** The registers run from 1600 to 1951. */
const years = [1600, 1955] as const;

const dateMeanings = new Map([
  ['anträffad', 'body found'],
  ['begravning', 'burial'],
  ['död', 'death'],
  ['dödförklarad', 'declared dead'],
  ['ej angivet', 'not stated'],
  ['testamente', 'will'],
]);
const sexes = new Map([
  ['K', 'female'],
  ['M', 'male'],
]);
const maritalStatuses = new Map([
  ['gift', 'married'],
  ['ogift', 'unmarried'],
  ['skild', 'divorced'],
  ['trolovad', 'betrothed'],
  ['änkling', 'widowed'],
]);
const birthStatuses = new Map([
  ['inom äktenskapet', 'born in wedlock'],
  ['trolovningsbarn', 'child of a betrothed couple'],
  ['utom äktenskapet', 'born out of wedlock'],
]);

/** The relative's role toward the deceased, by the words the registers use. */
const relations = new Map(
  Object.entries({
    brother: ['bror', 'broder'],
    'brother-in-law': ['svåger'],
    daughter: ['dotter'],
    employer: ['arbetsgivare'],
    father: ['fader', 'far'],
    fiancé: ['fästman'],
    'foster father': ['fosterfader', 'fosterfar'],
    'foster mother': ['fostermoder', 'fostermor'],
    husband: ['make', 'man'],
    'late father': ['avliden fader', 'afliden fader', 'afl. fader'],
    'late husband': ['avliden make', 'afliden make', 'afl. make'],
    'late mother': ['avliden moder', 'afliden moder'],
    'late wife': ['avliden maka', 'afliden maka'],
    'master of the household': ['husbonde'],
    'maternal grandfather': ['morfar', 'morfader'],
    'maternal grandmother': ['mormor', 'mormoder'],
    'maternal uncle': ['morbror', 'morbroder'],
    mother: ['moder', 'mor'],
    'paternal grandfather': ['farfar', 'farfader'],
    'paternal uncle': ['farbror', 'farbroder'],
    sister: ['syster'],
    son: ['son'],
    'son-in-law': ['svärson', 'swärson', 'måg'],
    stepfather: [
      'styvfader',
      'styvfar',
      'styffader',
      'styffar',
      'stiffader',
      'stiuffader',
      'stjuffader',
      'stjuffar',
    ],
    stepmother: ['styvmoder', 'styvmor'],
    wife: ['maka', 'hustru'],
  }).flatMap(([role, words]) => words.map((word) => [word, role] as const)),
);

const ageUnits = [
  ['Ar', 'year', 'å'],
  ['Manad', 'month', 'm'],
  ['Vecka', 'week', 'v'],
  ['Dag', 'day', 'd'],
] as const;

const count = (value: string, unit: string) => `${value} ${unit}${value === '1' ? '' : 's'}`;

/** `70å6m` or the separate year, month, week and day columns, in English. */
function readAge(recorded: string, column: (name: (typeof ageUnits)[number][0]) => string) {
  const parts = ageUnits.flatMap(([name, unit]) =>
    /^[1-9]\d*$/u.test(column(name)) ? [count(column(name), unit)] : [],
  );
  if (parts.length) return parts.join(' ');
  if (!/^(?:\d+[åmvd])+$/u.test(recorded)) return recorded;
  return [...recorded.matchAll(/(\d+)([åmvd])/gu)]
    .map(([, value = '', letter]) =>
      count(value, ageUnits.find(([, , short]) => short === letter)?.[1] ?? ''),
    )
    .join(' ');
}

const named = (...parts: string[]) => parts.filter(Boolean).join(' ');

export const deaths = registerReader(
  [
    'PostID',
    'Forsamling',
    'Lan',
    'Datum',
    'Datum_avser',
    'Begravningsdatum',
    'Fornamn',
    'Fornamn_mod',
    'Efternamn',
    'Efternamn_mod',
    'Yrke',
    'Yrke_mod',
    'Hemort',
    'Hemort_mod',
    'Kon',
    'Civilstand',
    'Aktenskaplig_bord',
    'Alder',
    'Alder_orig',
    'Ar',
    'Manad',
    'Vecka',
    'Dag',
    'Dodsorsak',
    'Dodsorsak_mod',
    'Anhorig_fornamn',
    'Anhorig_fornamn_mod',
    'Anhorig_efternamn',
    'Anhorig_efternamn_mod',
    'Anhorig_yrke',
    'Anhorig_yrke_mod',
    'Anhorig_hemort',
    'Anhorig_hemort_mod',
    'Anhorig_hemforsamling',
    'Anhorig_relation',
    'Anm',
    'Anm1',
    'Sida',
    'Arsnr',
    'Sida_husforhorslangd',
    'Referenskod',
    'Volym',
    'Batchnr',
    'Bildnr',
    'BildID',
  ],
  (read) => {
    const given = [read('Fornamn'), read('Fornamn_mod')] as const;
    const surname = [read('Efternamn'), read('Efternamn_mod')] as const;
    const kinGiven = [read('Anhorig_fornamn'), read('Anhorig_fornamn_mod')] as const;
    const kinSurname = [read('Anhorig_efternamn'), read('Anhorig_efternamn_mod')] as const;
    const name = named(given[0] || given[1], surname[0] || surname[1]);
    const kinName = named(kinGiven[0] || kinGiven[1], kinSurname[0] || kinSurname[1]);
    if (!name && !kinName) return;

    const relation = read('Anhorig_relation');
    const relationKey = relation.toLowerCase().replace(/^\[|[.\]]+$/gu, '');
    const date = readRegisterDate(read('Datum'), years);
    const refersTo = read('Datum_avser').toLowerCase();
    const recordedAge = read('Alder_orig') || read('Alder');
    const birthDate = /^\d{4}-/u.test(recordedAge)
      ? readRegisterDate(recordedAge, years)
      : undefined;
    const parish = read('Forsamling');
    const county = read('Lan');
    const home = [read('Hemort'), read('Hemort_mod')] as const;
    const kinHome = [read('Anhorig_hemort'), read('Anhorig_hemort_mod')] as const;
    const kinParish = read('Anhorig_hemforsamling');
    const [image = '', imagePage = ''] = read('BildID').split('_');
    const url = viewerUrl(image, imagePage) ?? viewerUrl(read('Batchnr'), read('Bildnr'));
    const marital = read('Civilstand').toLowerCase();
    const wedlock = read('Aktenskaplig_bord').toLowerCase();

    return {
      // An entry that names nobody by surname, or nobody at all, is found under the relative's name.
      first: wordsIndex(...(name ? given : kinGiven)),
      last: surnamesIndex(...(surname.some(Boolean) ? surname : kinSurname)),
      place: placesIndex(...home, parish, county, ...kinHome, kinParish),
      record: {
        record_type: 'death',
        persons: [
          ...(name ? [{ name, role: 'decedent' }] : []),
          ...(kinName
            ? [{ name: kinName, role: relations.get(relationKey) ?? (relation || 'relative') }]
            : []),
        ],
        ...(date && { event_date: date }),
        ...((parish || county) && {
          event_place: joined(parish, county),
        }),
        ...(url && { url }),
        details: present({
          date_refers_to: dateMeanings.get(refersTo) ?? refersTo,
          burial_date: read('Begravningsdatum'),
          standard_name: standardized(name, named(given[1], surname[1])),
          sex: sexes.get(read('Kon')),
          age: birthDate ? undefined : readAge(recordedAge, read),
          birth_date: dated(birthDate),
          marital_status: maritalStatuses.get(marital) ?? marital,
          birth_status: birthStatuses.get(wedlock) ?? wedlock,
          occupation: read('Yrke') || read('Yrke_mod'),
          standard_occupation: standardized(read('Yrke'), read('Yrke_mod')),
          home: home[0] || home[1],
          standard_home: standardized(...home),
          cause_of_death: read('Dodsorsak') || read('Dodsorsak_mod'),
          standard_cause_of_death: standardized(read('Dodsorsak'), read('Dodsorsak_mod')),
          standard_relative_name: standardized(kinName, named(kinGiven[1], kinSurname[1])),
          relative_occupation: read('Anhorig_yrke') || read('Anhorig_yrke_mod'),
          relative_home: joined(kinHome[0] || kinHome[1], kinParish),
          note: read('Anm'),
          register_note: read('Anm1'),
          household_examination_page: read('Sida_husforhorslangd'),
          entry_number: read('Arsnr'),
          reference_code: read('Referenskod'),
          volume: read('Volym'),
          page: read('Sida'),
          entry_id: read('PostID'),
        }),
      },
    };
  },
);
