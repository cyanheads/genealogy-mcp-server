/** @fileoverview Public evidence projections for every reviewed archival CSV layout. */
import { expect, it } from 'vitest';
import {
  type Layout,
  layoutSignatures,
  selectMirrorFiles,
} from '../../src/services/mirror/mirror-sources.js';
import { nameTokens } from '../../src/services/mirror/name-tokens.js';
import { projectRow } from '../../src/services/mirror/project-row.js';

type Case = {
  kind?: string;
  fields: Record<string, string>;
  person: string;
  year: number;
  details?: Record<string, unknown>;
  place?: string;
  role?: string;
};

const mn: Case = {
  fields: {
    decd_first_name: ' Éva ',
    decd_last_name: 'North',
    decd_suffix: 'Jr.',
    death_date: '2020-02-29 00:00:00.000',
    birth_date: '8/14/1898',
    decd_death_city: 'St. Paul',
    decd_death_county: 'Ramsey',
    decd_death_state: 'MN',
    decd_birth_city: 'Duluth',
    decd_father_last_name: 'WITHHELD-ADMIN',
  },
  person: 'Éva North Jr.',
  year: 2020,
  place: 'St. Paul, Ramsey, MN',
  details: {
    death_city: 'St. Paul',
    death_county: 'Ramsey',
    death_state: 'MN',
    birth_city: 'Duluth',
    birth_date: { raw: '8/14/1898', year: 1898, month: 8, day: 14 },
  },
};

/** The other layouts have their own readers, tested in sweden.test.ts and named-indexes.test.ts. */
type ColumnLayout = Exclude<Layout, 'african_names' | `nsw_${string}` | `se_${string}`>;

