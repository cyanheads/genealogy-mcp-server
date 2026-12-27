/** @fileoverview Records read from rows of the Swedish National Archives' register files. */
import { expect, it } from 'vitest';
import { read, words } from './row-fixture.js';

const death = {
  PostID: '1049520',
  Forsamling: 'Jämshög',
  Lan: 'Blekinge län',
  Datum: '1751-12-28',
  Datum_avser: 'död',
  Fornamn: 'Swen',
  Fornamn_mod: 'Sven',
  Efternamn: 'Folckason',
  Efternamn_mod: 'Folkesson',
  Yrke: 'gårdman',
  Yrke_mod: 'gårdman',
  Hemort: 'Lefwershult',
  Kon: 'M',
  Civilstand: 'NULL',
  Ar: '81',
  Dodsorsak: 'ålderdom och bräklighet',
  Dodsorsak_mod: 'ålderdom bräcklighet',
  Anm: 'War Siuk och Sängl. 3 wekar',
  Sida: '311',
  Referenskod: 'SE/LLA/13196',
  Volym: 'C I:2',
  Batchnr: 'C0057499',
  Bildnr: '178',
  BildID: 'C0057499_00178',
};

it('reads a death with its standard spellings, age, cause and scan', () => {
  const row = read('se_death', death);
  expect(row?.record).toEqual({
    record_type: 'death',
    persons: [{ name: 'Swen Folckason', role: 'decedent' }],
    event_date: { raw: '1751-12-28', year: 1751, month: 12, day: 28 },
    event_place: 'Jämshög, Blekinge län',
    url: 'https://sok.riksarkivet.se/bildvisning/C0057499_00178',
    details: {
      date_refers_to: 'death',
      standard_name: 'Sven Folkesson',
      sex: 'male',
      age: '81 years',
      occupation: 'gårdman',
      home: 'Lefwershult',
      cause_of_death: 'ålderdom och bräklighet',
      standard_cause_of_death: 'ålderdom bräcklighet',
      note: 'War Siuk och Sängl. 3 wekar',
      reference_code: 'SE/LLA/13196',
      volume: 'C I:2',
      page: '311',
      entry_id: '1049520',
    },
  });
  expect(words(row?.first)).toBe('swen sven');
  expect(words(row?.last)).toBe('folckason folkesson');
  expect(words(row?.place)).toBe('lefwershult jamshog blekinge lan blekinge');
});

it('names only the relative of an unnamed child, and skips an entry that names nobody', () => {
  const unnamed = { ...death, Fornamn: '', Fornamn_mod: '', Efternamn: '', Efternamn_mod: '' };
  expect(read('se_death', unnamed)).toBeUndefined();
  const row = read('se_death', {
    ...unnamed,
    Anhorig_fornamn: 'Jöns',
    Anhorig_efternamn: 'Månsson',
    Anhorig_relation: 'Fader.',
    Aktenskaplig_bord: 'inom äktenskapet',
    Anhorig_hemort: 'Kalleberga',
  });
  expect(row?.record.persons).toEqual([{ name: 'Jöns Månsson', role: 'father' }]);
  expect(row?.record.details).toMatchObject({
    birth_status: 'born in wedlock',
    relative_home: 'Kalleberga',
  });
  expect([words(row?.first), words(row?.last)]).toEqual(['jons', 'mansson']);
});

it.each(['-', '?', 'NULL'])('reads a surname recorded as %s as no surname', (blank) => {
  const row = read('se_death', {
    ...death,
    Fornamn: 'Jöns',
    Efternamn: blank,
    Efternamn_mod: 'NULL',
    Anhorig_fornamn: 'Asmund',
    Anhorig_efternamn: 'Nilsson',
    Anhorig_relation: 'fader',
  });
  expect(row?.record.persons[0]).toEqual({ name: 'Jöns', role: 'decedent' });
  expect(words(row?.last)).toBe('nilsson');
});

it.each([
  ['Make', 'husband'],
  ['afl. make', 'late husband'],
  ['[arbetsgivare]', 'employer'],
  ['', 'relative'],
  ['frånskild make', 'frånskild make'],
])('gives the relative recorded as %j the role %s', (Anhorig_relation, role) => {
  const row = read('se_death', { ...death, Anhorig_fornamn: 'Krans', Anhorig_relation });
  expect(row?.record.persons[1]).toEqual({ name: 'Krans', role });
});

it.each([
  ['1857-09-??', { year: 1857, month: 9 }],
  ['1719-00-00', { year: 1719 }],
  ['1652-??-17', { year: 1652 }],
  ['1920', { year: 1920 }],
  ['2018-05-01', {}],
  ['177210-11', {}],
])('reads the death date %s with only the parts it states', (raw, parts) => {
  expect(read('se_death', { ...death, Datum: raw })?.record.event_date).toEqual({ raw, ...parts });
});

