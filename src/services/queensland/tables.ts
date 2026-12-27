/**
 * @fileoverview The reviewed Queensland State Archives name indexes, grouped into sources, and which of
 * their columns hold the name, date, ship and age. Only tables listed here are searchable.
 * @module services/queensland/tables
 */
import type { RecordSource, SourceDescriptor } from '../genealogy/records.js';

const publisher = 'Queensland State Archives';
export const portal = 'www.data.qld.gov.au';
const datasetUrl = (slug: string) => `https://${portal}/dataset/${slug}`;

/** Column names as published. A search fails when one of them is gone. */
export interface Columns {
  age?: string;
  date?: string;
  given: string;
  image?: string;
  /** Link to the archive's item. Its number is right where the `Item ID` column has a typing error. */
  link: string;
  notes?: string;
  /** Column naming the person's part in the event, such as `Nominator`. */
  role?: string;
  ship?: string;
  /** First and last date of the file, for tables that date a file and not an event. */
  span?: readonly [start: string, end: string];
  surname: string;
  year?: string;
  /** Text column carrying a four-digit year when the table has no separate year or date column. */
  yearFrom?: string;
}

export interface Table {
  columns: Columns;
  id: string;
  /** Event place, or the column naming it. */
  place?: string | { column: string };
  /** Set when the entries are another kind of event than the rest of the source. */
  recordType?: string;
}

export interface TableGroup {
  role: string;
  source: RecordSource;
  tables: readonly Table[];
}

const named = { surname: 'Last name', given: 'Given names', link: 'Item ID Source' };
const noted = { ...named, notes: 'Notes', year: 'Year' };
/** The layout most tables share. */
const common = { ...noted, image: 'Digital Image ID Source' };

