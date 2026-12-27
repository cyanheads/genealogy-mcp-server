/** @fileoverview Records read from rows of the Swedish National Archives' register files. */
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { csvRows, repairWindows1252Utf8Runs } from '../../src/services/mirror/csv-rows.js';
import { layoutSignatures } from '../../src/services/mirror/mirror-sources.js';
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

async function decodeSingleSwedishRow(
  layout: 'se_death' | 'se_soldier' | 'se_seafarer_voyage',
  columns: string[],
  rawValues: Buffer[],
) {
  const original = layoutSignatures[layout];
  Reflect.set(
    layoutSignatures,
    layout,
    createHash('sha256').update(JSON.stringify(columns)).digest('hex'),
  );
  try {
    const header = Buffer.from(`${columns.join(';')}\r\n`, 'latin1');
    const row = Buffer.concat([
      ...rawValues.flatMap((val, idx) => (idx === 0 ? [val] : [Buffer.from(';'), val])),
      Buffer.from('\r\n'),
    ]);
    const chunks = (async function* () {
      yield Buffer.concat([header, row]);
    })();
    const out: Record<string, string>[] = [];
    for await (const readRow of csvRows(
      chunks,
      { layout, name: `${layout}.csv` },
      new Set(columns),
      new AbortController().signal,
    )) {
      out.push(readRow());
    }
    return out[0];
  } finally {
    Reflect.set(layoutSignatures, layout, original);
  }
}

it('characterizes pure Windows-1252 decoding on se_soldier and se_seafarer_voyage without altering valid CP1252', async () => {
  const soldierRow = await decodeSingleSwedishRow(
    'se_soldier',
    ['Foernamn', 'Soldatens_familjenamn'],
    [Buffer.from('J\xf6ns', 'latin1'), Buffer.from('Andr\xe9n', 'latin1')],
  );
  expect(soldierRow).toEqual({ Foernamn: 'Jöns', Soldatens_familjenamn: 'Andrén' });
  // Non-se_death layouts must NOT reinterpret embedded UTF-8 byte runs.
  const untouched = await decodeSingleSwedishRow(
    'se_seafarer_voyage',
    ['Foernamn', 'Efternamn1'],
    [Buffer.from('Olof', 'latin1'), Buffer.from([0x41, 0x6e, 0x64, 0x72, 0xc3, 0xa9, 0x6e])],
  );
  expect(untouched).toEqual({ Foernamn: 'Olof', Efternamn1: 'AndrÃ©n' });
});

it('repairs mixed Windows-1252/UTF-8 runs and double-encoded UTF-8 sequences in se_death (#85)', async () => {
  // Real byte sequences captured from Doda_csv.zip (sweden-zip-encoding-audit.json)
  const repaired = await decodeSingleSwedishRow(
    'se_death',
    ['Efternamn', 'Efternamn_mod', 'Hemort', 'Anm', 'Anm1'],
    [
      // AndrÃ©n (UTF-8 é inside CP1252)
      Buffer.from('416e6472c3a96e', 'hex'),
      // PERSSON SticksÃƒÂ©n (double-encoded UTF-8 é)
      Buffer.from('50455253534f4e20537469636b73c383c2a96e', 'hex'),
      // dog i ÖÃ¿amåla (mixed CP1252 Ö, UTF-8 ÿ, CP1252 å)
      Buffer.from('646f67206920d6c3bf616de56c61', 'hex'),
      // Släktnamn: TijrÃƒÂ©n (TirÃƒÂ©n) (CP1252 ä + double-encoded UTF-8 é)
      Buffer.from('536ce46b746e616d6e3a2054696a72c383c2a96e2028546972c383c2a96e29', 'hex'),
      // nad med et uthugget â€\xa0 (3-byte UTF-8 †)
      Buffer.from('6e6164206d656420657420757468756767657420e280a0', 'hex'),
    ],
  );
  expect(repaired).toEqual({
    Efternamn: 'Andrén',
    Efternamn_mod: 'PERSSON Sticksén',
    Hemort: 'dog i Öÿamåla',
    Anm: 'Släktnamn: Tijrén (Tirén)',
    Anm1: 'nad med et uthugget †',
  });

  // Additional real byte sequences from Doda_csv.zip plus boundary checks.
  const more = await decodeSingleSwedishRow(
    'se_death',
    ['Fornamn', 'Efternamn', 'Yrke', 'Alder', 'Anm'],
    [
      // MÃ¼ller -> Müller
      Buffer.from('4dc3bc6c6c6572', 'hex'),
      // Jönsdotter WÃ¦rnström -> Jönsdotter Wærnström (CP1252 ö + UTF-8 æ + CP1252 ö)
      Buffer.from('4af66e73646f747465722057c3a6726e737472f66d', 'hex'),
      // MichaÃƒÂ«lsson -> Michaëlsson; BoschÃƒÂ¦a -> Boschæa
      Buffer.from('4d69636861c383c2ab6c73736f6e20426f736368c383c2a661', 'hex'),
      // Â½ time -> ½ time; 1Ä± dag -> 1ı dag
      Buffer.from('c2bd2074696d652031c4b120646167', 'hex'),
      // Pure CP1252 Åäö and isolated Ö + UTF-8 † (must not merge Ö with †'s CP1252 byte 0x86)
      Buffer.from('c5e4f620d6e280a0', 'hex'),
    ],
  );
  expect(more).toEqual({
    Fornamn: 'Müller',
    Efternamn: 'Jönsdotter Wærnström',
    Yrke: 'Michaëlsson Boschæa',
    Alder: '½ time 1ı dag',
    Anm: 'Åäö Ö†',
  });

  // Fixed-point caps at 3 passes (triple-encoded é repairs; deeper nesting stops deterministically).
  const tripleE = Buffer.from('c383c692c382c2a9', 'hex');
  expect(repairWindows1252Utf8Runs(tripleE)).toBe('é');
});

function threadCpu(run: () => unknown, runs = 1) {
  const start = process.threadCpuUsage();
  for (let call = 0; call < runs; call++) run();
  const end = process.threadCpuUsage();
  return end.user - start.user + (end.system - start.system);
}

it('repairs worst-case long strings in linear time with bounded passes (#85)', () => {
  const shapes: Array<[string, (n: number) => Buffer]> = [
    ['single_utf8_runs', (n) => Buffer.from('c3a9'.repeat(n / 2), 'hex')],
    ['double_encoded_runs', (n) => Buffer.from('c383c2a9'.repeat(n / 4), 'hex')],
    ['mixed_cp1252_and_utf8', (n) => Buffer.from('d6c3bfe5'.repeat(n / 4), 'hex')],
    ['invalid_utf8_leads', (n) => Buffer.from('c320'.repeat(n / 2), 'hex')],
  ];
  for (const [label, make] of shapes) {
    const small = make(4_000);
    for (let n = 8_000; n <= 128_000; n *= 2) {
      const large = make(n);
      let base = Infinity;
      let cpu = Infinity;
      for (let pair = 0; pair < 3; pair++) {
        base = Math.min(base, threadCpu(() => repairWindows1252Utf8Runs(small), 4) / 4);
        cpu = Math.min(
          cpu,
          threadCpu(() => repairWindows1252Utf8Runs(large)),
        );
      }
      expect(cpu, `${label} ${n} bytes`).toBeLessThan(30_000 + 4 * n);
      expect(cpu / Math.max(base, 50), `${label} ${n} bytes`).toBeLessThan((6 * n) / 4_000);
    }
  }
}, 0);