it('drops a date with no known digit', () => {
  for (const Datum of ['0000-00-00', '????-??-??', 'NULL'])
    expect(read('se_death', { ...death, Datum })?.record).not.toHaveProperty('event_date');
});

it.each([
  [{ Ar: '1', Manad: '6', Dag: '29' }, { age: '1 year 6 months 29 days' }],
  [{ Ar: '', Alder: '70å6m' }, { age: '70 years 6 months' }],
  [{ Ar: '', Alder_orig: '76 år 8 m' }, { age: '76 år 8 m' }],
  [
    { Ar: '', Alder: '1790-03-04' },
    { birth_date: { raw: '1790-03-04', year: 1790, month: 3, day: 4 } },
  ],
])('reads the age %j', (fields, expected) => {
  const details = read('se_death', { ...death, ...fields })?.record.details;
  expect({ age: details?.age, birth_date: details?.birth_date }).toEqual({
    age: undefined,
    birth_date: undefined,
    ...expected,
  });
});

it.each([
  [{ BildID: '00107004_00001' }, '00107004_00001'],
  [{ BildID: '127530' }, '00127530'],
  [{ BildID: '', Batchnr: 'C0035400', Bildnr: '129' }, 'C0035400_00129'],
  [{ BildID: 'C0068313_00054Jönsdotter', Batchnr: '', Bildnr: '' }, 'C0068313'],
])('links the scan %j', (fields, id) => {
  expect(read('se_death', { ...death, ...fields })?.record.url).toBe(
    `https://sok.riksarkivet.se/bildvisning/${id}`,
  );
});

it('leaves out the scan link when the entry names no image volume', () => {
  const record = read('se_death', { ...death, BildID: '', Batchnr: '' })?.record;
  expect(record).not.toHaveProperty('url');
});

it('decodes character references and exported line breaks in notes', () => {
  const Anm = 'F&#246;dd i By.&#x0B;Kallad &quot;Udden&quot; &amp; Co';
  expect(read('se_death', { ...death, Anm })?.record.details.note).toBe(
    'Född i By.\nKallad "Udden" & Co',
  );
});

const voyage = {
  ID: '262803',
  Foernamn: 'Carl Oskar',
  Efternamn1: 'Leufstadius',
  Efternamn2: 'Lars:sn',
  Foedelsedat: '1855-  -',
  Foedelsefoers: 'Öregrund',
  Hemfoers: 'Tofta Gotlands län',
  Civilstaand: 'Ogift',
  Sjoemanshus: 'Gävle',
  Inskrivnr: '72',
  Hyra_Loen: '11',
  Valuta: 'Rdr',
  Befattning_Yrke: 'Jungman',
  Paamoenstort: 'Gävle',
  Paamoenstdat: '18710503',
  Avmoenstort: 'Öregrund',
  Avmoenstdat: '1871-09-28',
  Orsak: 'R',
  Fartyg: 'Svan',
  Kapten: 'Anders Pettersson',
  Arkiv: 'Gävle sjömanshus',
};

it('reads a voyage with its captain, ship and sign-off', () => {
  const row = read('se_seafarer_voyage', voyage);
  expect(row?.record).toEqual({
    record_type: 'seafarer voyage',
    persons: [
      { name: 'Carl Oskar Leufstadius', role: 'seafarer' },
      { name: 'Anders Pettersson', role: 'captain' },
    ],
    event_date: { raw: '18710503', year: 1871, month: 5, day: 3 },
    event_place: 'Gävle',
    details: {
      other_surname: 'Lars:sn',
      birth_date: { raw: '1855-  -', year: 1855 },
      birth_place: 'Öregrund',
      home: 'Tofta Gotlands län',
      marital_status: 'unmarried',
      seamens_house: 'Gävle',
      enrolment_number: '72',
      position: 'Jungman',
      pay: '11 Rdr',
      ship: 'Svan',
      signed_off: {
        date: { raw: '1871-09-28', year: 1871, month: 9, day: 28 },
        place: 'Öregrund',
        reason: 'deserted',
      },
      archive: 'Gävle sjömanshus',
      entry_id: '262803',
    },
  });
  expect(words(row?.last)).toBe('leufstadius larsson');
  expect(words(row?.place)).toBe('tofta gotlands lan gotland oregrund svan');
});

