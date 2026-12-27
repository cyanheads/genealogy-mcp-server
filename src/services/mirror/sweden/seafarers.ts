/**
 * @fileoverview Read voyages and enrolments from the registers of Swedish seamen's houses.
 * @module services/mirror/sweden/seafarers
 */
import type { GenealogyDate } from '../../genealogy/records.js';
import { shipTokens } from '../name-tokens.js';
import { dated, group, joined, present, wordsIndex } from '../row-reader.js';
import { placesIndex, readRegisterDate, registerReader, surnamesIndex } from './fields.js';

const years = [1739, 1960] as const;
/** The registers name nobody born after 1911. */
const birthYears = [1690, 1911] as const;

/** Codes the archive explains. It leaves `Ö`, `S`, `X` and `B` untranslated. */
const reasons = new Map([
  // The ordinary case, already told by the date and place.
  ['A', ''],
  ['D', 'died'],
  ['N', "moved to another seamen's house"],
  ['R', 'deserted'],
]);
const reason = (code: string) => reasons.get(code) ?? code;

const maritalStatuses = new Map([
  ['gift', 'married'],
  ['ogift', 'unmarried'],
  ['änkl.', 'widowed'],
]);

/**
 * Whether the privacy policy lets an entry be stored: a recorded birth year decides it, and otherwise the
 * year of the entry. An entry with neither is left out.
 */
function visible(
  birth: GenealogyDate | undefined,
  event: GenealogyDate | undefined,
  cutoff: number | undefined,
) {
  const year = birth?.year ?? event?.year;
  return cutoff === undefined || (year !== undefined && year < cutoff);
}

/** The first of the dates with a known year, or else the first that says anything. */
const firstKnown = (...dates: Array<GenealogyDate | undefined>) =>
  dates.find((date) => date?.year) ?? dates.find(Boolean);

export const voyages = registerReader(
  [
    'ID',
    'Foernamn',
    'Efternamn1',
    'Efternamn2',
    'Foedelsedat',
    'Aalder',
    'Foedelseplats',
    'Foedelsefoers',
    'Hemplats',
    'Hemfoers',
    'Civilstaand',
    'Sjoemanshus',
    'Inskrivnr',
    'Hyra_Loen',
    'Valuta',
    'Betaltid',
    'Befattning_Yrke',
    'Paamoenstort',
    'Paamoenstdat',
    'Avmoenstort',
    'Avmoenstdat',
    'Orsak',
    'Anm',
    'Fartyg',
    'Typ',
    'Regnr',
    'Hemmahamn',
    'Destination',
    'Redare',
    'Kapten',
    'Oevrigt',
    'Volym',
    'Sida',
    'Arkiv',
    'Arkisnr',
  ],
  (read, cutoff) => {
    const given = read('Foernamn');
    const surname = read('Efternamn1');
    const name = [given, surname].filter(Boolean).join(' ');
    // The file repeats its headings once among the rows.
    if (!name || surname === 'Efternamn1') return;
    const birthDate = readRegisterDate(read('Foedelsedat'), birthYears);
    const signedOn = readRegisterDate(read('Paamoenstdat'), years);
    const signedOff = readRegisterDate(read('Avmoenstdat'), years);
    const event = firstKnown(signedOn, signedOff);
    if (!visible(birthDate, event, cutoff)) return;
    const port = read('Paamoenstort') || read('Avmoenstort');
    const ship = read('Fartyg');
    const home = [read('Hemplats'), read('Hemfoers')] as const;
    const birthPlace = [read('Foedelseplats'), read('Foedelsefoers')] as const;
    const captain = read('Kapten');
    const marital = read('Civilstaand').toLowerCase();
    const signOff = group({
      date: dated(signedOff),
      place: read('Avmoenstort'),
      reason: reason(read('Orsak')),
      note: read('Anm'),
    });
    return {
      first: wordsIndex(given),
      last: surnamesIndex(surname, read('Efternamn2')),
      place: [placesIndex(...home, ...birthPlace), ...shipTokens(ship)].filter(Boolean).join(' '),
      record: {
        record_type: 'seafarer voyage',
        persons: [
          { name, role: 'seafarer' },
          ...(captain ? [{ name: captain, role: 'captain' }] : []),
        ],
        ...(event && { event_date: event }),
        ...(port && { event_place: port }),
        details: present({
          other_surname: read('Efternamn2'),
          birth_date: dated(birthDate),
          age: read('Aalder'),
          birth_place: joined(...birthPlace),
          home: joined(...home),
          marital_status: maritalStatuses.get(marital) ?? marital,
          seamens_house: read('Sjoemanshus'),
          enrolment_number: read('Inskrivnr'),
          position: read('Befattning_Yrke'),
          pay: [read('Hyra_Loen'), read('Valuta'), read('Betaltid')].filter(Boolean).join(' '),
          ship,
          ship_type: read('Typ'),
          ship_register_number: read('Regnr'),
          home_port: read('Hemmahamn'),
          destination: read('Destination'),
          owner: read('Redare'),
          signed_off: signOff,
          remarks: read('Oevrigt'),
          archive: read('Arkiv'),
          reference_code: read('Arkisnr'),
          volume: read('Volym'),
          page: read('Sida'),
          entry_id: read('ID'),
        }),
      },
    };
  },
);

