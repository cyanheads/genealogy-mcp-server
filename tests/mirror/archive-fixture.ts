/** @fileoverview Synthetic Archive CSV bytes behind the real metadata and download dispatch. */
import { createHash } from 'node:crypto';
import { expect, vi } from 'vitest';
import {
  type Layout,
  layoutSignatures,
  type MirrorFile,
  selectMirrorFiles,
} from '../../src/services/mirror/mirror-sources.js';

const headings: Record<Layout, string[]> = {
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
};

/** Use miniature headers in the reviewed signature table while exercising real verification. */
export function installFixtureSignatures() {
  const original = { ...layoutSignatures };
  for (const [layout, columns] of Object.entries(headings)) {
    Reflect.set(layoutSignatures, layout, hash('sha256', JSON.stringify(columns)));
  }
  return () => Object.assign(layoutSignatures, original);
}

function hash(algorithm: string, bytes: string) {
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
  const bytes = new Map(files.map((file) => [file.name, defaultCsv(file)]));
  const downloads: string[] = [];
  let intercept: ((file: MirrorFile) => Response | undefined) | undefined;
  const fetch = vi.fn((url: URL, options: RequestInit) => {
    expect(url.origin).toBe('https://archive.org');
    expect(options.redirect).toBe('manual');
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
    setIntercept: (handler?: typeof intercept) => {
      intercept = handler;
    },
  };
}
