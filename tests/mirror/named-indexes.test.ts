/** @fileoverview Records read from the African Names database and the New South Wales name indexes. */
import { expect, it } from 'vitest';
import { consonantKey, runTogether, soundKeys } from '../../src/services/mirror/sound-key.js';
import { read, words } from './row-fixture.js';

const key = (name: string) => soundKeys(name).join(' ');

it.each([
  ['Ojoe', ['Ojo', 'Ohjoe', 'Odjoe', 'OWojoe']],
  ['Kofi', ['Cuffee', 'Coffee', 'Cofí', 'Cufé']],
  ['Kwasi', ['Quashie', 'Cuasí', 'Cosi']],
  ['Kojo', ['Cudjoe', 'Cojoe', 'Koojoh']],
  ['Ibo', ['Eboe', 'Heboo', 'Ebo']],
  ['Ahjai', ['Ajay', 'Adjie', 'Ahjee']],
  ['Viví', ['Bibi', 'Beebee']],
  ['Hausa', ['Houssa', 'Oosah']],
])('hears %s in %j', (name, spellings) => {
  for (const spelling of spellings) expect(key(spelling)).toBe(key(name));
});

it.each([
  ['Ogoo', 'Wogoo'],
  ['Mahoo', 'Mao'],
  ['Appan', 'Attan'],
  ['Bora', 'Bara'],
])('keeps %s apart from %s', (left, right) => {
  expect(key(left)).not.toBe(key(right));
});

it('joins other vowels only in the consonant key', () => {
  const [modern = ''] = soundKeys('Kossula');
  for (const spelling of ['Kossaloo', 'Cooselah', 'Koshalah']) {
    const [recorded = ''] = soundKeys(spelling);
    expect(recorded).not.toBe(modern);
    expect(consonantKey(recorded)).toBe(consonantKey(modern));
  }
});

it('gives no key to a name without Latin letters, and reads broken-up names as one', () => {
  expect(soundKeys('李 (2)')).toEqual([]);
  expect(key(runTogether('Allool-ah'))).toBe(key('Alloolah'));
});

const captive = {
  id: '91730',
  name: "Urob's Infant (9 mths)",
  age: '1',
  height: '0.0',
  sexage: 'Girl',
  country: 'Calabar',
  voyageId: '2324',
  shipname: 'Nueva Virgen',
  datearr: '1821',
  majbuypt: 'Bonny',
  majselpt: 'Freetown',
  source: 'FO84/15',
};

it('reads a person freed from a slave ship, with the voyage page', () => {
  const row = read('african_names', captive);
  expect(row?.record).toEqual({
    record_type: 'slave ship register',
    persons: [{ name: "Urob's Infant (9 mths)", role: 'liberated African' }],
    event_date: { raw: '1821', year: 1821 },
    event_place: 'Freetown',
    details: {
      sex_and_age_group: 'Girl',
      age: '1',
      origin: 'Calabar',
      embarked_at: 'Bonny',
      ship: 'Nueva Virgen',
      voyage_id: '2324',
      archive_reference: 'FO84/15',
      person_id: '91730',
    },
    url: 'https://legacy.slavevoyages.org/voyage/2324/variables',
  });
  // The one name answers both name filters, and a clerk's note adds no sound of its own.
  expect(row?.first).toBe(row?.last);
  const sounds = (row?.first ?? '').split(' ').filter((token) => token.startsWith('p'));
  expect(sounds.map((token) => words(token.slice(1)))).toEqual(['orob']);
});

it('finds a port under its present-day country', () => {
  const place = words(read('african_names', { ...captive, majselpt: 'Havana' })?.place);
  expect(place).toContain('calabar bonny nigeria havana cuba');
});

const estate = {
  Surname: 'BOHME',
  FirstName: 'E F C',
  Locality: 'Wellington',
  DateOfDeath: '19/12/1882',
  DateDutyPaid: '03/03/1883',
  Item: '[19/10183]',
  Reel: '3025',
  Remarks:
    "or BÖHME. No Duty Paid File. File now at Z03253 [20/6988]. 'Z' entry lists name as Frederick Conrad and locality as Dubbo",
  ID: '15514',
};

it('reads an estate day first, and finds the names and place of its later entry', () => {
  const row = read('nsw_estate', estate);
  expect(row?.record).toEqual({
    record_type: 'probate',
    persons: [{ name: 'E F C BOHME', role: 'decedent' }],
    event_date: { raw: '19/12/1882', year: 1882, month: 12, day: 19 },
    event_place: 'Wellington',
    details: {
      duty_paid: { raw: '03/03/1883', year: 1883, month: 3, day: 3 },
      item: '[19/10183]',
      reel: '3025',
      remarks: estate.Remarks,
      index_id: '15514',
    },
  });
  expect(words(row?.first)).toContain('frederick conrad');
  expect(words(row?.last)).toBe('bohme');
  expect(words(row?.place)).toBe('wellington dubbo');
});