export const enrolments = registerReader(
  [
    'ID',
    'Foernamn',
    'Efternamn1',
    'Efternamn2',
    'Foedelsedat',
    'Foedelseplats',
    'Foedelsefoers',
    'Hemplats',
    'Hemfoers',
    'Nyhemplats',
    'Nyhemfoers',
    'Flyttdat',
    'Far',
    'Mor',
    'Sjoemanshus',
    'Inskrivnr',
    'Inskrivdat',
    'Avfoerdort',
    'Avfoerddat',
    'Orsak',
    'Anm',
    'Nyttsjoehus',
    'Nyttinskrivnr',
    'Oevrigt',
    'Volym',
    'Sida',
    'Arkiv',
    'Arkisnr',
  ],
  (read, cutoff) => {
    const given = read('Foernamn');
    const surname = read('Efternamn1');
    const name = [given, surname].filter(Boolean).join(' ');
    if (!name || surname === 'Efternamn1') return;
    const birthDate = readRegisterDate(read('Foedelsedat'), birthYears);
    const enrolled = readRegisterDate(read('Inskrivdat'), years);
    const removed = readRegisterDate(read('Avfoerddat'), years);
    const event = firstKnown(enrolled, removed);
    if (!visible(birthDate, event, cutoff)) return;
    const house = read('Sjoemanshus');
    const home = [read('Hemplats'), read('Hemfoers')] as const;
    const birthPlace = [read('Foedelseplats'), read('Foedelsefoers')] as const;
    const newHome = [read('Nyhemplats'), read('Nyhemfoers')] as const;
    const father = read('Far');
    const mother = read('Mor');
    const removal = group({
      date: dated(removed),
      place: read('Avfoerdort'),
      reason: reason(read('Orsak')),
      note: read('Anm'),
    });
    const move = group({
      date: dated(readRegisterDate(read('Flyttdat'), years)),
      place: joined(...newHome),
    });
    return {
      first: wordsIndex(given),
      last: surnamesIndex(surname, read('Efternamn2')),
      place: placesIndex(...home, ...birthPlace, ...newHome),
      record: {
        record_type: 'seafarer enrolment',
        persons: [
          { name, role: 'seafarer' },
          ...(father ? [{ name: father, role: 'father' }] : []),
          ...(mother ? [{ name: mother, role: 'mother' }] : []),
        ],
        ...(event && { event_date: event }),
        // Some houses are named with the years of the register, as in `Visby År 1799 - 1817`.
        ...(house && { event_place: house.replace(/(?:\s+År)?\s+\d{4}.*$/u, '') }),
        details: present({
          other_surname: read('Efternamn2'),
          birth_date: dated(birthDate),
          birth_place: joined(...birthPlace),
          home: joined(...home),
          moved: move,
          seamens_house: house,
          enrolment_number: read('Inskrivnr'),
          struck_off: removal,
          new_seamens_house: read('Nyttsjoehus'),
          new_enrolment_number: read('Nyttinskrivnr'),
          remarks: read('Oevrigt'),
          archive: read('Arkiv'),
          reference_code: read('Arkisnr'),
          volume: read('Volym'),
          page: read('Sida'),
          entry_id: read('ID'),
        }),
      },
    };
  },
);
