/**
 * @fileoverview Read the New South Wales convict indexes, seven files in one layout.
 * @module services/mirror/new-south-wales/convicts
 */
import type { GenealogyDate } from '../../genealogy/records.js';
import { readDate } from '../../genealogy/source-date.js';
import { shipTokens } from '../name-tokens.js';
import { present, wordsIndex } from '../row-reader.js';
import { indexReader, personIndex } from './fields.js';

/**
 * The date on the document. Tickets of leave, exemptions and bank warrants state none, but their numbers
 * start with the year of issue (`40/1357`). A pardon's number is that of a letter, often from another year.
 */
function documentDate(date: string, number: string, type: string): GenealogyDate | undefined {
  if (date) return readDate(date, { years: [1788, 1880] }).date;
  const year = type.startsWith('Pardon') ? undefined : /^(\d{2})[/.] ?\d/u.exec(number)?.[1];
  return year
    ? { raw: number, year: 1800 + Number(year), status: 'year from the document number' }
    : undefined;
}

/** Places in remarks such as `District: Sydney; Born: York 1800; Tried: York 1816`. */
const districtRemark = /\bDistrict: ([^;]+)/u;
const placeRemarks = [
  districtRemark,
  /\bBorn: ([^;]+)/u,
  /\bTri(?:ed|de): ([^;]+)/u,
  /\b(?:recommendation|application) of (?:the )?([^;]+)/u,
];

export const convicts = indexReader(
  [
    'ID',
    'Surname',
    'First Name',
    'Alias',
    'Vessel',
    'Year',
    'No',
    'Date',
    'Record Type',
    'Citation',
    'Remarks',
  ],
  (read) => {
    const surname = read('Surname');
    const given = read('First Name');
    if (!surname && !given) return;
    const alias = read('Alias');
    const ship = read('Vessel');
    // A few hundred rows hold `0`, and some a second ship (`Maria 1818`).
    const arrived = read('Year').replace(/^0$/u, '');
    const number = read('No');
    const type = read('Record Type');
    const remarks = read('Remarks');
    const district = districtRemark.exec(remarks)?.[1]?.trim() ?? '';
    const issued = documentDate(read('Date'), number, type);
    const alsoNamed = [...remarks.matchAll(/\balias ([^;,.)]+)/gu)].map(([, name = '']) => name);
    return {
      ...personIndex(surname, given, [alias, ...alsoNamed]),
      place: [
        wordsIndex(...placeRemarks.map((pattern) => pattern.exec(remarks)?.[1] ?? '')),
        ...shipTokens(ship),
        ...shipTokens(arrived.replace(/\d+/gu, ' ')),
      ]
        .filter(Boolean)
        .join(' '),
      record: {
        record_type: type || 'convict record',
        persons: [{ name: [given, surname].filter(Boolean).join(' '), role: 'convict' }],
        ...(issued && { event_date: issued }),
        ...(district && { event_place: district }),
        details: present({
          alias,
          ship,
          arrival_year: arrived,
          document_number: number,
          citation: read('Citation'),
          remarks,
          index_id: read('ID'),
        }),
      },
    };
  },
);