const immigrationTables: readonly Table[] = [
  // Assisted immigration 1848 to 1912, combined
  {
    id: 'a0c77999-38b0-4306-b36b-ecf0b107aded',
    columns: { ...common, date: 'Date', ship: 'Ship', age: 'Age' },
  },
  // Nominated immigrants 1905 to 1928
  {
    id: '117c0985-e3e8-45f0-8c04-9cf52d9f9691',
    columns: { ...noted, ship: 'Ship', age: 'Age', role: 'Type' },
  },
  // Register of immigrants, Brisbane 1885 to 1917. Its age column is empty.
  {
    id: '54d9a8e4-8b5b-41fa-86ad-b94a40d1991a',
    columns: { ...common, date: 'Date of arrival', ship: 'Ship' },
    place: 'Brisbane, Queensland',
  },
  // Registers of immigrants 1882 to 1938, combined
  {
    id: '92549282-330f-49ea-bf20-4ecef54e7ec2',
    columns: { ...common, date: 'Date of arrival', ship: 'Ship' },
  },
  // Immigrants 1909 to 1932
  {
    id: 'c4f3efcb-5912-4436-a84a-d5734925a533',
    columns: {
      ...common,
      surname: 'LAST Name',
      given: 'Given Names',
      image: 'Digital Image Source',
      date: 'Date',
      ship: 'Ship',
    },
  },
  // Immigration 1922 to 1940
  {
    id: '4ec2d8c1-da1d-496e-b244-ff34973f4834',
    columns: { ...common, date: 'Date arrived', ship: 'Ship', age: 'Age' },
  },
  // Register of immigrants, Maryborough 1871 to 1915
  {
    id: '4a99b544-5eb6-40c2-8a85-36a6c6b7c0f1',
    columns: { ...common, date: 'Date', ship: 'Ship', age: 'Age' },
    place: 'Maryborough, Queensland',
  },
  // Registers of immigrants, Rockhampton 1882 to 1915
  {
    id: '3d063806-75c3-4a78-98dd-c142645da26c',
    columns: {
      ...common,
      surname: 'LAST NAME',
      given: 'Given Names',
      date: 'Date',
      ship: 'Ship',
      age: 'Age',
    },
    place: 'Rockhampton, Queensland',
  },
  // Brisbane passenger arrivals 1913 to 1915
  {
    id: 'fab78299-95a7-4444-a319-c07a4c349783',
    columns: { ...common, date: 'Date', ship: 'Ship', age: 'Age' },
    place: 'Brisbane, Queensland',
  },
  // Passport clearances 1923 to 1940
  {
    id: '5beccc15-89ec-4331-94dd-30d864cc5d12',
    columns: { ...common, date: 'Date of arrival', ship: 'Vessel' },
  },
  // Rations issued to immigrants, Maryborough 1875 to 1884
  {
    id: 'd1e8107a-2cdf-4bf7-ad31-5054ee5a0fd0',
    columns: {
      ...common,
      surname: 'LAST Name',
      given: 'Given Names',
      date: 'Date',
      ship: 'Ship',
    },
    place: 'Maryborough, Queensland',
  },
  // Immigrants and missing immigrants cards 1920 to 1945
  { id: '49a8f18e-cbe5-45e1-b55d-5c236fed39ff', columns: { ...common, date: 'Date' } },
  // Passengers and crew of the Oronsay 1914 to 1972
  {
    id: 'fbdbc235-45c3-4f55-96c4-29acfdd04c86',
    columns: { ...noted, date: 'Date of arrival/Start date', ship: 'Ship', age: 'Age' },
  },
  // Register of immigrants, Toowoomba 1880 to 1888
  {
    id: '68b5c1b3-c993-4a83-9bd8-d8ff4cffb375',
    columns: { ...common, date: 'Date', ship: 'Ship', role: 'Type' },
    place: 'Toowoomba, Queensland',
  },
  // Immigrants, Mackay 1884 to 1911
  {
    id: '3540d95f-bbdf-486d-9d59-cc954b101d21',
    columns: { ...common, date: 'Date', ship: 'Ship', age: 'Age' },
    place: 'Mackay, Queensland',
  },
  // Immigrant remittances, Maryborough 1864 to 1905. It includes the separate promissory notes table.
  {
    id: 'fd809868-6505-4361-abcf-6068d29dba40',
    columns: { ...common, date: 'Date', ship: 'Ship', role: 'Type' },
    place: 'Maryborough, Queensland',
  },
  // Immigrants and crew 1860 to 1864
  {
    id: '97055820-4ec2-429d-92ab-4de0e90ecb81',
    columns: { ...common, date: 'Date', ship: 'Ship', age: 'Age', role: 'Type' },
  },
  // Farm lads 1911 to 1940
  {
    id: '02bf2d38-b520-427a-9530-6531560bab61',
    columns: {
      ...common,
      surname: 'Last Name',
      given: 'Given Names',
      date: 'Date',
      ship: 'Ship',
    },
  },
  // Immigrants nominated for passage, Maryborough 1884 to 1907
  {
    id: '5ed4ef62-d2f8-4664-8e16-9803ccbf59d4',
    columns: { ...common, surname: 'LAST Name', date: 'Date', role: 'Type' },
    place: 'Maryborough, Queensland',
  },
  // Engagement of immigrants, Bowen 1873 to 1912
  {
    id: '291e8205-c965-4793-b3ae-b5e998d94f40',
    columns: {
      ...common,
      surname: 'LAST NAME',
      given: 'Given Names',
      date: 'Date',
      ship: 'Ship',
      age: 'Age',
    },
    place: 'Bowen, Queensland',
  },
  // Register of immigrants 1864 to 1878
  {
    id: '0c976207-a184-4605-b171-a65a76a2ad2e',
    columns: { ...common, date: 'Date of arrival', age: 'Age', role: 'Type' },
  },
  // Immigrants landed at Bowen 1888 to 1896
  {
    id: '396b5f6e-562d-405a-8fe9-fca3700d9f90',
    columns: { ...common, date: 'Date', ship: 'Ship', age: 'Age' },
    place: 'Bowen, Queensland',
  },
  // Passage certificates 1887 to 1906
  { id: 'c0127f32-3ebe-4aea-b360-b3e5cfcda6f3', columns: { ...common, date: 'Date' } },
  // Immigrants, Bowen depot 1885 to 1892. The portal publishes this table twice.
  {
    id: 'ab195820-65b1-4654-859a-8b790195cccd',
    columns: { ...common, date: 'Date', ship: 'Ship', age: 'Age' },
    place: 'Bowen, Queensland',
  },
  // Immigrant remittances, Nanango 1863 to 1901
  {
    id: '2d3d2bdc-1a40-49d1-ba24-049ada161e66',
    columns: { ...common, date: 'Date', age: 'Age', role: 'Type' },
    place: 'Nanango, Queensland',
  },
];

