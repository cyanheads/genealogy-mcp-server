/**
 * @fileoverview Read people freed from slave ships from the African Names database.
 * @module services/mirror/african-names
 */
import {
  consonantTokens,
  shipTokens,
  soundTokens,
  surnameIndex,
  voyageTokens,
} from './name-tokens.js';
import { present, rowReader, wordsIndex } from './row-reader.js';
import { runTogether } from './sound-key.js';

/** Today's countries of the recorded ports, so `Nigeria` finds everyone embarked at Lagos or Bonny. */
const portsByCountry: Readonly<Record<string, readonly string[]>> = {
  Angola: ['Ambriz', 'Luanda', 'Nova Redonda', 'Quicombo'],
  Benin: ['Jacquin', 'Popo', 'Porto Novo', 'Whydah'],
  Cameroon: ['Bimbia', 'Cameroons', 'Cameroons River'],
  Cuba: ['Havana'],
  'Equatorial Guinea': ['Corisco'],
  Gabon: ['Cabo Lopo Gonçalves', 'Cap Lopez', 'Mayumba'],
  Ghana: ['Anomabu', 'Gold Coast, port unspecified', 'Keta'],
  Guinea: ['Rio Pongo'],
  'Guinea-Bissau': ['Bissau', 'Cacheu'],
  Jamaica: ['Spanish Town'],
  Liberia: [
    'Cape Grand Mount',
    'Grand Bassa',
    'Grand Mesurado',
    'Little Bassa',
    'Sestos',
    'Trade Town',
  ],
  Nigeria: ['Badagry', 'Bonny', 'Calabar', 'Lagos, Onim', 'New Calabar', 'Rio Nun', 'River Brass'],
  'Republic of the Congo': ['Loango'],
  'Sierra Leone': ['Freetown', 'Gallinhas', 'Sherbro'],
  Togo: ['Little Popo'],
};
const countryOfPort = new Map(
  Object.entries(portsByCountry).flatMap(([country, ports]) =>
    ports.map((port) => [port, country] as const),
  ),
);

/** The name without a clerk's note: `Okedah's Infant (9 mths)`, `Owee Child`, `Pangoko (pregnant)`. */
const spoken = (name: string) =>
  name.replace(/\s*\(.*$/u, '').replace(/(?:['’]s)?\s+(?:child|infant)$/iu, '');

/** Names are single, so the same index text answers a given-name and a surname search. */
function nameIndex(name: string): string {
  const said = spoken(name);
  const spellings = [...new Set([said, runTogether(said)])];
  return [
    ...new Set([
      ...surnameIndex(name).split(' '),
      ...spellings.flatMap(soundTokens),
      ...spellings.flatMap(consonantTokens),
    ]),
  ].join(' ');
}

export const africanNames = rowReader(
  [
    'id',
    'name',
    'age',
    'height',
    'sexage',
    'country',
    'voyageId',
    'shipname',
    'datearr',
    'majbuypt',
    'majselpt',
    'source',
  ],
  (read) => {
    const name = read('name');
    if (!name) return;
    const arrival = read('datearr');
    const origin = read('country');
    const ship = read('shipname');
    const voyage = read('voyageId');
    const embarked = read('majbuypt');
    const landed = read('majselpt');
    const height = read('height');
    const index = nameIndex(name);
    return {
      first: index,
      last: index,
      place: [
        wordsIndex(
          origin,
          embarked,
          countryOfPort.get(embarked) ?? '',
          landed,
          countryOfPort.get(landed) ?? '',
        ),
        ...shipTokens(ship),
        ...voyageTokens(voyage),
      ].join(' '),
      record: {
        record_type: 'slave ship register',
        persons: [{ name, role: 'liberated African' }],
        ...(arrival && { event_date: { raw: arrival, year: Number(arrival) } }),
        event_place: landed,
        details: present({
          sex_and_age_group: read('sexage'),
          age: read('age'),
          height_inches: Number(height) > 0 ? height : undefined,
          origin,
          embarked_at: embarked,
          ship,
          voyage_id: voyage,
          archive_reference: read('source'),
          person_id: read('id'),
        }),
        // The current site renders voyages in the browser only. The legacy page holds the data itself.
        url: `https://legacy.slavevoyages.org/voyage/${encodeURIComponent(voyage)}/variables`,
      },
    };
  },
);
