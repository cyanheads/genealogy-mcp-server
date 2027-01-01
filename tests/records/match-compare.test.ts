/** @fileoverview Documentary place, chronology and family comparisons shared by matching tools. */
import { expect, it } from 'vitest';
import {
  compareDates,
  compareSubjectWithRecord,
  deriveBirthDateFromAge,
  parseComparableDate,
} from '../../src/services/genealogy/match-compare.js';
import {
  buildStructuredName,
  compareNames,
  firstGivenAndSurname,
  parseFlatName,
} from '../../src/services/genealogy/match-name.js';
import { recordSource } from '../../src/services/genealogy/search-records.js';

const date = parseComparableDate;
const wedding = date('1851-05-21');

it.each([
  [38, 'conflicts'],
  [39, 'agrees'],
  [40, 'agrees'],
  [41, 'agrees'],
  [42, 'conflicts'],
] as const)('compares known age 40 to recorded %i on either side', (recorded, status) => {
  const actual = date('1870-01-15');
  const estimate = deriveBirthDateFromAge(recorded, date('1910-01-15'));
  for (const result of [
    compareDates('birth_date', actual, estimate),
    compareDates('birth_date', estimate, actual),
  ]) {
    expect(result?.status).toBe(status);
    expect(result?.note).toContain(String(recorded));
    expect(result?.note).toContain('40');
    expect(result?.note?.includes('Exact age')).toBe(recorded === 40);
  }
});

it('never treats a birth after a recorded death as a one-year rounding difference', () => {
  expect(
    compareDates('birth_date', date('1910-01-16'), deriveBirthDateFromAge(0, date('1910-01-15')))
      ?.status,
  ).toBe('conflicts');
});

it.each(['Jonkheer', 'Jonkvrouw', 'Jhr', 'Jkvr'])(
  'preserves a final unqualified %s as a surname',
  (surname) => {
    const name = parseFlatName(`Jan Jacques ${surname}`);
    expect(firstGivenAndSurname(name)).toEqual({ firstGiven: 'Jan', surname });
    expect(
      compareNames(
        'father',
        name,
        buildStructuredName({ first: 'Jan Jacques', surnames: [surname] }),
      )?.status,
    ).toBe('agrees');
    expect(
      compareNames('father', name, buildStructuredName({ first: 'Jan', surnames: ['Bos'] }))
        ?.status,
    ).toBe('conflicts');
  },
);

it('keeps a title-like surname after a particle', () => {
  expect(parseFlatName('Aalbert Burghart de Jonkheer')?.surnames).toEqual(['de Jonkheer']);
});

it.each([
  ['before', '1875', 'agrees'],
  ['before', '1869', 'conflicts'],
  ['after', '1869', 'agrees'],
  ['after', '1872', 'conflicts'],
  ['guess', '1873-01-14', 'agrees'],
  ['guess', '1874-01-14', 'conflicts'],
] as const)(
  'compares a birth %s %s against a recorded age in either direction',
  (qualifier, value, status) => {
    const bound = date(value, qualifier);
    const estimate = deriveBirthDateFromAge(39, date('1910-01-15'));
    for (const result of [
      compareDates('birth_date', bound, estimate),
      compareDates('birth_date', estimate, bound),
    ]) {
      expect(result?.status).toBe(status);
      expect(result?.note).not.toContain('Exact age');
    }
  },
);

it('accounts for uncertainty in the event year when estimating birth', () => {
  const estimate = deriveBirthDateFromAge(39, date('1910-01-15', 'guess'));
  expect(compareDates('birth_date', date('1868'), estimate)?.status).toBe('agrees');
  expect(compareDates('birth_date', date('1867'), estimate)?.status).toBe('conflicts');
});

it('keeps the spelling evidence alongside partial and preferred matches', () => {
  const partial = compareNames('child', parseFlatName('Arnoud'), parseFlatName('Aarnoud Six'));
  expect(partial?.note).toContain('spelled differently');
  expect(partial?.note).toContain('surname absent');
  const preferred = buildStructuredName({
    first: 'Jan',
    preferred: ['Aarnoud'],
    surnames: ['Six'],
  });
  const alternate = compareNames('name', preferred, parseFlatName('Arnoud Six'));
  expect(alternate?.note).toContain('preferred');
  expect(alternate?.note).toContain('spelled differently');
});