type GroupDefinition = Omit<TableGroup, 'source'> &
  Pick<RecordSource, 'group' | 'historical' | 'pageLimit' | 'sparseBirthYears' | 'window'> & {
    countDate?: string;
    description: string;
    id: string;
    kind: string;
    rows: number;
    url: string;
    years: readonly [from: number, to: number];
  };

function defineGroup(entry: GroupDefinition): TableGroup {
  const { role, tables } = entry;
  const has = (column: keyof Columns) => tables.some(({ columns }) => columns[column]);
  const descriptor: SourceDescriptor = {
    id: entry.id,
    kind: entry.kind,
    country: ['AU'],
    year_from: entry.years[0],
    year_to: entry.years[1],
    publisher,
    source_rows: entry.rows,
    count_date: entry.countDate ?? '2026-12-26',
    url: entry.url,
    access: 'live',
    filters: [
      'first_name',
      'last_name',
      'year_from',
      'year_to',
      ...(has('age') ? ['birth_year_from', 'birth_year_to'] : []),
      ...(has('ship') ? ['ship'] : []),
    ],
    description: entry.description,
  };
  return {
    role,
    tables,
    source: {
      descriptor,
      group: entry.group,
      window: entry.window,
      historical: entry.historical,
      pageLimit: entry.pageLimit,
      region: ['QUEENSLAND', 'QLD'],
      sparseBirthYears: entry.sparseBirthYears,
    },
  };
}