const examples: Record<ColumnLayout, Case> = {
  birls_main: {
    fields: {
      SSN: 'WITHHELD-ADMIN',
      FIRST_NM: 'Éva',
      LAST_NM: 'North',
      DOB: '18980214',
      DOD: '19720229',
      BRANCH_OF_SERVICE_1: 'A',
      BRANCH_NAME_1: 'Army',
      ENTERED_ON_DUTY_DATE_1: '1917',
      RLS_ACTIVE_DUTY_DATE_1: '1919',
      BRANCH_OF_SERVICE_3: 'N',
      CODE: 'X',
    },
    person: 'Éva North',
    year: 1972,
    role: 'veteran',
    details: {
      code: 'X',
      birth_date: { raw: '18980214', year: 1898, month: 2, day: 14 },
      service_periods: [
        { branch_code: 'A', branch: 'Army', entered: '1917', separated: '1919' },
        { branch_code: 'N' },
      ],
    },
  },
  birls_update: {
    fields: {
      first: 'Éva',
      last: 'North',
      dob: '18980214',
      dod: '19720229',
      ssn: 'WITHHELD-ADMIN',
      branch_2: 'N',
      entered_2: '1918',
      seperated_2: '1920',
    },
    person: 'Éva North',
    year: 1972,
    role: 'veteran',
    details: {
      birth_date: { raw: '18980214', year: 1898, month: 2, day: 14 },
      service_periods: [{ branch_code: 'N', entered: '1918', separated: '1920' }],
    },
  },
  ny: {
    fields: {
      Given: 'Éva',
      Surname: 'North',
      Prefix: 'Dr.',
      DeathYear: '1899',
      DeathMonth: 'Feb.',
      DeathDay: '31',
      DeathCity: 'Albany',
      CertificateNumber: '7',
      Soundex: 'N630',
    },
    person: 'Dr. Éva North',
    year: 1899,
    place: 'Albany',
    details: { certificate_number: '7', soundex: 'N630' },
  },
  nj_short: {
    fields: {
      FirstName: 'Éva',
      LastName: 'North',
      DateOfDeath: '05/02/2005',
      StateFileNumber: '12',
    },
    person: 'Éva North',
    year: 2005,
    details: { state_file_number: '12' },
  },
  nj_parts: {
    fields: {
      FNAME: 'Éva',
      LNAME: 'North',
      DEATH_YEAR: '2011',
      DEATH_MONTH: '4',
      DEATH_DAY: '3',
      DEATH_STATE: 'NJ',
      BIRTH_YEAR: '1908',
      BIRTH_CITY: 'Trenton',
    },
    person: 'Éva North',
    year: 2011,
    place: 'NJ',
    details: { birth_city: 'Trenton', birth_date: { raw: '1908', year: 1908 } },
  },
  mn_legacy: mn,
  mn_2019: mn,
  mn_modern: mn,
  hi_death: {
    fields: { FIRST_NAME: 'Éva', LAST_NAME: 'North', YEAR: '1910', SEX: 'F', TYPE: 'D' },
    person: 'Éva North',
    year: 1910,
    details: { sex: 'F', index_type: 'D' },
  },
  ne: {
    fields: {
      'First Name': 'Éva',
      'Last Name': 'North',
      'Death Date': '1961-01',
      County: 'Cass',
      'State File #': '0012',
    },
    person: 'Éva North',
    year: 1961,
    place: 'Cass',
    details: { state_file_number: '0012' },
  },
  vt: {
    fields: {
      FirstName: 'Éva',
      LastName: 'North',
      DOD_Year: '2018',
      DOD_Month: 'Feb.',
      DOD_Day: '9',
      'Town of Death': 'Barre',
      'Father Last Name': 'WITHHELD-ADMIN',
    },
    person: 'Éva North',
    year: 2018,
    place: 'Barre',
  },
  oh: {
    kind: 'birth',
    fields: {
      'CHILD FIRST NAME': 'Éva',
      'CHILD LAST NAME': 'North',
      'DATE OF BIRTH': '1918-02-03',
      'CITY OF BIRTH': 'Cleveland',
      'MOTHER MAIDEN NAME': 'West',
      'STATE FILE NUMBER': '001',
    },
    person: 'Éva North',
    year: 1918,
    place: 'Cleveland',
    details: { mother_maiden_name: 'West', state_file_number: '001' },
  },
  mo_birth: {
    kind: 'birth',
    fields: { 'FIRST NAME': 'Éva', 'LAST NAME': 'North', 'DATE OF BIRTH': '1910-02-14' },
    person: 'Éva North',
    year: 1910,
  },
  mo_birth_recent: {
    kind: 'birth',
    fields: { 'First Name': 'Éva', 'Last Name': 'North', 'Date of Birth': '2022-02-14' },
    person: 'Éva North',
    year: 2022,
  },
  sd: {
    kind: 'birth',
    fields: {
      FirstName: 'Éva',
      LastName: 'North',
      EventDate: '1/2/1919',
      FileDate: '1958-01-01',
      CityCounty: 'Pierre',
      MotherFirstName: 'Marie',
      MotherMaidenName: 'West',
      FatherFirstName: 'John',
      FatherLastName: 'North',
    },
    person: 'Éva North',
    year: 1919,
    place: 'Pierre',
    details: { filing_date: '1958-01-01' },
  },
  hi_bride: {
    kind: 'marriage',
    fields: { MARR_BR_FIRST_NAME: 'Éva', MARR_BR_MAIDEN_NAME: 'North', YEAR: '1920', BR_SEX: 'F' },
    person: 'Éva North',
    year: 1920,
    role: 'bride',
    details: { sex: 'F' },
  },
  hi_groom: {
    kind: 'marriage',
    fields: { MARR_GR_FIRST_NAME: 'Éva', MARR_GR_LAST_NAME: 'North', YEAR: '1920', GR_SEX: 'M' },
    person: 'Éva North',
    year: 1920,
    role: 'groom',
    details: { sex: 'M' },
  },
  mo_initial: {
    fields: {
      'FIRST NAME': 'Éva',
      'LAST NAME': 'North',
      'MIDDLE INITIAL': 'M',
      'DATE OF DEATH': '1969',
    },
    person: 'Éva M North',
    year: 1969,
  },
  mo_full: {
    fields: {
      'FIRST NAME': 'Éva',
      'LAST NAME': 'North',
      'MIDDLE NAME': 'Marie',
      'DATE OF DEATH': '2019',
    },
    person: 'Éva Marie North',
    year: 2019,
  },
  mo_2020: {
    fields: { First_Name: 'Éva', Last_Name: 'North', Middle_Name: 'Marie', Date_of_Death: '2020' },
    person: 'Éva Marie North',
    year: 2020,
  },
  mo_recent: {
    fields: {
      'First Name': 'Éva',
      'Last Name': 'North',
      'Middle Name': 'Marie',
      'Date of Death': '2022',
    },
    person: 'Éva Marie North',
    year: 2022,
  },
};

