/** @fileoverview Synthetic Archive CSV bytes behind the real metadata and download dispatch. */
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { expect, vi } from 'vitest';
import {
  type Layout,
  layoutSignatures,
  type MirrorFile,
  selectMirrorFiles,
} from '../../src/services/mirror/mirror-sources.js';

const convictHeadings = [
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
];

const headings: Record<Layout, string[]> = {
  african_names: [
    'id',
    'name',
    'country',
    'voyageId',
    'shipname',
    'datearr',
    'majbuypt',
    'majselpt',
  ],
  nsw_convict: convictHeadings,
  nsw_estate: ['Surname', 'FirstName', 'Locality', 'DateOfDeath', 'Remarks', 'ID'],
  birls_main: ['SSN', 'FIRST_NM', 'LAST_NM', 'DOB', 'DOD', 'GENDER'],
  birls_update: ['first', 'last', 'middle', 'dob', 'dod', 'ssn', 'gender'],
  ny: ['Given', 'Surname', 'DeathYear', 'DeathCity', 'CertificateNumber'],
  nj_short: ['FirstName', 'LastName', 'DateOfDeath'],
  nj_parts: ['FNAME', 'LNAME', 'DEATH_YEAR'],
  mn_legacy: [
    'decd_first_name',
    'decd_last_name',
    'death_date',
    'decd_death_city',
    'decd_father_last_name',
  ],
  mn_2019: ['decd_first_name', 'decd_last_name', 'death_date', 'decd_father_last_name'],
  mn_modern: ['decd_first_name', 'decd_last_name', 'death_date', 'decd_father_last_name'],
  hi_death: ['FIRST_NAME', 'LAST_NAME', 'YEAR'],
  ne: ['First Name', 'Last Name', 'Death Date'],
  vt: ['FirstName', 'LastName', 'DOD_Year', 'Father Last Name'],
  oh: ['CHILD FIRST NAME', 'CHILD LAST NAME', 'DATE OF BIRTH', 'CITY OF BIRTH'],
  mo_birth: ['FIRST NAME', 'LAST NAME', 'DATE OF BIRTH'],
  mo_birth_recent: ['First Name', 'Last Name', 'Date of Birth'],
  sd: ['FirstName', 'LastName', 'EventDate', 'MotherFirstName', 'MotherMaidenName'],
  hi_bride: ['MARR_BR_FIRST_NAME', 'MARR_BR_MAIDEN_NAME', 'YEAR'],
  hi_groom: ['MARR_GR_FIRST_NAME', 'MARR_GR_LAST_NAME', 'YEAR'],
  mo_initial: ['FIRST NAME', 'LAST NAME', 'DATE OF DEATH'],
  mo_full: ['FIRST NAME', 'LAST NAME', 'DATE OF DEATH'],
  mo_2020: ['First_Name', 'Last_Name', 'Date_of_Death'],
  mo_recent: ['First Name', 'Last Name', 'Date of Death'],
  se_death: [
    'PostID',
    'Forsamling',
    'Lan',
    'Datum',
    'Fornamn',
    'Fornamn_mod',
    'Efternamn',
    'Efternamn_mod',
    'Hemort',
    'Anhorig_fornamn',
    'Anhorig_efternamn',
    'Anhorig_relation',
    'BildID',
  ],
  se_seafarer_enrolment: ['ID', 'Foernamn', 'Efternamn1', 'Foedelsedat', 'Far', 'Inskrivdat'],
  se_seafarer_voyage: [
    'ID',
    'Foernamn',
    'Efternamn1',
    'Foedelsedat',
    'Hemfoers',
    'Paamoenstdat',
    'Fartyg',
  ],
  se_soldier: ['Soldatnamn', 'Foernamn', 'Soldatens_familjenamn', 'From_tjaenst', 'Region'],
};