export const tableGroups: readonly TableGroup[] = [
  defineGroup({
    id: 'qld_immigration',
    kind: 'passenger arrival',
    group: 'migration',
    window: 'lifetime',
    historical: true,
    sparseBirthYears: true,
    pageLimit: 1300,
    rows: 591492,
    years: [1848, 1972],
    url: `https://${portal}/organization/queensland-state-archives`,
    description:
      'Immigrants to Queensland in 25 archive indexes: assisted immigrants 1848–1912, nominated immigrants and their nominators 1905–1928, registers of immigrants and passenger lists 1864–1940 for Brisbane, Maryborough, Rockhampton, Toowoomba and the northern ports, passport clearances, remittances and passengers of the Oronsay to 1972. Most entries give the ship and date, and about 60% an age. One person can appear in several indexes.',
    role: 'immigrant',
    tables: immigrationTables,
  }),
  defineGroup({
    id: 'qld_deaths',
    kind: 'death',
    group: 'death',
    window: 'death',
    pageLimit: 1300,
    rows: 56515,
    years: [1878, 2016],
    url: datasetUrl('brisbane-hospital-registers-of-deaths-1933-to-1963'),
    description:
      'Deaths at Brisbane Hospital, 1899–1913 and 1933–1963, and burials in the Beaudesert and Logan Village cemeteries, 1878–2016. It is not an index of all deaths in Queensland. Nearly every entry gives an age.',
    role: 'deceased',
    tables: [
      // Brisbane Hospital registers of deaths 1933 to 1963
      {
        id: 'aa0c1fd9-297a-44e1-b032-adc563d3b646',
        columns: { ...noted, link: 'Source', date: 'Date of death', age: 'Age' },
        place: 'Brisbane Hospital, Queensland',
      },
      // Brisbane Hospital registers of deaths 1899 to 1913
      {
        id: '265df65a-372e-4f90-a6b8-5a47c30fc740',
        columns: { ...common, link: 'Source', date: 'Date of death', age: 'Age' },
        place: 'Brisbane Hospital, Queensland',
      },
      // Beaudesert Shire and Logan Village burials
      {
        id: '805ae3e2-b2a4-47a7-9d48-ca8152bd646c',
        columns: {
          ...noted,
          surname: 'LAST Name',
          given: 'Given Names',
          date: 'Date',
          age: 'Age',
        },
        place: { column: 'Locality' },
        recordType: 'burial',
      },
    ],
  }),
  defineGroup({
    id: 'qld_wills',
    kind: 'will',
    group: 'probate',
    window: 'estate',
    pageLimit: 1500,
    rows: 47337,
    years: [1857, 1940],
    url: datasetUrl('wills-1857-to-1940'),
    description:
      'Ecclesiastical will files of the Supreme Court of Queensland, Southern and Northern districts, 1857–1940, with the will number and a link to the file. Files before 1901 are mostly dated only 1857 to 1900, and a year filter within those years returns them all.',
    role: 'deceased',
    tables: [
      // Wills 1857 to 1940, not digitized
      {
        id: 'd595bb3e-7c7c-435e-b08d-448ed5f5fa23',
        columns: { ...named, notes: 'Notes', span: ['Start Date', 'End Date'] },
      },
      // Wills 1857 to 1940, digitized
      {
        id: 'c8a7d161-0e06-4669-b320-f84b31d29c6b',
        columns: {
          ...named,
          notes: 'Notes',
          image: 'Digital Image ID Source',
          span: ['Start Date', 'End Date'],
        },
      },
    ],
  }),
  defineGroup({
    id: 'qld_inquests',
    kind: 'inquest',
    group: 'death',
    window: 'death',
    pageLimit: 1600,
    rows: 18667,
    years: [1859, 1905],
    url: datasetUrl('inquests-1859-1905-non-digital'),
    description:
      'Coroners’ inquest files of Queensland, 1859–1905, with the file number, year and a link to the file. Many entries for unidentified people give one name only.',
    role: 'deceased',
    tables: [
      // Inquests 1859 to 1905, not digitized
      {
        id: '68bbc9ba-7c9f-46f4-98a9-de7d3e66a8f5',
        columns: { ...noted, given: 'Given name/s' },
      },
      // Inquests 1859 to 1905, digitized
      {
        id: '89d10669-5e19-44a9-a18b-81a015f90454',
        columns: { ...common, given: 'Given name/s' },
      },
    ],
  }),
  defineGroup({
    id: 'qld_naturalizations',
    kind: 'naturalization',
    group: 'migration',
    window: 'lifetime',
    pageLimit: 1400,
    rows: 28268,
    years: [1851, 1913],
    url: datasetUrl('naturalisations-1851-to-1908'),
    description:
      'People naturalized in Queensland, 1851–1908, with a few entries to 1913, from the Supreme Court and the Colonial Secretary. Entries give the year and archive reference, and some the district or country of origin.',
    role: 'person naturalized',
    tables: [{ id: '7b5ddae5-78ef-4d8e-b800-56e6f30d26d5', columns: common }],
  }),
  defineGroup({
    id: 'qld_convicts',
    kind: 'convict record',
    group: 'court',
    window: 'lifetime',
    sparseBirthYears: true,
    pageLimit: 1100,
    rows: 4808,
    countDate: '2026-12-27',
    years: [1793, 1839],
    url: datasetUrl('convict-register-chronological-1824-to-1839'),
    description:
      'Crown convicts at the Moreton Bay penal settlement, 1824–1839, with original conviction dates back to 1793. Entries come from a chronological register with conviction date and ship, and an undated alphabetical list (nearly half the rows) with age and native place, so a year filter leaves undated entries out.',
    role: 'convict',
    tables: [
      // Chronological Register of Convicts 1824 to 1839
      {
        id: 'f79328f8-faa0-4465-8e9d-b9a65f3ab386',
        columns: {
          ...common,
          surname: 'LAST Name',
          given: 'Given Names',
          date: 'Date of Conviction',
          ship: 'Ship',
          age: 'Age',
        },
        place: 'Moreton Bay, Queensland',
      },
    ],
  }),
  defineGroup({
    id: 'qld_prisoners',
    kind: 'prison register',
    group: 'court',
    window: 'lifetime',
    historical: true,
    pageLimit: 1200,
    rows: 53939,
    countDate: '2026-12-27',
    years: [1850, 1942],
    url: datasetUrl('register-of-prisoners-gaol-brisbane-1850-1901'),
    description:
      'Prisoners in four Queensland State Archives indexes: Brisbane Gaol 1850–1901, photographic records of prisoners 1875–1936 (with entries to 1942), St Helena Penal Establishment 1863–1936 (dated by register span), and Toowoomba Gaol 1864–1906. Entries include aliases in notes and links to register pages. One prisoner can appear in several indexes.',
    role: 'prisoner',
    tables: [
      // Brisbane Gaol Prisoners 1850 to 1901
      {
        id: '1a61e5ab-ddb7-4c04-9175-92732b493cb6',
        columns: { ...common, date: 'Date' },
        place: 'Brisbane Gaol, Queensland',
      },
      // Photographic Records of Prisoners 1875 to 1936
      {
        id: '41012857-f937-4a6b-9618-0d3fecff64b3',
        columns: { ...common, date: 'Date' },
      },
      // St Helena prisoners 1863 to 1936
      {
        id: '00927ffb-3ff7-4732-b209-744750541d38',
        columns: {
          ...named,
          given: 'Given name/s',
          notes: 'Notes',
          link: 'Source',
          image: 'Digital Image ID Source',
          span: ['Start Year', 'End Year'],
        },
        place: 'St Helena Penal Establishment, Queensland',
      },
      // Toowoomba Prisoners 1864 to 1906, combined (subsumes four per-series tables)
      {
        id: 'a97205f7-d4a1-4984-80ac-5acc52d0ec89',
        columns: { ...common, link: 'Source', date: 'Date' },
        place: 'Toowoomba Gaol, Queensland',
      },
    ],
  }),
  defineGroup({
    id: 'qld_orphanages',
    kind: 'orphanage register',
    group: 'other',
    window: 'lifetime',
    historical: true,
    sparseBirthYears: true,
    pageLimit: 1100,
    rows: 16348,
    countDate: '2026-12-27',
    years: [1857, 1919],
    url: datasetUrl('orphanage-admissions-1865-1909'),
    description:
      'Children in Queensland orphanages and industrial schools: statewide orphanage admissions 1865–1919 (with entries back to 1857 for Diamantina, Nudgee, Meteor Park, Mackay and Rockhampton), Townsville Orphanage 1879–1918, and the Reformatory School for Boys 1871–1906 (admissions and discharges). About 40% of entries give an age; locality records where the child came from.',
    role: 'child',
    tables: [
      // Orphanage Admissions 1865 to 1919
      {
        id: '9e487fff-60ed-47ab-bbb5-555b87330c3f',
        columns: {
          ...common,
          surname: 'LAST Name',
          given: 'Given Names',
          date: 'Date',
          age: 'Age',
        },
      },
      // Townsville Orphanage 1879 to 1918
      {
        id: 'cf1806cd-1617-4dd8-a924-3b5c18198a16',
        columns: { ...common, date: 'Date', age: 'Age' },
        place: 'Townsville Orphanage, Queensland',
      },
      // Reformatory School for Boys 1871 to 1906 (subsumes the separate discharges table)
      {
        id: 'c133e5aa-1758-4326-b3cf-9e01afccd311',
        columns: { ...common, given: 'Given name/s', date: 'Date', age: 'Age' },
        recordType: 'reformatory register',
      },
    ],
  }),
  defineGroup({
    id: 'qld_hospitals_relief',
    kind: 'hospital and relief',
    group: 'other',
    window: 'lifetime',
    historical: true,
    sparseBirthYears: true,
    pageLimit: 1200,
    rows: 56318,
    countDate: '2026-12-27',
    years: [1859, 1948],
    url: datasetUrl('dunwich-benevolent-asylum-index-1859-1927'),
    description:
      'Queensland hospital, asylum and poor-relief indexes: Dunwich Benevolent Asylum 1859–1927 (QSA registers, dated by start and end year) and 1885–1907 (Queensland Government Gazette notices, which overlap the QSA registers in 1885–1907 and add event types), Mackay Hospital 1891–1908, Brisbane Hospital 1872–1887, Outdoor Relief 1892–1920, and Indigence Cases 1899–1948. About two thirds of entries give an age; locality records birthplace or home place.',
    role: 'person',
    tables: [
      // Dunwich Benevolent Asylum 1859 to 1927, QSA registers
      {
        id: '8af229f9-8695-492b-9425-8e9576f644f5',
        columns: {
          ...named,
          surname: 'LAST Name',
          given: 'Given Names',
          notes: 'Notes',
          image: 'Digital Image ID Source',
          age: 'Age',
          span: ['Start Year', 'End Year'],
        },
        place: 'Dunwich Benevolent Asylum, Queensland',
        recordType: 'asylum register',
      },
      // Dunwich Benevolent Asylum 1885 to 1907, Government Gazette notices
      {
        id: 'd0a577d7-d0b6-4ad7-9645-83998b5d89b0',
        columns: {
          surname: 'LAST Name',
          given: 'Given Names',
          notes: 'Notes',
          age: 'Age',
          yearFrom: 'Reference',
          link: 'Source',
        },
        place: 'Dunwich Benevolent Asylum, Queensland',
        recordType: 'asylum register',
      },
      // Mackay Hospital admissions 1891 to 1908
      {
        id: '4191fe95-9e82-4889-82c8-f58ded312db7',
        columns: { ...common, date: 'Date of admission', age: 'Age' },
        place: 'Mackay Hospital, Queensland',
        recordType: 'hospital admission',
      },
      // Brisbane Hospital admissions 1872 to 1887
      {
        id: '93a375da-8ab0-4a01-b97d-a58e120021b2',
        columns: { ...common, surname: 'LAST Name', date: 'Date' },
        place: 'Brisbane Hospital, Queensland',
        recordType: 'hospital admission',
      },
      // Outdoor Relief 1892 to 1920
      {
        id: '5b13b407-589c-4ecb-9fe8-cb457c3e4332',
        columns: {
          ...common,
          surname: 'LAST Name',
          given: 'Given Names',
          date: 'Date',
          age: 'Age',
        },
        recordType: 'poor relief',
      },
      // Indigence Cases 1899 to 1948
      {
        id: 'cd341174-5105-4c74-9e83-09944dca58c7',
        columns: { ...common, date: 'Date', age: 'Age' },
        recordType: 'indigence case',
      },
    ],
  }),
  defineGroup({
    id: 'qld_south_sea_islanders',
    kind: 'labour and immigration',
    group: 'migration',
    window: 'lifetime',
    historical: true,
    pageLimit: 1100,
    rows: 71440,
    countDate: '2026-12-27',
    years: [1867, 1948],
    url: datasetUrl('australian-south-sea-islanders-1867-to-1908'),
    description:
      'Australian South Sea Islanders in Queensland, 1867–1948, compiled from recruitment, ship arrival, labour agreement, wage, medical, legal, repatriation and post-1906 residency registers. Most entries give the ship and many record a home island or locality in details. Many people are indexed under a single or compound name in last_name.',
    role: 'person',
    tables: [
      // Australian South Sea Islanders 1867 to 1948 (subsumes three legacy 1867–1908 tables)
      {
        id: '98047f82-0b4e-4e9e-9d3d-c7b55457229a',
        columns: { ...common, given: 'Given name/s', date: 'Date', ship: 'Ship' },
      },
    ],
  }),
  defineGroup({
    id: 'qld_seamen',
    kind: 'seafarer register',
    group: 'other',
    window: 'lifetime',
    pageLimit: 1300,
    rows: 19556,
    countDate: '2026-12-27',
    years: [1882, 1919],
    url: datasetUrl('seamen-1882-to-1919'),
    description:
      'Seamen engaged and discharged at Queensland ports, 1882–1919, with ship, year and a link to the register page. Entries give the year only and often list only initials for given names. A small number of entries have no recorded year.',
    role: 'seafarer',
    tables: [
      // Seamen 1882 to 1919 (year-only, no Date or Notes column)
      {
        id: '9d20d789-8d9a-4371-8dd0-e79a6961f7e4',
        columns: {
          ...named,
          given: 'Given name/s',
          year: 'Year',
          ship: 'Ship',
          image: 'Digital Image ID Source',
        },
      },
    ],
  }),
  defineGroup({
    id: 'qld_teachers',
    kind: 'teacher record',
    group: 'other',
    window: 'lifetime',
    pageLimit: 1200,
    rows: 23546,
    countDate: '2026-12-27',
    years: [1860, 1905],
    url: datasetUrl('teacher-index-1860-to-1904'),
    description:
      'Teachers in Queensland state schools, 1860–1905, from registers of the Board of General Education and Department of Public Instruction. Entries are dated by the start and end years of the register volume, with volume, page and a link to the digitized page.',
    role: 'teacher',
    tables: [
      // Teachers 1860 to 1905
      {
        id: '89c60504-76f5-4a71-98e6-9179c87b1a91',
        columns: {
          ...named,
          surname: 'LAST Name',
          notes: 'Notes',
          image: 'Digital Image ID Source',
          span: ['Start Year', 'End Year'],
        },
      },
    ],
  }),
  defineGroup({
    id: 'qld_land',
    kind: 'land record',
    group: 'other',
    window: 'lifetime',
    historical: true,
    pageLimit: 1100,
    rows: 167609,
    countDate: '2026-12-27',
    years: [1860, 1981],
    url: datasetUrl('land-orders-1861-1878'),
    description:
      'Queensland land records in three archive indexes: Land Orders 1861–1878, Redeemed Land Orders 1860–1906, and Land Selections 1885–1981 (with Land Agent district). Land orders include company, partnership and shipping-agent entries alongside individuals (often without given names), which whole-word surname search matches as well.',
    role: 'holder',
    tables: [
      // Land Orders 1861 to 1878 (subsumes Land orders 1862 to 1878)
      {
        id: '419367af-b4c0-43d1-a194-7e64cd6fd7b5',
        columns: { ...common, surname: 'Last name/Company name', date: 'Date' },
        recordType: 'land order',
      },
      // Redeemed Land Orders 1860 to 1906
      {
        id: 'f6eb0873-8793-434d-a73c-97d1d4404a3a',
        columns: { ...common, surname: 'Last name or Company name', date: 'Date' },
        recordType: 'redeemed land order',
      },
      // Land Selections 1885 to 1981 (no Digital Image ID Source column)
      {
        id: '54cbd1ea-03a8-4b59-b478-526001663226',
        columns: { ...noted, date: 'Date' },
        place: { column: 'District' },
        recordType: 'land selection',
      },
    ],
  }),
  defineGroup({
    id: 'qld_boer_war',
    kind: 'military service',
    group: 'military',
    window: 'lifetime',
    pageLimit: 1200,
    rows: 4358,
    countDate: '2026-12-27',
    years: [1899, 1902],
    url: datasetUrl('boer-war-1899-to-1902'),
    description:
      'Queensland soldiers who served in the South African (Boer) War, 1899–1902, from service records (COL/434) and contingent paybooks (DEF/9–16, with rank, company and contingent). Most soldiers appear in both series. Entries are dated by the series span and many give initials only.',
    role: 'soldier',
    tables: [
      // South African (Boer War) service records 1899 to 1902 (no Notes column)
      {
        id: 'cab59b88-01ac-48a5-b10a-d5ea54ff7420',
        columns: {
          ...named,
          given: 'Given Names',
          image: 'Digital Image ID Source',
          span: ['Start Year', 'End Year'],
        },
      },
      // South African (Boer) War Paybooks 1899 to 1902 (no Notes column)
      {
        id: '5955c95c-c2d0-47c5-b0e3-5ea08495b00e',
        columns: {
          ...named,
          given: 'Given Names',
          image: 'Digital Image ID Source',
          span: ['Start Year', 'End Year'],
        },
      },
    ],
  }),
];
