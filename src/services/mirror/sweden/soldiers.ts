/**
 * @fileoverview Read service entries of soldiers in the Jämtland regiments.
 * @module services/mirror/sweden/soldiers
 */
import { dated, group, joined, present, wordsIndex } from '../row-reader.js';
import { placesIndex, readRegisterDate, registerReader, surnamesIndex } from './fields.js';

const years = [1600, 1960] as const;

const categories = new Map([
  ['Meniga', 'private soldiers'],
  ['Off', 'officers'],
  ['Ubef', 'junior non-commissioned officers'],
  ['Uoff', 'non-commissioned officers'],
  ['Övriga', 'others, such as craftsmen'],
]);

/** What an `x` in each uncertainty column casts doubt on. */
const doubts = [
  ['Osaekerhet_foernamnet', 'given name'],
  ['Osaekerhet_roerande_soldatnamnet', 'soldier name'],
  ['Osaekerhet_From_tjaenst', 'start of service'],
  ['Osaekerhet_tom_datum', 'end of service'],
  ['Osaekerhet_Individkod', 'soldier_id'],
] as const;

/** Parishes are marked `tl/sn` when the name also stands for the court district. */
const parish = (name: string) => name.replace(/ tl\/sn$/u, '');

export const soldiers = registerReader(
  [
    'Soldatnamn',
    'Foernamn',
    'Soldatens_familjenamn',
    'Individkod',
    'From_tjaenst',
    // The published heading ends in a space.
    'Kommentar_startdatum ',
    'Slutdatum_tjaenstgoeringsperiod',
    'kommentar_tjaenstgoeringens_slutdatum',
    'Kompani',
    'oevrig_information',
    'Tjaenstgoeringsgrad',
    'Befattning_regemente',
    'Under_kategori',
    'Foerkortning_rotenamn',
    'Rotens_socken',
    'Bygaard_foer_roten',
    'Region',
    'Platsen_stupade',
    'platsen_rymde',
    'platsen_faange',
    'Datum_faange',
    'Soldatens_foedelsedatum',
    'Soldatens_foedelsesocken',
    'Foedelseregion',
    'Platsen_dog',
    'Soldatens_doedsdatum',
    'Soldatens_doedsort',
    'Osaekerhet_foernamnet',
    'Osaekerhet_roerande_soldatnamnet',
    'Osaekerhet_From_tjaenst',
    'Osaekerhet_tom_datum',
    'Osaekerhet_Individkod',
    'Rullkod',
  ],
  (read) => {
    const given = read('Foernamn');
    const family = read('Soldatens_familjenamn');
    // About 1,000 rows describe an unfilled or reassigned position and name nobody.
    if (!given && !family) return;
    const soldierName = read('Soldatnamn');
    const alias = soldierName === family ? '' : soldierName;
    const from = readRegisterDate(read('From_tjaenst'), years);
    const to = readRegisterDate(read('Slutdatum_tjaenstgoeringsperiod'), years);
    const birthDate = readRegisterDate(read('Soldatens_foedelsedatum'), years);
    const deathDate = readRegisterDate(read('Soldatens_doedsdatum'), years);
    const farm = read('Bygaard_foer_roten');
    const roteParish = parish(read('Rotens_socken'));
    const region = read('Region');
    const birthPlace = joined(parish(read('Soldatens_foedelsesocken')), read('Foedelseregion'));
    const category = read('Under_kategori');
    const captured = group({
      date: dated(readRegisterDate(read('Datum_faange'), years)),
      place: read('platsen_faange'),
    });
    const uncertain = doubts.flatMap(([column, label]) => (read(column) ? [label] : []));
    return {
      first: wordsIndex(given),
      last: surnamesIndex(family, soldierName),
      place: placesIndex(farm, roteParish, region, birthPlace),
      record: {
        record_type: 'military service',
        persons: [{ name: [given, family, alias].filter(Boolean).join(' '), role: 'soldier' }],
        ...(from && { event_date: from }),
        event_place: joined(farm, roteParish, region),
        details: present({
          soldier_name: alias,
          service_end: dated(to),
          service_start_note: read('Kommentar_startdatum '),
          service_end_note: read('kommentar_tjaenstgoeringens_slutdatum'),
          company: read('Kompani'),
          position: read('Befattning_regemente'),
          rank: read('Tjaenstgoeringsgrad'),
          category: categories.get(category) ?? category,
          rote: read('Foerkortning_rotenamn'),
          birth_date: dated(birthDate),
          birth_place: birthPlace,
          death_date: dated(deathDate),
          death_place: joined(read('Soldatens_doedsort'), read('Platsen_dog')),
          killed_in_action: read('Platsen_stupade'),
          deserted: read('platsen_rymde'),
          captured: captured,
          remarks: read('oevrig_information'),
          uncertain: uncertain.length ? uncertain : undefined,
          soldier_id: read('Individkod'),
          roll_number: read('Rullkod'),
        }),
      },
    };
  },
);