it.each([
  ['1885', { year: 1885 }],
  ['12/1879', { year: 1879, month: 12 }],
  ['2512/1919', { year: 1919 }],
  ['26.04/1933', { year: 1933, month: 4, day: 26 }],
  ['01/09/1985', {}],
  ['14/11/191?', {}],
])('reads the estate date %s with only the parts it states', (DateOfDeath, parts) => {
  const date = read('nsw_estate', { ...estate, DateOfDeath })?.record.event_date;
  expect(date).toEqual({ raw: DateOfDeath, ...parts });
});

it('reads a field merged from several entries once, and another name in the remarks', () => {
  const row = read('nsw_estate', {
    ...estate,
    Surname: 'PROCTER\r\nPROCTOR',
    FirstName: 'J\r\nJ',
    Remarks: 'or CHAMBERS, George Gambier; or Annie. Occupation: widow',
  });
  expect(row?.record.persons[0]?.name).toBe('J PROCTER; PROCTOR');
  expect(words(row?.last)).toBe('procter proctor chambers');
  expect(words(row?.first)).toBe('j george gambier annie');
});

const ticket = {
  ID: '3680',
  Surname: 'BOYD',
  'First Name': 'John',
  Alias: '',
  Vessel: 'Countess of Harcourt',
  Year: '1827',
  No: '31/992',
  Date: '',
  'Record Type': 'Ticket of Leave',
  Citation: '[4/4081; Reel  916]',
  Remarks: 'District: Maitland; Born: Clare 1801; Tried: Dublin City',
};

it('dates a ticket of leave by the year in its number and places it in its district', () => {
  const row = read('nsw_convict', ticket);
  expect(row?.record).toEqual({
    record_type: 'Ticket of Leave',
    persons: [{ name: 'John BOYD', role: 'convict' }],
    event_date: { raw: '31/992', year: 1831, status: 'year from the document number' },
    event_place: 'Maitland',
    details: {
      ship: 'Countess of Harcourt',
      arrival_year: '1827',
      document_number: '31/992',
      citation: '[4/4081; Reel 916]',
      remarks: 'District: Maitland; Born: Clare 1801; Tried: Dublin City',
      index_id: '3680',
    },
  });
  expect(words(row?.place)).toBe('maitland clare 1801 dublin city countess of harcourt');
});

it('takes a pardon’s date only from its own date, since its number is that of a letter', () => {
  const pardon = { ...ticket, 'Record Type': 'Pardon: CP', No: '40/3696' };
  expect(read('nsw_convict', { ...pardon, Date: '-' })?.record).not.toHaveProperty('event_date');
  expect(read('nsw_convict', { ...pardon, Date: '24 Feb 1841' })?.record.event_date).toEqual({
    raw: '24 Feb 1841',
    year: 1841,
    month: 2,
    day: 24,
  });
});

it.each([
  ['SMITH, John', 'boyd smith', 'john'],
  ['BYRNE; CASHMAN; or Matthew', 'boyd byrne cashman', 'john matthew'],
  ['Samuel HARRISON; John KEARNS', 'boyd harrison kearns', 'john samuel john'],
  ['McDERMOTT, James', 'boyd mcdermott', 'john james'],
  ["O'HEARE, James", 'boyd o heare oheare', 'john james'],
])('indexes the alias %s by surname and given name', (Alias, last, first) => {
  const row = read('nsw_convict', { ...ticket, Alias });
  expect([words(row?.last), words(row?.first)]).toEqual([last, first]);
  expect(row?.record.details.alias).toBe(Alias);
});

it('indexes both names of a doubtful surname, a second ship, and an alias in the remarks', () => {
  const row = read('nsw_convict', {
    ...ticket,
    Surname: 'MELLEN (MELLOR)',
    Year: 'Maria 1818',
    Remarks: 'torn up on her receiving a ticket of leave (no.33/661); alias REILLEY',
  });
  expect(words(row?.last)).toBe('mellen mellor reilley');
  expect(words(row?.place)).toBe('countess of harcourt maria');
  expect(read('nsw_convict', { ...ticket, Year: '0' })?.record.details).not.toHaveProperty(
    'arrival_year',
  );
});

it('skips a ticket that names nobody', () => {
  expect(read('nsw_convict', { ...ticket, Surname: '-', 'First Name': '' })).toBeUndefined();
});