it('retains both initial and spelling evidence with omitted middle names', () => {
  const a = parseFlatName('Frans J. Johann Six');
  const b = parseFlatName('Frans Julius Albert Johan Six');
  expect(compareNames('father', a, b)?.note).toContain('initial');
  expect(compareNames('father', b, a)?.note).toContain('spelled differently');
});

it.each([' Jr.', ' sR', ' II', ' III', ' IV', ', Jr.', ',Jr.', ' J.R.'])(
  'recognizes the suffix %s',
  (suffix) => {
    const raw = `Jan van der Meer${suffix}`;
    expect(parseFlatName(raw)).toMatchObject({ raw, given: ['JAN'], surnames: ['van der Meer'] });
    expect(parseFlatName('II')).toMatchObject({ given: ['II'], surnames: [] });
  },
);

it.each([
  'Baron',
  'Barones',
  'Baronesse',
  'Jonkheer',
  'Jonkvrouw',
  'Jhr.',
  'Jkvr',
  'Freule',
  'Graaf',
  'Gravin',
])('keeps %s out of comparisons and paired queries', (title) => {
  for (const raw of [`${title} Jan Six`, `Jan (${title}) Six`, `Jan Six (${title})`]) {
    const name = parseFlatName(raw);
    expect(name).toMatchObject({ raw, given: ['JAN'], surnames: ['Six'] });
    expect(firstGivenAndSurname(name)).toEqual({ firstGiven: 'Jan', surname: 'Six' });
  }
});

it.each([
  ['Aarnoud', 'Arnoud'],
  ['Elisabeth', 'Elizabeth'],
  ['Joseph', 'Jozef'],
  ['Gijsbert', 'Gysbert'],
  ['Christina', 'Kristina'],
  ['Catharina', 'Katarina'],
  ['Johann', 'Johan'],
  ['Frederick', 'Frederik'],
  ['Raphaella', 'Rafaela'],
  ['Frans J. Johann', 'Frans Julius Johan'],
])('notes spelling variants in %s and %s', (a, b) => {
  const subject = `${a} Six`;
  const record = `${b} Six`;
  expect(compareNames('name', parseFlatName(subject), parseFlatName(record))).toMatchObject({
    subject,
    record,
    status: 'agrees',
    note: expect.stringContaining('spelled differently'),
  });
  expect(compareNames('name', parseFlatName(`Jan ${a}`), parseFlatName(`Jan ${b}`))?.status).toBe(
    'conflicts',
  );
});

it.each([
  ['Jan de Graaf', 'de Graaf, Jan'],
  ['Anna Maria Baron', 'Baron, Anna M'],
  ['Jan Graaf', 'Graaf, Jan'],
  ['Friedrich Hofjr', 'Hofjr, Friedrich'],
  ['Jan van der Meer', 'J. van der Meer'],
])('preserves the name in %s against %s', (left, right) => {
  expect(compareNames('name', parseFlatName(left), parseFlatName(right))).toMatchObject({
    status: 'agrees',
    subject: left,
    record: right,
  });
});

it.each([
  ['Cornelis', 'Cornelia'],
  ['Hendrik', 'Hendrika'],
  ['John', 'Joan'],
  ['Hanna', 'Anna'],
  ['Eliza', 'Elisha'],
  ['René', 'Renée'],
  ['Anna', 'Anne'],
  ['Eliz', 'Ellis'],
  ['Bella', 'Bela'],
  ['John C', 'John K'],
  ['Jan Marie Anna', 'Jan Anna Marie'],
])('keeps distinct given names %s and %s apart', (left, right) => {
  const result = compareNames('name', parseFlatName(`${left} Six`), parseFlatName(`${right} Six`));
  expect(result?.status).toBe('conflicts');
});

it('permits a parent who died before the wedding and rejects birth after the wedding', () => {
  for (const [birth, status] of [
    ['1792', 'agrees'],
    ['1852', 'conflicts'],
  ] as const) {
    const result = compareSubjectWithRecord(
      { birthDate: date(birth), deathDate: date('1845') },
      { role: 'father_of_bride', eventKind: 'marriage', eventDate: wedding },
    );
    expect(result.comparison).toContainEqual(
      expect.objectContaining({ field: 'lifespan', status }),
    );
  }
});