it.each(
  Object.keys(layoutSignatures).filter(
    (layout): layout is ColumnLayout => !/^(?:african_names$|nsw_|se_)/u.test(layout),
  ),
)('projects only reviewed fields in %s', (layout) => {
  const { fields, person, year, details = {}, place, kind = 'death', role } = examples[layout];
  const projected = projectRow(layout, kind, { ...fields, admin: 'WITHHELD-ADMIN' });
  expect(projected).toMatchObject({
    first: '657661',
    last: '6e6f727468',
    record: { record_type: kind, event_date: { year } },
  });
  expect(projected?.record.persons).toEqual([
    { name: person, role: role ?? (kind === 'birth' ? 'child' : 'decedent') },
    ...(layout === 'sd'
      ? [
          { name: 'Marie West', role: 'mother' },
          { name: 'John North', role: 'father' },
        ]
      : []),
  ]);
  expect(projected?.record.event_place).toBe(place);
  expect(projected?.record.details).toEqual(details);
  expect(JSON.stringify(projected)).not.toContain('WITHHELD-ADMIN');
  if (layout === 'ny')
    expect(projected?.record.event_date).toEqual({ raw: '1899-Feb.-31', year: 1899 });
});

it.each(['', 'around 1920', '1920-02-30', '1926', '2022-02-14'])(
  'withholds an Ohio birth with an unknown, invalid, or recent date %j',
  (date) => {
    const fields = { ...examples.oh.fields, 'DATE OF BIRTH': date };
    expect(projectRow('oh', 'birth', fields, 1926)).toBeUndefined();
    expect(projectRow('oh', 'birth', fields)).toBeDefined();
  },
);

it('applies the strict cutoff to each Hawaii party and keeps the preceding leap day', () => {
  for (const layout of ['hi_bride', 'hi_groom'] as const) {
    expect(
      projectRow(layout, 'marriage', { ...examples[layout].fields, YEAR: '1926' }, 1926),
    ).toBeUndefined();
    expect(projectRow(layout, 'marriage', examples[layout].fields, 1926)).toBeDefined();
  }
  expect(
    projectRow(
      'mo_birth',
      'birth',
      { ...examples.mo_birth.fields, 'DATE OF BIRTH': '1924-02-29' },
      1926,
    )?.record.event_date,
  ).toEqual({ raw: '1924-02-29', year: 1924, month: 2, day: 29 });
});

