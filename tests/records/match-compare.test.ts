/** @fileoverview Documentary place, chronology and family comparisons shared by matching tools. */
import { expect, it } from 'vitest';
import {
  compareDates,
  compareSubjectWithRecord,
  deriveBirthDateFromAge,
  parseComparableDate,
} from '../../src/services/genealogy/match-compare.js';
import {
  archiveName,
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

it('characterizes Surname, Given noble-title given names, internal/lone particles, and distinct preferred names', () => {
  for (const raw of ['Baker, Baron', 'Baker, Graaf', 'van Dijk, Baron']) {
    const parsed = parseFlatName(raw, 'unstructured');
    expect(parsed?.surnames).toEqual([raw.split(',')[0]]);
    expect(parsed?.given).toEqual([raw.split(',')[1]?.trim().toUpperCase()]);
  }
  expect(
    archiveName(
      {
        PersonNameFirstName: 'Jan',
        PersonNamePatronym: 'Pieters',
        PersonNamePrefixLastName: 'Baron van',
        PersonNameLastName: 'Heemstra',
      },
      'Jan Pieters Baron van Heemstra',
    ),
  ).toMatchObject({ given: ['JAN', 'PIETERS'], surnames: ['van Heemstra'] });

  const theo = buildStructuredName({
    first: 'Theodorus',
    preferred: ['Theo'],
    surnames: ['van Gogh'],
  });
  expect(compareNames('name', theo, parseFlatName('Theo van Gogh'))).toMatchObject({
    status: 'agrees',
    note: expect.stringContaining('preferred'),
  });
  const franklin = buildStructuredName({
    first: 'Franklin',
    middle: 'Delano',
    preferred: ['Franklin', 'FDR'],
    surnames: ['Roosevelt'],
  });
  expect(compareNames('name', franklin, parseFlatName('Franklin Roosevelt'))).toMatchObject({
    status: 'agrees',
  });
  expect(compareNames('name', franklin, parseFlatName('Franklin Roosevelt'))?.note).toBeUndefined();
  expect(compareNames('name', franklin, parseFlatName('FDR Roosevelt'))).toMatchObject({
    status: 'agrees',
    note: expect.stringContaining('preferred'),
  });

  // Internal particles, lone particle surnames, and unmarked parenthesized text keep their surnames distinct.
  expect(
    compareNames(
      'name',
      buildStructuredName({ first: 'Ferdinand', surnames: ['de Lesseps'] }),
      buildStructuredName({ first: 'Ferdinand', surnames: ['VRIES DE'] }),
    )?.status,
  ).toBe('conflicts');
  expect(
    compareNames(
      'name',
      buildStructuredName({ first: 'Henri', surnames: ['DEL'] }),
      buildStructuredName({ first: 'Henri', surnames: ['DEL'] }),
    )?.status,
  ).toBe('agrees');
  expect(
    compareNames(
      'name',
      buildStructuredName({ first: 'Alexandre', surnames: ['Abel de Pujol'] }),
      buildStructuredName({ first: 'Alexandre', surnames: ['ABEL DE PUJOL'] }),
    )?.status,
  ).toBe('agrees');
  expect(
    compareNames(
      'name',
      buildStructuredName({ first: 'Jan', surnames: ['Jonkheer'] }),
      buildStructuredName({ first: 'Jan', surnames: ['Six (Jonkheer)'] }),
    )?.status,
  ).toBe('conflicts');
});

it('stores preferred names as whole sequences and drops leading prefixes of given (#159)', () => {
  const mother = buildStructuredName({
    first: 'Anna Cornelia',
    preferred: ['Anna Cornelia'],
    surnames: ['Carbentus', 'van Gogh'],
  });
  expect(mother?.preferred).toBeUndefined();
  expect(compareNames('mother', mother, parseFlatName('Cornelia Carbentus'))).toMatchObject({
    status: 'conflicts',
    note: 'Given names differ.',
  });
  expect(compareNames('mother', mother, parseFlatName('Anna Carbentus'))?.status).toBe('agrees');

  const vincent = buildStructuredName({
    first: 'Vincent Willem',
    preferred: ['Vincent Willem'],
    surnames: ['van Gogh'],
  });
  expect(compareNames('name', vincent, parseFlatName('Willem van Gogh'))?.status).toBe('conflicts');

  const fdr = buildStructuredName({
    first: 'Franklin',
    middle: 'Delano',
    preferred: ['Franklin', 'FDR'],
    surnames: ['Roosevelt'],
  });
  expect(fdr?.preferred).toEqual([['FDR']]);
  expect(compareNames('name', fdr, parseFlatName('Franklin James Roosevelt'))?.status).toBe(
    'conflicts',
  );
  expect(compareNames('name', fdr, parseFlatName('Franklin Roosevelt'))?.note).toBeUndefined();
  expect(compareNames('name', fdr, parseFlatName('FDR Roosevelt'))).toMatchObject({
    status: 'agrees',
    note: expect.stringContaining('preferred'),
  });

  const annaHalsted = buildStructuredName({
    first: 'Anna',
    middle: 'Eleanor',
    preferred: ['Anna'],
    surnames: ['Roosevelt', 'Halsted'],
  });
  expect(compareNames('child', annaHalsted, parseFlatName('Anna Marie Roosevelt'))?.status).toBe(
    'conflicts',
  );

  const eleanor = buildStructuredName({
    first: 'Anna',
    middle: 'Eleanor',
    preferred: ['Eleanor'],
    surnames: ['Roosevelt'],
  });
  expect(eleanor?.preferred).toEqual([['ELEANOR']]);
  expect(compareNames('spouse', eleanor, parseFlatName('Eleanor Roosevelt'))).toMatchObject({
    status: 'agrees',
    note: expect.stringContaining('preferred'),
  });

  // Multi-word nicknames compare as whole token sequences rather than matching lone later words.
  const multiNick = buildStructuredName({
    first: 'Margaret',
    preferred: ['Mary Ann'],
    surnames: ['Smith'],
  });
  expect(multiNick?.preferred).toEqual([['MARY', 'ANN']]);
  expect(compareNames('name', multiNick, parseFlatName('Ann Smith'))?.status).toBe('conflicts');
  expect(compareNames('name', multiNick, parseFlatName('Mary Jane Smith'))?.status).toBe(
    'conflicts',
  );
  expect(compareNames('name', multiNick, parseFlatName('Mary Ann Smith'))).toMatchObject({
    status: 'agrees',
    note: expect.stringContaining('preferred'),
  });
  expect(compareNames('name', parseFlatName('Mary Ann Smith'), multiNick)).toMatchObject({
    status: 'agrees',
    note: expect.stringContaining('preferred'),
  });

  // Distinct short preferred names and nicknames remain intact.
  const wil = buildStructuredName({
    first: 'Willemina Jacoba',
    preferred: ['Wil'],
    surnames: ['van Gogh'],
  });
  expect(compareNames('name', wil, parseFlatName('Wil van Gogh'))?.status).toBe('agrees');
  const cor = buildStructuredName({
    first: 'Cornelis Vincent',
    preferred: ['Cornelis Vincent', 'Cor'],
    surnames: ['van Gogh'],
  });
  expect(compareNames('name', cor, parseFlatName('Cor van Gogh'))?.status).toBe('agrees');
  expect(compareNames('name', cor, parseFlatName('Vincent van Gogh'))?.status).toBe('conflicts');
});

it.each([
  ['Ferdinand', 'de Lesseps', 'LESSEPS DE'],
  ['François', 'de La Rochefoucauld', 'LA ROCHEFOUCAULD DE'],
  ['Michel', "de l'Hôpital", "L'HOPITAL DE"],
  ['Jules', 'de Carsalade du Pont', 'CARSALADE DU PONT DE'],
  ['Henri', "d'Abadie", "ABADIE D'"],
  ['Jean', "d'Abadie de Nodrest", "ABADIE DE NODREST D'"],
  ['Jean', "l'Abbé Dedoue", "ABBE DEDOUE L'"],
  ['Karl', 'von der Heyden', 'DER HEYDEN VON'],
  ['Hendrik', 'van Berkem', 'BERKEM VAN'],
  ['Johann', 'von Ewald', 'EWALD VON'],
  ['Baltzar', 'von Platen', 'Platen, von'],
  ['Johan Gustaf', 'af Acrel', 'Acrel, af'],
  ['Johan Gustaf', 'av Acrel', 'Acrel, av'],
  ['Frédéric', 'de Coninch', 'Coninch, de'],
  ['Pieter', 'van der Meulen', 'Meulen, van der'],
  ['Jan', 'van Eijck', 'Eijck,van'],
  ['Karl', 'von dem Borne', 'Borne, von dem'],
  ['Berndt', 'von Stackelberg', 'Stackelberg von'],
  ['Karl', 'af Hällström', 'Hällström, Af'],
  ['Jakob', 'af Forselles', 'Forselles Af'],
  ['Ivan', 'de Labinsky', 'Labinsky De'],
  ['Alois', 'von und zu Liechtenstein', 'Liechtenstein, von und zu'],
  ['Louis', "de l'Isle", "Isle, de l'"],
] as const)(
  'normalizes trailing particle surname %s (%s vs %s) without altering printed text (#160)',
  (first, normalSurname, invertedSurname) => {
    const printed = `${first} ${invertedSurname}`;
    const subject = buildStructuredName({ first, surnames: [normalSurname] });
    const record = buildStructuredName({ first, surnames: [invertedSurname], raw: printed });
    const result = compareNames('name', subject, record);
    expect(result).toMatchObject({
      status: 'agrees',
      record: printed,
    });
    expect(result?.note).toBeUndefined();
  },
);

it.each([
  ['Paavo', 'Karhos (ent. Krohin)', 'Karhos', 'Krohin', 'Korhonen'],
  ['Laura', 'Aaltonen (o.s. Viljander)', 'Aaltonen', 'Viljander', 'Niemi'],
  ['Laura', 'Aaltonen (o. s. Viljander)', 'Aaltonen', 'Viljander', 'Niemi'],
  ['Euphrosyne', 'Abrahamson (f. Leman)', 'Abrahamson', 'Leman', 'Lind'],
  ['Ida', 'Falkman (g. Rabenius)', 'Falkman', 'Rabenius', 'Berg'],
  ['Marie', 'Curie (née Skłodowska)', 'Curie', 'Skłodowska', 'Sklod'],
  ['Marie', 'Curie (ne\u0301e Skłodowska)', 'Curie', 'Skłodowska', 'Sklod'],
  ['Jane', 'Smith (nee Jones)', 'Smith', 'Jones', 'Brown'],
  ['Anna', 'Müller (geb. Schmidt)', 'Müller', 'Schmidt', 'Weber'],
  ['Eva Sophie', 'Fersen, von (g. Piper)', 'von Fersen', 'Piper', 'Bonde'],
  ['Melchior', 'Schlangenfeldt, von (genannt Degingk)', 'von Schlangenfeldt', 'Degingk', 'Platen'],
  ['Gustaf', 'De la Brache (egentligen Magnusson)', 'De la Brache', 'Magnusson', 'Svensson'],
  ['Anna', 'Lind (f. Platen, von)', 'Lind', 'von Platen', 'Ek'],
] as const)(
  'matches primary and marked parenthesized alternate surname %s (%s) (#160)',
  (first, recordedSurname, primary, alternate, unrelated) => {
    const printed = `${first} ${recordedSurname}`;
    const record = buildStructuredName({ first, surnames: [recordedSurname], raw: printed });

    const primaryMatch = compareNames(
      'name',
      buildStructuredName({ first, surnames: [primary] }),
      record,
    );
    expect(primaryMatch).toMatchObject({ status: 'agrees', record: printed });
    expect(primaryMatch?.note).toBeUndefined();

    const altMatch = compareNames(
      'name',
      buildStructuredName({ first, surnames: [alternate] }),
      record,
    );
    expect(altMatch).toMatchObject({
      status: 'agrees',
      record: printed,
      note: expect.stringContaining('former or variant surname'),
    });

    expect(
      compareNames('name', buildStructuredName({ first, surnames: [unrelated] }), record)?.status,
    ).toBe('conflicts');
  },
);

it('guards against false surname reordering, lone/internal particles, and unmarked parens (#160)', () => {
  // Multiple parenthesized clauses and semicolon-separated clauses both extract.
  const multi = buildStructuredName({
    first: 'Anna',
    surnames: ['Smith (f. Jones) (g. Brown)'],
    raw: 'Anna Smith (f. Jones) (g. Brown)',
  });
  expect(
    compareNames('name', buildStructuredName({ first: 'Anna', surnames: ['Jones'] }), multi),
  ).toMatchObject({ status: 'agrees', note: expect.stringContaining('former or variant surname') });
  expect(
    compareNames('name', buildStructuredName({ first: 'Anna', surnames: ['Brown'] }), multi),
  ).toMatchObject({ status: 'agrees', note: expect.stringContaining('former or variant surname') });

  const semi = buildStructuredName({
    first: 'Anna',
    surnames: ['Smith (f. Jones; g. Brown)'],
    raw: 'Anna Smith (f. Jones; g. Brown)',
  });
  expect(
    compareNames('name', buildStructuredName({ first: 'Anna', surnames: ['Brown'] }), semi)?.status,
  ).toBe('agrees');

  // Internal particles are never moved to the front.
  expect(
    compareNames(
      'name',
      buildStructuredName({ first: 'Alexandre', surnames: ['de Pujol Abel'] }),
      buildStructuredName({ first: 'Alexandre', surnames: ['ABEL DE PUJOL'] }),
    )?.status,
  ).toBe('conflicts');
  expect(
    compareNames(
      'name',
      buildStructuredName({ first: 'Louis', surnames: ['af Vega Palander'] }),
      buildStructuredName({ first: 'Louis', surnames: ['Palander af Vega'] }),
    )?.status,
  ).toBe('conflicts');
  expect(
    compareNames(
      'name',
      buildStructuredName({ first: 'Carl', surnames: ['af Boije Gennäs'] }),
      buildStructuredName({ first: 'Carl', surnames: ['Boije af Gennäs'] }),
    )?.status,
  ).toBe('conflicts');

  // All-particle strings and bare single-letter initials (without apostrophe) are never reordered.
  expect(
    compareNames(
      'name',
      buildStructuredName({ first: 'Jean', surnames: ['LA DE'] }),
      buildStructuredName({ first: 'Jean', surnames: ['DE LA'] }),
    )?.status,
  ).toBe('conflicts');
  expect(
    buildStructuredName({ first: 'Ingeborg', surnames: ['Ingeborg C C F L'] })?.surnames,
  ).toEqual(['Ingeborg C C F L']);
  expect(
    compareNames(
      'name',
      buildStructuredName({ first: 'Jan', surnames: ['Jones'] }),
      buildStructuredName({ first: 'Jan', surnames: ['Smith (f Jones)'] }),
    )?.status,
  ).toBe('conflicts');
  expect(
    compareNames(
      'name',
      buildStructuredName({ first: 'Jan', surnames: ['unknown'] }),
      buildStructuredName({ first: 'Jan', surnames: ['Smith (unknown)'] }),
    )?.status,
  ).toBe('conflicts');

  // Alternate surname note also survives when given name is absent on one side.
  const noGiven = buildStructuredName({
    surnames: ['Karhos (ent. Krohin)'],
    raw: 'Karhos (ent. Krohin)',
  });
  expect(
    compareNames('name', buildStructuredName({ first: 'Paavo', surnames: ['Krohin'] }), noGiven),
  ).toMatchObject({
    status: 'agrees',
    note: expect.stringContaining('former or variant surname'),
  });

  // Malformed parentheses, empty marker clauses, digit-bearing date notes (f. 1850 / geb. 1885), and degenerate particle tokens stay safe.
  for (const weird of [
    'Smith ()',
    'Smith (ent.)',
    'Smith (o.s. )',
    'Smith (ent. Krohin',
    'Anderson (f. 1850)',
    'Müller (geb. 1885)',
    'Lind (g. 12/5 1850)',
    'Platen,',
    ', von',
    'van, der',
  ]) {
    const parsed = buildStructuredName({ first: 'Jan', surnames: [weird] });
    expect(parsed?.alternateSurnames, weird).toBeUndefined();
  }
  expect(
    compareNames(
      'name',
      buildStructuredName({ first: 'Jan', surnames: ['Anderson (f. 1850)'] }),
      buildStructuredName({ first: 'Jan', surnames: ['Johansson (f. 1850)'] }),
    )?.status,
  ).toBe('conflicts');
  expect(buildStructuredName({ first: 'Anna', surnames: ['Lind (f.d. Johansson)'] })).toMatchObject(
    {
      surnames: ['Lind'],
      alternateSurnames: ['Johansson'],
    },
  );
  expect(parseFlatName('Jan , , Jonkheer')).toMatchObject({ surnames: ['Jan'] });
});

it('strips post-comma noble titles on full unstructured names and archiveName PersonNameLastName (#162)', () => {
  for (const title of [
    'Baron',
    'Barones',
    'Baronesse',
    'Baroness',
    'Jonkheer',
    'Jonkvrouw',
    'Jhr.',
    'Jkvr.',
    'Freule',
    'Graaf',
    'Gravin',
  ]) {
    expect(parseFlatName(`Jan Six, ${title}`)).toMatchObject({
      raw: `Jan Six, ${title}`,
      given: ['JAN'],
      surnames: ['Six'],
    });
  }
  expect(parseFlatName('Jan van Lennep, Jonkheer')).toMatchObject({
    raw: 'Jan van Lennep, Jonkheer',
    given: ['JAN'],
    surnames: ['van Lennep'],
  });
  expect(parseFlatName('Anna Maria van Elmpt, Freule')).toMatchObject({
    raw: 'Anna Maria van Elmpt, Freule',
    given: ['ANNA', 'MARIA'],
    surnames: ['van Elmpt'],
  });
  expect(parseFlatName('Jan Six,Jonkheer')).toMatchObject({
    given: ['JAN'],
    surnames: ['Six'],
  });
  expect(parseFlatName('Jan Six , Jonkheer')).toMatchObject({
    given: ['JAN'],
    surnames: ['Six'],
  });
  expect(parseFlatName('van Lennep, Jan, Jonkheer')).toMatchObject({
    given: ['JAN'],
    surnames: ['van Lennep'],
  });

  // Preserve Surname, Given when fewer than two words precede the comma or a surname particle leads.
  expect(parseFlatName('Baker, Baron')).toMatchObject({ given: ['BARON'], surnames: ['Baker'] });
  expect(parseFlatName('Baker , Baron')).toMatchObject({ given: ['BARON'], surnames: ['Baker'] });
  expect(parseFlatName('Baker, Graaf')).toMatchObject({ given: ['GRAAF'], surnames: ['Baker'] });
  expect(parseFlatName('van Dijk, Baron')).toMatchObject({
    given: ['BARON'],
    surnames: ['van Dijk'],
  });
  expect(parseFlatName("in 't Veld, Baron")).toMatchObject({
    given: ['BARON'],
    surnames: ["in 't Veld"],
  });
  expect(parseFlatName('Smith Jones, Baron', 'index')).toMatchObject({
    given: ['BARON'],
    surnames: ['Smith Jones'],
  });

  // Open Archives full records can carry `, Freule` inside PersonNameLastName.
  expect(
    archiveName(
      {
        PersonNameFirstName: 'Anna Maria',
        PersonNamePrefixLastName: 'van',
        PersonNameLastName: 'Elmpt, Freule',
      },
      'Anna Maria van Elmpt, Freule',
    ),
  ).toMatchObject({
    raw: 'Anna Maria van Elmpt, Freule',
    given: ['ANNA', 'MARIA'],
    surnames: ['van Elmpt'],
  });
});

it('combines preferred-name prefix filtering, trailing particles, marked alternates, and noble titles (#159/#160/#162)', () => {
  const archive = archiveName(
    {
      PersonNameFirstName: 'Jhr. Eva Sophie',
      PersonNameLastName: 'Fersen, von (g. Piper), Freule',
    },
    'Jhr. Eva Sophie Fersen, von (g. Piper), Freule',
  );
  expect(archive).toMatchObject({
    raw: 'Jhr. Eva Sophie Fersen, von (g. Piper), Freule',
    given: ['EVA', 'SOPHIE'],
    surnames: ['von Fersen'],
    alternateSurnames: ['Piper'],
  });

  const repeatedRealName = buildStructuredName({
    first: 'Eva Sophie',
    preferred: ['Eva Sophie'],
    surnames: ['von Fersen'],
  });
  expect(compareNames('name', repeatedRealName, archive)).toMatchObject({ status: 'agrees' });

  const loneSecondGiven = buildStructuredName({
    first: 'Sophie',
    surnames: ['von Fersen'],
  });
  expect(compareNames('name', repeatedRealName, loneSecondGiven)?.status).toBe('conflicts');

  const distinctPreferred = buildStructuredName({
    first: 'Eva Sophie',
    preferred: ['Fia'],
    surnames: ['Piper'],
  });
  const archiveFia = archiveName(
    {
      PersonNameFirstName: 'Freule Fia',
      PersonNameLastName: 'Fersen, von (g. Piper), Freule',
    },
    'Freule Fia Fersen, von (g. Piper), Freule',
  );
  expect(compareNames('name', distinctPreferred, archiveFia)).toMatchObject({
    status: 'agrees',
    note: 'Matched on recorded preferred or alternate given name. Matched on recorded former or variant surname.',
  });
});
