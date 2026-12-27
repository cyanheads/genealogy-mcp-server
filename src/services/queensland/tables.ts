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
  Pick<RecordSource, 'historical' | 'pageLimit' | 'sparseBirthYears' | 'window'> & {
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
    count_date: '2026-12-26',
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
];