it('selects overlapping protected files for row-level policy and keeps only reviewed releases', () => {
  const all = selectMirrorFiles();
  const protectedFiles = selectMirrorFiles(1926);
  const key = (file: (typeof all)[number]) => file.name;
  expect(all.filter((file) => file.source === 'mo_births').map(key)).toContainEqual(
    expect.stringContaining('Provisional'),
  );
  expect(protectedFiles.filter((file) => file.source === 'mo_births').map(key)).toEqual([
    expect.stringContaining('1910-1919'),
    expect.stringContaining('1920-1929'),
  ]);
  expect(
    protectedFiles
      .filter((file) => file.source === 'ny_deaths_pre1957')
      .map(key)
      .at(-1),
  ).toContain('1951-1956');
  expect(
    all.filter((file) => file.source === 'mn_deaths' && file.name.includes('2015')).map(key),
  ).toEqual([expect.stringContaining('without_Embalmment_Data')]);
  expect(
    protectedFiles
      .filter((file) => file.source === 'oh_births')
      .map(key)
      .at(-1),
  ).toContain('1926-1930');
  expect(
    all
      .filter((file) => file.source === 'oh_births')
      .map(key)
      .at(-1),
  ).toContain('2016-2020');
  expect(protectedFiles.filter((file) => file.source === 'hi_marriages').map(key)).toEqual([
    expect.stringContaining('bride_1909-2012'),
    expect.stringContaining('groom_1909-2012'),
  ]);
  expect(all.filter((file) => file.source === 'hi_marriages')).toHaveLength(4);
  expect(protectedFiles.filter((file) => file.source === 'mo_deaths')).toEqual(
    all.filter((file) => file.source === 'mo_deaths'),
  );
});

const words = (value: string) =>
  nameTokens(value).map((token) => Buffer.from(token, 'hex').toString());

it.each([
  ["Ádám O'Neill", ['adam', 'o', 'neill']],
  ['MÜLLER-Lüdenscheidt', ['muller', 'ludenscheidt']],
  ['İlkay Ǆoković ﬁnn', ['ilkay', 'dzokovic', 'finn']],
  ['Ｓｍｉｔｈ ①', ['smith', '1']],
  ['  -- ', []],
])('folds %j into the same whole-word tokens on both sides of the search', (value, expected) => {
  expect(words(value)).toEqual(expected);
});

it('appends a joined hex surname token for multi-part surnames and keeps single-word surnames unchanged (#34)', () => {
  const multi = projectRow('oh', 'birth', {
    ...examples.oh.fields,
    'CHILD LAST NAME': "O'Brien",
  });
  expect(multi?.last).toBe(
    `${Buffer.from('o').toString('hex')} ${Buffer.from('brien').toString('hex')} ${Buffer.from('obrien').toString('hex')}`,
  );
  const single = projectRow('oh', 'birth', {
    ...examples.oh.fields,
    'CHILD LAST NAME': 'North',
  });
  expect(single?.last).toBe(Buffer.from('north').toString('hex'));
});

/** Microseconds of this thread's own CPU time across `runs` calls. */
function threadCpu(run: () => unknown, runs = 1) {
  const start = process.threadCpuUsage();
  for (let call = 0; call < runs; call++) run();
  const end = process.threadCpuUsage();
  return end.user - start.user + (end.system - start.system);
}

const nameShapes = {
  combining_marks: (n: number) => `a${'́'.repeat(n / 2)}${'̖'.repeat(n / 2)}`,
  long_line_break: (n: number) => `${'§1 x'.repeat(n / 4)}\ny`,
  breaks_throughout: (n: number) => `x${'  \r\n'.repeat(n / 4)}x`,
  digits: (n: number) => '7'.repeat(n),
};

it.each(Object.entries(nameShapes))(
  'tokenizes a %s name in time linear in its length',
  (_shape, make) => {
    const small = make(5_000);
    for (let n = 10_000; n <= 320_000; n *= 2) {
      const large = make(n);
      // Least of interleaved pairs: a collection pause or a slower core only ever adds time.
      let base = Infinity;
      let cpu = Infinity;
      for (let pair = 0; pair < 3; pair++) {
        base = Math.min(base, threadCpu(() => nameTokens(small), 4) / 4);
        cpu = Math.min(
          cpu,
          threadCpu(() => nameTokens(large)),
        );
      }
      expect(cpu, `${n} characters`).toBeLessThan(20_000 + 2 * n);
      expect(cpu / base, `${n} characters`).toBeLessThan((4 * n) / 5_000);
    }
  },
  0,
);
