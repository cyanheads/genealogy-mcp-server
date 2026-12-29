/** @fileoverview Documentary place, chronology and family comparisons shared by matching tools. */
import { expect, it } from 'vitest';
import {
  compareSubjectWithRecord,
  deriveBirthDateFromAge,
  parseComparableDate,
  parseFlatName,
} from '../../src/services/genealogy/match-compare.js';
import { recordSource } from '../../src/services/genealogy/search-records.js';

const date = parseComparableDate;
const wedding = date('1851-05-21');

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