it('uses the sign-off year when the sign-on year is unreadable, and skips the repeated headings', () => {
  const row = read('se_seafarer_voyage', { ...voyage, Paamoenstdat: '1005-02-03' });
  expect(row?.record.event_date?.year).toBe(1871);
  expect(
    read('se_seafarer_voyage', { ...voyage, Foernamn: 'Förnamn', Efternamn1: 'Efternamn1' }),
  ).toBeUndefined();
});

it.each([
  ['a recorded birth year', { Foedelsedat: '19110410', Paamoenstdat: '19380328' }, true],
  ['no birth year and a recent voyage', { Foedelsedat: '', Paamoenstdat: '19260101' }, false],
  ['no birth year and an old voyage', { Foedelsedat: '', Paamoenstdat: '19251231' }, true],
  ['a mistyped birth year', { Foedelsedat: '1012', Paamoenstdat: '19380328' }, false],
  ['no year at all', { Foedelsedat: '', Paamoenstdat: '' }, false],
])('applies the privacy cutoff to a voyage with %s', (_, fields, kept) => {
  const row = { ...voyage, Avmoenstdat: '', ...fields };
  expect(read('se_seafarer_voyage', row, 1926) !== undefined).toBe(kept);
  expect(read('se_seafarer_voyage', row)).toBeDefined();
});

it('reads an enrolment with the parents and the move to another house', () => {
  const row = read('se_seafarer_enrolment', {
    ID: '16411',
    Foernamn: 'Christian',
    Efternamn1: 'Wahlberg',
    Foedelseplats: 'Stora Valle',
    Foedelsefoers: 'Rute',
    Far: 'Lars Nederbjärs Husbonde i Bara',
    Mor: 'Märta Lisa Nilsdotter',
    Sjoemanshus: 'Visby År 1777 - 1797',
    Inskrivdat: '17840310',
    Avfoerddat: '191610',
    Orsak: 'N',
    Nyttsjoehus: 'Stockholm',
  });
  expect(row?.record).toMatchObject({
    record_type: 'seafarer enrolment',
    persons: [
      { name: 'Christian Wahlberg', role: 'seafarer' },
      { name: 'Lars Nederbjärs Husbonde i Bara', role: 'father' },
      { name: 'Märta Lisa Nilsdotter', role: 'mother' },
    ],
    event_date: { year: 1784, month: 3, day: 10 },
    event_place: 'Visby',
    details: {
      birth_place: 'Stora Valle, Rute',
      seamens_house: 'Visby År 1777 - 1797',
      struck_off: {
        date: { raw: '191610', year: 1916, month: 10 },
        reason: "moved to another seamen's house",
      },
      new_seamens_house: 'Stockholm',
    },
  });
});

const soldier = {
  Soldatnamn: 'Abbor',
  Foernamn: 'Hans',
  Soldatens_familjenamn: 'Ifwarsson',
  Individkod: '13826',
  From_tjaenst: '17050000',
  Slutdatum_tjaenstgoeringsperiod: '17350801',
  Rotens_socken: 'Oviken tl/sn',
  Bygaard_foer_roten: '<okänd>',
  Region: 'Jämtland',
  Under_kategori: 'Meniga',
  Soldatens_foedelsesocken: '<okänd>',
  Foedelseregion: 'Jämtland',
  oevrig_information: '"Smittosam sjukdom "svåra passion"."',
  Datum_faange: '18090705',
  platsen_faange: 'i Norge',
  Osaekerhet_From_tjaenst: 'x',
};

it('reads a soldier under both surnames, with uncertain and unknown fields marked as such', () => {
  const row = read('se_soldier', soldier);
  expect(row?.record).toEqual({
    record_type: 'military service',
    persons: [{ name: 'Hans Ifwarsson Abbor', role: 'soldier' }],
    event_date: { raw: '17050000', year: 1705 },
    event_place: 'Oviken, Jämtland',
    details: {
      soldier_name: 'Abbor',
      service_end: { raw: '17350801', year: 1735, month: 8, day: 1 },
      category: 'private soldiers',
      birth_place: 'Jämtland',
      captured: { date: { raw: '18090705', year: 1809, month: 7, day: 5 }, place: 'i Norge' },
      remarks: 'Smittosam sjukdom "svåra passion".',
      uncertain: ['start of service'],
      soldier_id: '13826',
    },
  });
  expect(words(row?.last)).toBe('ifwarsson abbor');
  const same = read('se_soldier', { ...soldier, Soldatnamn: 'Ifwarsson' });
  expect(same?.record.persons).toEqual([{ name: 'Hans Ifwarsson', role: 'soldier' }]);
});

it('skips a position that names no soldier', () => {
  expect(
    read('se_soldier', { ...soldier, Foernamn: 'NULL', Soldatens_familjenamn: 'NULL' }),
  ).toBeUndefined();
});