/** Use miniature headers in the reviewed signature table while exercising real verification. */
export function installFixtureSignatures() {
  const original = { ...layoutSignatures };
  for (const [layout, columns] of Object.entries(headings)) {
    Reflect.set(layoutSignatures, layout, hash('sha256', JSON.stringify(columns)));
  }
  return () => Object.assign(layoutSignatures, original);
}

function hash(algorithm: string, bytes: string | Uint8Array) {
  return createHash(algorithm).update(bytes).digest('hex');
}

/** Encode fixture bytes independently from the production parser. */
export function csv(layout: Layout, rows: string[][], quoteHeaders = false) {
  return `\ufeff${[headings[layout], ...rows]
    .map((row, index) =>
      row
        .map((field) => (index === 0 && !quoteHeaders ? field : `"${field.replaceAll('"', '""')}"`))
        .join(','),
    )
    .join('\r\n')}\r\n`;
}

/** Encode rows as the Swedish National Archives does: Windows-1252, semicolons and no quotes. */
export function swedishCsv(layout: Layout, rows: string[][]) {
  return Buffer.from(
    [headings[layout], ...rows].map((row) => `${row.join(';')}\r\n`).join(''),
    'latin1',
  );
}

/** A zip archive of deflated members, written independently from the production reader. */
export function zip(members: Record<string, Uint8Array>) {
  const local: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, body] of Object.entries(members)) {
    const data = deflateRawSync(body);
    const label = Buffer.from(name);
    const extra = Buffer.from('local extra');
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(label.length, 26);
    header.writeUInt16LE(extra.length, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(body.length, 24);
    entry.writeUInt16LE(label.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(header, label, extra, data);
    directory.push(entry, label);
    offset += header.length + label.length + extra.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(members).length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...directory, end]);
}

const jonsson = 'Jönsson';
const swedishRows: Partial<Record<Layout, Record<string, string[][]>>> = {
  se_death: {
    'Doda_Jamtland.csv': [
      // Parish, county, date, given name, surname, home, relative and scan, each as recorded.
      [
        '11',
        'Offerdal',
        'Jämtlands län',
        '1785-07-31',
        'Pehr',
        'PER',
        'Pehrsson',
        'PERSSON',
        'Ede',
        'NULL',
        'NULL',
        'NULL',
        'NULL',
      ],
    ],
    'Doda_Kristianstad.csv': [
      [
        '12',
        'Åhus',
        'Kristianstads län',
        '1857-09-??',
        'Elna',
        'Elna',
        'NULL',
        'NULL',
        'Åhuset',
        'Nils',
        jonsson,
        'fader',
        'C0010864_00028',
      ],
      [
        '13',
        'Åhus',
        'Kristianstads län',
        '1951-02-03',
        'NULL',
        'NULL',
        'NULL',
        'NULL',
        'NULL',
        'NULL',
        'NULL',
        'NULL',
        'NULL',
      ],
    ],
  },
  se_seafarer_enrolment: {
    'csv/Matrikel.csv': [['1', 'Olof', jonsson, '18730619', 'Bonde Anders Olsson', '18880719']],
  },
  se_seafarer_voyage: {
    'csv/Liggare.csv': [
      ['2', 'Olof', jonsson, '1911-01-02', 'Visby', '19380328', 'Carl Johan'],
      ['3', 'Olof', jonsson, '', 'Visby', '1938-03-28', 'Vestkust'],
      ['4', 'Olof', jonsson, '', 'Slite', '1861-  -', 'Vestkust'],
      ['5', 'Olof', jonsson, '', 'Slite', '', 'Vestkust'],
    ],
  },
  se_soldier: {
    'FAELJAEGARE.csv': [
      ['Skytt', 'Sven', 'Persson', '16720403', 'Jämtland'],
      ['hjelprote', 'NULL', 'NULL', '17050000', 'Jämtland'],
    ],
  },
};

/** The zip archive behind every selected file of one name on a publisher's site. */
function publisherZip(files: readonly MirrorFile[]) {
  return zip(
    Object.fromEntries(
      files.flatMap(({ layout, members = [] }) =>
        members.map((member) => [member, swedishCsv(layout, swedishRows[layout]?.[member] ?? [])]),
      ),
    ),
  );
}

export const omittedMarkers = [
  'BIRLS-HIDDEN-MAIN',
  'BIRLS-HIDDEN-UPDATE',
  'MN-HIDDEN',
  'VT-HIDDEN',
  'OH-HIDDEN',
];

function defaultCsv(file: MirrorFile) {
  switch (file.layout) {
    case 'birls_main':
      return csv(file.layout, [
        ['BIRLS-HIDDEN-MAIN', 'Fixture', 'Pair', '1880-01-02', '1950-03-04', 'F'],
        ['', 'Fixture', 'Different', '1880-01-02', '1950-03-04', 'F'],
        ['', 'Fixture', 'Multiple', '1880-01-02', '1950-03-04', 'F'],
        ['', 'Fixture', 'Multiple', '1880-01-02', '1950-03-04', 'F'],
        ['', 'Fixture', 'Incomplete', '1880', '1950-03-04', 'F'],
      ]);
    case 'birls_update':
      return csv(file.layout, [
        ['Fixture', 'Pair', '', '1880-01-02', '1950-03-04', 'BIRLS-HIDDEN-UPDATE', 'F'],
        ['Fixture', 'Different', '', '1880-01-02', '1950-03-04', '', 'M'],
        ['Fixture', 'Multiple', '', '1880-01-02', '1950-03-04', '', 'F'],
        ['Fixture', 'Incomplete', '', '1880', '1950-03-04', '', 'F'],
      ]);
    case 'ny':
      return csv(file.layout, [['Fixture', 'Person', '1919', 'Albany', '001']]);
    case 'mn_legacy':
      return csv(file.layout, [['Fixture', 'Person', '1919', 'St. Paul', 'MN-HIDDEN']]);
    case 'mn_2019':
    case 'mn_modern':
      return csv(file.layout, [['Fixture', 'Person', '1919', 'MN-HIDDEN']]);
    case 'vt':
      return '\ufeffFirstName,LastName,DOD_Year,Father Last Name\r\nFixture,Person,1919,VT-HIDDEN",\r\n';
    case 'oh':
      if (!file.name.includes('1921-1925'))
        return csv(file.layout, [['Fixture', 'Person', '1919', 'New Town']]);
      return csv(file.layout, [
        ['Éva-Marie', "O'North", '1924-02-29', 'New Town, County'],
        ['Marie Éva', 'O’North', '1925', 'New Town'],
        ['Éva-Marie', "O'North", '1925', 'Old Town'],
        ['Éva-Marie', 'Northwood', '1925', 'New Town'],
        ['Éva-Marie', "O'North", '1919', 'New Town'],
        ['Éva-Marie', "O'North", '1925', 'New Old Town'],
        ['Éva', "Marie O'North", '1925', 'New Town'],
        ['OH-HIDDEN', "O'North", '1926', 'New Town'],
        ['OH-HIDDEN', "O'North", '1925-02-31', 'New Town'],
        ['OH-HIDDEN', "O'North", '', 'New Town'],
      ]);
    case 'african_names': {
      const landed = ['Vingador', '1828', 'Lagos, Onim', 'Freetown'];
      const rows = [
        ['1', 'Ohjoe', '', '3012', ...landed],
        ['2', 'Ojoe', '', '3012', ...landed],
        ['3', "Kossaloo's Infant (9 mths)", 'Eboo, Hebo', '3012', ...landed],
        ['4', 'Ojoe', 'Lucumi Ayó', '30', 'Si', '1829', 'Whydah', 'Havana'],
      ];
      return `${csv(file.layout, rows)}"The number of total records: ${rows.length}"\r\n`;
    }
    case 'nsw_estate':
      return csv(file.layout, [
        ['BOHME', 'E F C', 'Wellington', '19/12/1882', 'or BOEHM. Occupation: farmer', '1'],
        ['SMITH', 'John', 'Burwood', '04/11/1901', '-', '2'],
      ]);
    case 'nsw_convict':
      return csv(
        file.layout,
        file.name.startsWith('tickets-of-leave-1810')
          ? [
              [
                '1',
                'SMITH',
                'John',
                '',
                'Asia',
                '1822',
                '40/1357',
                '',
                'Ticket of Leave',
                '[4/1]',
                'District: Sydney; Tried: Cork',
              ],
            ]
          : [
              [
                '1',
                'MELLEN (MELLOR)',
                'Ann',
                '-',
                'Surry (7)',
                '-',
                '-',
                '-',
                'Pardon: CP',
                '[4/2]',
                '-',
              ],
            ],
      );
    case 'hi_bride':
      return csv(file.layout, [['First', 'Bride', '1919']]);
    case 'hi_groom':
      return csv(file.layout, [['Second', 'Groom', '1919']]);
    case 'sd':
      return csv(file.layout, [['Fixture', 'Person', '1919', 'Mother', 'Parent']]);
    case 'mo_recent':
    case 'mo_birth_recent':
      return csv(file.layout, [
        ['Fixture', 'Person', file.name.includes('Provisional') ? '2022' : '2021'],
      ]);
    default:
      return csv(file.layout, [['Fixture', 'Person', '1919']]);
  }
}

/** Expose controlled changes at the HTTP boundary without touching the checked-in inventory. */
export function fixtureArchive() {
  const files = selectMirrorFiles();
  const bytes = new Map<string, string | Buffer<ArrayBuffer>>(
    files.map((file) => [
      file.name,
      file.members
        ? publisherZip(files.filter(({ name }) => name === file.name))
        : defaultCsv(file),
    ]),
  );
  const downloads: string[] = [];
  /** Files read from a publisher's own site, once to hash a changed file and once to import it. */
  const publisherReads: string[] = [];
  let intercept: ((file: MirrorFile) => Response | undefined) | undefined;
  const fetch = vi.fn((url: URL, options: RequestInit) => {
    expect(options.redirect).toBe('manual');
    if (url.origin !== 'https://archive.org') {
      const name = url.pathname.split('/').at(-1) ?? '';
      const stored = bytes.get(name);
      if (stored === undefined || !files.some(({ item }) => url.href.startsWith(item)))
        throw new Error(`Unknown fixture URL: ${url}`);
      const body = Buffer.from(stored);
      if (options.method !== 'HEAD') publisherReads.push(name);
      return new Response(options.method === 'HEAD' ? null : body, {
        headers: {
          'content-length': String(body.length),
          'last-modified': 'Wed, 11 Mar 2026 09:00:00 GMT',
        },
      });
    }
    expect(new Headers(options.headers).get('user-agent')).toContain('genealogy-mcp-server');
    const [, action, item = '', encodedName = ''] = url.pathname.split('/');
    const matching = files.filter((file) => file.item === decodeURIComponent(item));
    const [first] = matching;
    if (!first) throw new Error(`Unknown fixture item: ${item}`);
    if (action === 'metadata') {
      return Response.json({
        metadata: {
          identifier: first.item,
          publicdate: first.date,
          licenseurl: 'https://creativecommons.org/publicdomain/mark/1.0/',
        },
        files: matching.map((file) => {
          const body = bytes.get(file.name);
          if (body === undefined) throw new Error(`Missing fixture bytes: ${file.name}`);
          return { name: file.name, size: String(Buffer.byteLength(body)), md5: hash('md5', body) };
        }),
      });
    }
    const file = matching.find((entry) => entry.name === decodeURIComponent(encodedName));
    if (action !== 'download' || !file) throw new Error(`Unknown fixture URL: ${url}`);
    downloads.push(file.name);
    return intercept?.(file) ?? new Response(bytes.get(file.name));
  });
  vi.stubGlobal('fetch', fetch);
  return {
    files,
    bytes,
    downloads,
    publisherReads,
    setIntercept: (handler?: typeof intercept) => {
      intercept = handler;
    },
  };
}