it.each([
  ['father_of_groom', '1674', '1746', 29, 'conflicts'],
  ['father_of_groom', '1721', undefined, 29, 'agrees'],
  ['father_of_bride', '1792', '1818', 31, 'agrees'],
  ['mother_of_bride', '1792', '1818', 31, 'conflicts'],
  ['mother_of_bride', '1758', undefined, 31, 'conflicts'],
  ['mother_of_bride', '1759', undefined, 31, 'agrees'],
  ['mother_of_bride', '1809', undefined, 31, 'conflicts'],
  ['father_of_bride', '1828', undefined, undefined, 'conflicts'],
  ['father_of_bride', '1827', undefined, undefined, 'agrees'],
] as const)('matches %s born %s, died %s, child age %s', (role, birth, death, age, status) => {
  const result = compareSubjectWithRecord(
    { birthDate: date(birth), deathDate: date(death) },
    {
      role,
      eventKind: 'marriage',
      eventDate: wedding,
      childBirthDate: age === undefined ? undefined : deriveBirthDateFromAge(age, wedding),
    },
  );
  expect(result.comparison).toContainEqual(expect.objectContaining({ field: 'lifespan', status }));
});

it.each([
  ['mother_of_bride', ['1790', undefined], ['1810', 'after'], 31, 'agrees'],
  ['father_of_bride', ['1815', 'before'], undefined, 31, 'agrees'],
  ['father_of_bride', ['1830', 'before'], undefined, undefined, 'agrees'],
  ['father_of_bride', ['1700', 'before'], undefined, 31, 'conflicts'],
  ['mother_of_bride', ['1750', 'after'], undefined, 31, 'agrees'],
  ['mother_of_bride', ['1812', 'after'], undefined, 31, 'conflicts'],
] as const)(
  'reads a bound on the dates of a %s born %s, died %s as a bound',
  (role, birth, death, age, status) => {
    const result = compareSubjectWithRecord(
      {
        birthDate: date(birth[0], birth[1]),
        deathDate: death && date(death[0], death[1]),
      },
      {
        role,
        eventKind: 'marriage',
        eventDate: wedding,
        childBirthDate: age === undefined ? undefined : deriveBirthDateFromAge(age, wedding),
      },
    );
    expect(result.comparison).toContainEqual(
      expect.objectContaining({ field: 'lifespan', status }),
    );
  },
);

it('compares a parent with the deceased child’s birth date when known', () => {
  for (const [birth, status] of [
    ['1822', 'conflicts'],
    ['1823', 'agrees'],
    [undefined, 'agrees'],
  ] as const) {
    const result = compareSubjectWithRecord(
      { birthDate: date('1811') },
      { role: 'mother', eventKind: 'death', eventDate: date('1900'), childBirthDate: date(birth) },
    );
    expect(result.comparison).toContainEqual(
      expect.objectContaining({ field: 'lifespan', status }),
    );
  }
});

it.each([
  ['nyc_deaths', 'New York, New York', 'manhattan', 'agrees'],
  ['nyc_deaths', 'New York City, New York, United States', 'manhattan', 'agrees'],
  ['nyc_deaths', 'Brooklyn, New York, United States', 'kings', 'agrees'],
  ['nyc_deaths', 'Staten Island, New York', 'richmond', 'agrees'],
  ['nyc_deaths', 'Brooklyn, New York', 'manhattan', 'conflicts'],
  ['ct_deaths', 'Connecticut, United States', 'REDDING', 'agrees'],
  ['ct_deaths', 'US', 'REDDING', 'agrees'],
  ['ct_deaths', 'Hartford, Connecticut', 'REDDING', 'conflicts'],
  ['ct_deaths', 'West Redding, California', 'REDDING', 'conflicts'],
  ['ct_deaths', 'Fairfield County, Connecticut', 'REDDING', 'not_recorded'],
  ['openarchieven', 'Nederland', 'Zundert', 'not_recorded'],
  ['se_births', 'Caroli Församling, Malmö, Skåne, Sweden', 'Malmö Caroli', 'agrees'],
  ['se_births', 'Anna Församling, Malmö, Skåne, Sweden', 'Malmö Caroli', 'conflicts'],
  ['se_births', 'Malmö, Skåne, Sverige', 'Malmö S:t Petri', 'agrees'],
  ['se_births', 'Malmö Sankt Petri, Malmöhus, Sverige', 'Malmö S:t Petri', 'agrees'],
  ['se_births', 'Malmö, Malmö Sankt Pauli, Malmöhus, Sverige', 'Malmö Caroli', 'conflicts'],
  ['se_births', 'Rinkaby (L), Kristianstad, Sverige', 'Rinkaby', 'agrees'],
  ['se_births', 'No. 3 Pålstorp, Raus församling, Malmöhus län, Sverige', 'Raus', 'agrees'],
  ['se_births', 'Ljungby, Skåne, Sverige', 'Östra Ljungby', 'not_recorded'],
  ['se_births', 'Kristianstad län, Sverige', 'Rinkaby', 'not_recorded'],
  ['vic_inquests', 'Beechworth, Victoria, Australia', 'Beechworth Lunatic Asylum', 'agrees'],
  ['openarchieven', 'United States', 'Amsterdam', 'conflicts'],
  ['ct_deaths', 'Cook County, Illinois, United States', 'REDDING', 'conflicts'],
  ['ct_deaths', 'Hartford County, Connecticut', 'HARTFORD', 'agrees'],
  ['ct_deaths', 'Redding, California', 'REDDING', 'conflicts'],
  ['ct_deaths', 'Manchester, Lancashire, England', 'MANCHESTER', 'conflicts'],
  ['ct_deaths', 'Redding, Fairfield, Connecticut, USA', 'REDDING', 'agrees'],
  ['nyc_deaths', 'Westchester County, New York', 'manhattan', 'conflicts'],
  ['ns_deaths', 'Inverness County, Nova Scotia, Canada', 'Mabou, Inverness', 'agrees'],
  ['ns_deaths', 'Inverness County, Nova Scotia, Canada', 'North River, Victoria', 'conflicts'],
])('compares %s event %s with %s', (id, place, eventPlace, status) => {
  const source = recordSource(id).descriptor;
  const birth = id === 'se_births';
  const result = compareSubjectWithRecord(birth ? { birthPlace: place } : { deathPlace: place }, {
    role: 'registered',
    eventKind: birth ? 'birth' : 'death',
    eventPlace,
    source,
  });
  expect(result.comparison).toContainEqual(
    expect.objectContaining({ field: birth ? 'birth_place' : 'death_place', status }),
  );
});

it('does not use the event jurisdiction for an independent birthplace', () => {
  const result = compareSubjectWithRecord(
    { birthPlace: 'California, United States' },
    {
      source: recordSource('santa_clara_inquests').descriptor,
      role: 'deceased',
      eventKind: 'death',
      eventPlace: 'Santa Clara',
      birthPlace: 'Chicago, Illinois',
    },
  );
  expect(result.comparison).toContainEqual(
    expect.objectContaining({ field: 'birth_place', status: 'conflicts' }),
  );
});

it('compares a known child and adds an unlisted one without a conflict', () => {
  const child = parseFlatName('Theodorus van Gogh');
  const children = ['Anna van Gogh', 'Theodorus van Gogh'].flatMap(
    (name) => parseFlatName(name) ?? [],
  );
  const record = { role: 'father_of_groom', eventKind: 'marriage', child } as const;
  expect(compareSubjectWithRecord({ children }, record).comparison).toContainEqual(
    expect.objectContaining({ field: 'child', status: 'agrees' }),
  );
  for (const known of [children.slice(0, 1), undefined]) {
    const result = compareSubjectWithRecord({ children: known }, record);
    expect(result.comparison).toContainEqual({
      field: 'child',
      status: 'not_recorded',
      record: 'Theodorus van Gogh',
    });
    expect(result.adds).toEqual([{ field: 'child', value: 'Theodorus van Gogh' }]);
    expect(result.conflictsCount).toBe(0);
  }
});
