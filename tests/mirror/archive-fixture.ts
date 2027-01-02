/** @fileoverview Synthetic Archive CSV bytes behind the real metadata and download dispatch. */
import { createHash } from 'node:crypto';
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';
import { vi } from 'vitest';
import { capeColonyMembers } from '../../src/services/mirror/cape-colony/fields.js';
import { getSourceHook, registerSourceHook } from '../../src/services/mirror/mirror-snapshot.js';
import {
  type Layout,
  layoutSignatures,
  type MirrorFile,
  mirrorFiles,
  mirrorSources,
  selectMirrorFiles,
} from '../../src/services/mirror/mirror-sources.js';
import { publisherFileUrl } from '../../src/services/mirror/publisher-files.js';
import { roWarDeadFileByName } from '../../src/services/mirror/romania/manifest.js';
import {
  createRomaniaWarDeadSync,
  roWarDeadHook,
} from '../../src/services/mirror/romania/war-dead.js';
import {
  CENSUS_HF_COMMIT,
  usCensus1940AuxiliaryFiles,
  usCensus1940Files,
  usCensus1940Hook,
} from '../../src/services/mirror/us-census-1940/source.js';
import { archivalFixture } from './archival-fixtures.js';
import { buildCensusCatalogMetadataJson, buildCensusCatalogParquet } from './census-fixture.js';
import { warFixture } from './war-fixtures.js';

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

const fixtureIdentities = new Map<MirrorFile, Pick<MirrorFile, 'bytes' | 'md5' | 'sha256'>>();

const headings: Partial<Record<Layout, string[]>> = {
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
    'decd_maiden_name',
    'birth_date',
    'death_date',
    'decd_death_city',
    'decd_marital_status',
    'decd_marital_status_code',
    'father_first_name',
    'father_last_name',
    'spouse_first_name',
    'spouse_last_name',
    'informant_last_name',
  ],
  mn_2019: ['decd_first_name', 'decd_last_name', 'death_date', 'informant_last_name'],
  mn_modern: ['decd_first_name', 'decd_last_name', 'death_date', 'informant_last_name'],
  hi_death: ['FIRST_NAME', 'LAST_NAME', 'YEAR'],
  ne: ['First Name', 'Last Name', 'Death Date'],
  vt: ['FirstName', 'LastName', 'DOD_Year', 'FatherLastName'],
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

const romaniaFixtureName = '2018eroi-romani-identificati-roman.xls';
const romaniaFixtureFile: MirrorFile = {
  source: 'ro_war_dead',
  item: 'https://fixture.test/ro_war_dead/',
  name: romaniaFixtureName,
  date: '2018-06-01',
  bytes: 196_096,
  md5: '5688d5a3eba1c1c28493ec2fb4748fe3',
  layout: 'ro_war_dead',
};

/**
 * Use miniature headers in the reviewed signature table while exercising real verification,
 * and replace the 52 paced Wayback workbooks with a single unpaced synthetic `.xls` workbook
 * so full-mirror tests run without wall-clock sleeps.
 */
export function installFixtureSignatures() {
  const originalSignatures = { ...layoutSignatures };
  for (const [layout, columns] of Object.entries(headings)) {
    if (columns) Reflect.set(layoutSignatures, layout, hash('sha256', JSON.stringify(columns)));
  }

  const originalSources = [...mirrorSources];
  const originalFiles = [...mirrorFiles];
  const filtered = mirrorFiles.filter(
    (file) => file.source !== 'ro_war_dead' && file.source !== 'us_census_1940',
  );
  filtered.push(romaniaFixtureFile);
  const deCensusFile = usCensus1940Files.find((file) => file.name === 'de.parquet');
  const deCensusAux = usCensus1940AuxiliaryFiles.find((file) => file.name === 'de.json');
  if (deCensusFile) filtered.push({ ...deCensusFile });
  mirrorFiles.splice(0, mirrorFiles.length, ...filtered);

  const originalRomaniaHook = getSourceHook('ro_war_dead') ?? roWarDeadHook;
  registerSourceHook('ro_war_dead', {
    ...originalRomaniaHook,
    createSync: ({ files }) => createRomaniaWarDeadSync(files, { minGapMs: 0 }),
  });

  const originalCensusHook = getSourceHook('us_census_1940') ?? usCensus1940Hook;
  if (deCensusAux) {
    const auxCopy = { ...deCensusAux };
    registerSourceHook('us_census_1940', {
      ...originalCensusHook,
      auxiliaryFiles: () => [auxCopy],
    });
  }

  return () => {
    for (const [file, identity] of fixtureIdentities) Object.assign(file, identity);
    fixtureIdentities.clear();
    Object.assign(layoutSignatures, originalSignatures);
    mirrorSources.splice(0, mirrorSources.length, ...originalSources);
    mirrorFiles.splice(0, mirrorFiles.length, ...originalFiles);
    registerSourceHook('ro_war_dead', originalRomaniaHook);
    registerSourceHook('us_census_1940', originalCensusHook);
  };
}

function hash(algorithm: string, bytes: string | Uint8Array) {
  return createHash(algorithm).update(bytes).digest('hex');
}

/** Encode fixture bytes independently from the production parser. */
export function csv(layout: Layout, rows: string[][], quoteHeaders = false) {
  const columns = headings[layout];
  if (!columns) throw new Error(`No fixture CSV header for layout ${layout}`);
  return `\ufeff${[columns, ...rows]
    .map((row, index) =>
      row
        .map((field) => (index === 0 && !quoteHeaders ? field : `"${field.replaceAll('"', '""')}"`))
        .join(','),
    )
    .join('\r\n')}\r\n`;
}

/** Encode rows as the Swedish National Archives does: Windows-1252, semicolons and no quotes. */
export function swedishCsv(layout: Layout, rows: string[][]) {
  const columns = headings[layout];
  if (!columns) throw new Error(`No fixture Swedish CSV header for layout ${layout}`);
  return Buffer.from([columns, ...rows].map((row) => `${row.join(';')}\r\n`).join(''), 'latin1');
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

/** Build a valid single-member deflated ZIP archive with exact IEEE CRC-32 for `streamSingleZipMember`. */
export function singleMemberZip(memberName: string, uncompressed: Buffer): Buffer {
  const compressed = deflateRawSync(uncompressed);
  const checksum = crc32(uncompressed) >>> 0;
  const nameBuf = Buffer.from(memberName, 'utf8');

  const lfh = Buffer.alloc(30);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(8, 8);
  lfh.writeUInt32LE(checksum, 14);
  lfh.writeUInt32LE(compressed.length, 18);
  lfh.writeUInt32LE(uncompressed.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);

  const cdOffset = lfh.length + nameBuf.length + compressed.length;
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(checksum, 16);
  cd.writeUInt32LE(compressed.length, 20);
  cd.writeUInt32LE(uncompressed.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length + nameBuf.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([lfh, nameBuf, compressed, cd, nameBuf, eocd]);
}

const jonsson = 'Jönsson';
const swedishRows: Partial<Record<Layout, Record<string, string[][]>>> = {
  se_death: {
    'Doda_Jamtland.csv': [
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

function cp1252Lines(lines: readonly string[]): Buffer {
  return Buffer.from(`${lines.join('\r\n')}\r\n`, 'latin1');
}

function buildDeWw1FixtureZip(): Buffer {
  const pages = Buffer.from(
    `${[
      'name\tnumber\turl\tAusgabe\tDatum\twidth\theight\tuuid',
      '1\t1\thttps://files.genealogy.net/verlustlisten/00001.jpeg\t1\t1916-05-01\t1463\t2336\tuuid-1',
    ].join('\n')}\n`,
    'utf8',
  );
  const entries = Buffer.from(
    `${[
      'page\tlastname\tfirstname\tAusgabe\tDatum\tOrt\tListe\tReg. o.ä.\tStatus\tGOV-Id\tDienstgrad\tBemerk.\tGeburtsdatum\tx\ty\tid\tuuid',
      '1\tMüller\tWilhelm\t1\t1916-05-01\tBerlin\tPreußen\tInf. Reg. 1\tverwundet\tBERLIN\tMusketier\t\t12.03.1890\t0\t0\t101\tuuid-2',
    ].join('\n')}\n`,
    'utf8',
  );
  return zip({
    'eingabe-verlustlisten-pages.csv': pages,
    'eingabe-verlustlisten.csv': entries,
  });
}

function buildNaraGenEdocZip(): Buffer {
  return zip({
    'CIR0603.AGECOD.csv': cp1252Lines(['"AGE","TIP"', '"800","UNKNOWN"']),
    'CIR0603.CTYCOD.csv': cp1252Lines(['CODE,COUNTRY', '001,ITALY', '014,GERMANY', '015,RUSSIA']),
    'CIR0603.LITCOD.csv': cp1252Lines(['Litr_CODE,LITERACY', 'Y,READ & WRITE']),
    'CIR0603.OCCCOD.csv': cp1252Lines([
      'CODE,OCC',
      'FMR,FARMER',
      'CHND,CHILD MAID',
      'PLGM,PLOUGH MAKER',
    ]),
    'CIR0603.PRTCOD.csv': cp1252Lines(['PORT,MID_MIN,MID_MAX', 'BOSTON,00012000,00014999']),
    'CIR0603.PTOCOD.csv': cp1252Lines(['CODE,PORT', '902,"HAMBURG, CHERBOURG & SOUTHAMPTON"']),
    'CIR0603.TRNCOD.csv': cp1252Lines([
      'CODE,NAME',
      'S,Staying in the USA',
      'T,Returning to country of origin',
    ]),
    'CIR0603.TRVCOD.csv': cp1252Lines(['CODE,NAME', '13,Steerage']),
  });
}

function buildNaraPassengerZip(file: MirrorFile): Buffer {
  const member = file.members?.[0] ?? 'CIR0603.GRM.Y5097.csv';
  const [ln, fn, cty, lres] =
    file.source === 'us_italian_arrivals'
      ? ['ROSSI', 'MARIO', '001', 'NAPOLI']
      : file.source === 'us_russian_arrivals'
        ? ['IVANOV', 'BORIS', '015', 'KOWNO']
        : ['SCHMIDT', 'JOHANN', '014', 'HAMBURG'];
  const body = cp1252Lines([
    'LN,FN,AGE,SEX,OCC,LITR,COUNTRY,LRES,DEST,PASG,MID',
    `${ln},${fn},28,M,FMR,Y,${cty},${lres},USA,S13,00041662`,
  ]);
  return zip({ [member]: body });
}

function buildMedelstadZip(): Buffer {
  return zip({
    'csv/maal.csv': cp1252Lines([
      'Loepnr;Maal_referat',
      '668002;1 ting. Måns Börjesson mot Sven Månsson om 74 dr.',
    ]),
    'csv/personposter.csv': cp1252Lines([
      'Löpnr;FEnamnTitel;PlatsFörsamling;Norm_förnamn;Normefternamn;Norm_titel;Normplats;Norm_församling;Ting_dag;Ting_typ;Mål_nr;Mål_typ',
      '668002;Måns Buesson;Tolsebo Edestad;Måns;Börjesson;Bonde;Tolsebo;Edestad;1668-02-14;VT;(2);Ersättning',
      '668002;Suend Monnsson;Suenstorp Ronneby;Sven;Månsson;;Svenstorp;Ronneby;1668-02-14;VT;(2);Ersättning',
    ]),
  });
}

function buildVastraHaradZip(): Buffer {
  return zip({
    'Csv/Ting.csv': cp1252Lines([
      'Nyckel;Volym;Ting;ADVolym;Sakore;Paragraf',
      '3000;E VII AAAC:85;Ordinarie vinterting i Vrigstad.;190362;710;True',
    ]),
    'Csv/Paragraf.csv': cp1252Lines([
      'Id;Datum;Nr;Arende;ParagrafId;ADSida;Nyckel',
      '1700-01-22_30;1700-01-22;3;Beskyllning för stöld;801;950;3000',
    ]),
    'Csv/Person.csv': cp1252Lines([
      'Id;Nr;Roll;Kategori;Titel;Fnamn;Enamn;Socken;Plats;Anteckning;ParagrafId',
      '3;1;Kärande;M;Soldat;Per;Andersson;Hultsjö;Böllingetorp;Notis;1700-01-22_30',
    ]),
  });
}

function buildRomaniaXls(): Buffer {
  const spec = roWarDeadFileByName.get(romaniaFixtureName);
  if (!spec) throw new Error(`Missing Romania manifest entry ${romaniaFixtureName}`);
  const biff = (opcode: number, payload: Buffer) => {
    const hdr = Buffer.alloc(4);
    hdr.writeUInt16LE(opcode, 0);
    hdr.writeUInt16LE(payload.length, 2);
    return Buffer.concat([hdr, payload]);
  };
  const bof = (substream: number) => {
    const payload = Buffer.alloc(16);
    payload.writeUInt16LE(0x0600, 0);
    payload.writeUInt16LE(substream, 2);
    return biff(0x0809, payload);
  };
  const eof = () => biff(0x000a, Buffer.alloc(0));
  const biffStr = (text: string) => {
    const isUtf16 = [...text].some((ch) => ch.charCodeAt(0) > 0xff);
    const chars = isUtf16 ? Buffer.from(text, 'utf16le') : Buffer.from(text, 'latin1');
    const hdr = Buffer.alloc(3);
    hdr.writeUInt16LE(text.length, 0);
    hdr[2] = isUtf16 ? 1 : 0;
    return Buffer.concat([hdr, chars]);
  };
  const shortStr = (text: string) => {
    const hdr = Buffer.alloc(2);
    hdr[0] = text.length;
    hdr[1] = 0;
    return Buffer.concat([hdr, Buffer.from(text, 'latin1')]);
  };
  const label = (row: number, col: number, text: string) => {
    const hdr = Buffer.alloc(6);
    hdr.writeUInt16LE(row, 0);
    hdr.writeUInt16LE(col, 2);
    return biff(0x0204, Buffer.concat([hdr, biffStr(text)]));
  };
  const boundsheet = (offset: number, name: string) => {
    const hdr = Buffer.alloc(6);
    hdr.writeUInt32LE(offset, 0);
    return biff(0x0085, Buffer.concat([hdr, shortStr(name)]));
  };
  const xf = biff(0x00e0, Buffer.alloc(20));
  const globalsPrefix = Buffer.concat([
    bof(0x0005),
    biff(0x0042, Buffer.from([0xb0, 0x04])),
    biff(0x0022, Buffer.from([0, 0])),
    xf,
  ]);
  const placeholder = boundsheet(0, spec.sheetName);
  const sheetOffset = globalsPrefix.length + placeholder.length + eof().length;
  const rows: Array<readonly [number, readonly string[]]> = [
    [0, ['Evidenţa eroilor români identificaţi nominal, Cimitirul Roman, jud. Neamţ']],
    [4, ['Nr. Crt.', 'Gradul', 'Numele', 'Prenumele', 'Locul mormântului']],
    [5, ['1.', 'soldat', 'Ștefănescu', 'Ioan', 'Roman (România)']],
  ];
  const cellRecords: Buffer[] = [bof(0x0010)];
  for (const [r, cells] of rows) {
    for (let c = 0; c < cells.length; c++) {
      const text = cells[c];
      if (text) cellRecords.push(label(r, c, text));
    }
  }
  cellRecords.push(eof());
  const workbook = Buffer.concat([
    globalsPrefix,
    boundsheet(sheetOffset, spec.sheetName),
    eof(),
    ...cellRecords,
  ]);

  const END_OF_CHAIN = 0xfffffffe;
  const FREE_SECT = 0xffffffff;
  const FAT_SECT = 0xfffffffd;
  const pad = (data: Buffer) => {
    const rem = data.length % 512;
    return rem === 0 ? data : Buffer.concat([data, Buffer.alloc(512 - rem)]);
  };
  const dirEntry = (name: string, objectType: number, startSector: number, size: number) => {
    const entry = Buffer.alloc(128);
    const nameBuf = Buffer.from(`${name}\0`, 'utf16le');
    nameBuf.copy(entry, 0);
    entry.writeUInt16LE(nameBuf.length, 64);
    entry[66] = objectType;
    entry[67] = 1;
    entry.writeUInt32LE(0xffffffff, 68);
    entry.writeUInt32LE(0xffffffff, 72);
    entry.writeUInt32LE(objectType === 5 ? 1 : 0xffffffff, 76);
    entry.writeUInt32LE(startSector >>> 0, 116);
    entry.writeUInt32LE(size >>> 0, 120);
    return entry;
  };
  const sectors: Buffer[] = [];
  const fatEntries: number[] = [];
  const allocChain = (data: Buffer) => {
    const padded = pad(data);
    const count = padded.length / 512;
    const first = sectors.length;
    for (let i = 0; i < count; i++) {
      sectors.push(padded.subarray(i * 512, (i + 1) * 512));
      fatEntries.push(i + 1 < count ? first + i + 1 : END_OF_CHAIN);
    }
    return first;
  };
  const wbStart = allocChain(workbook);
  const dirBuf = pad(
    Buffer.concat([
      dirEntry('Root Entry', 5, END_OF_CHAIN, 0),
      dirEntry('Workbook', 2, wbStart, workbook.length),
    ]),
  );
  const firstDirSector = allocChain(dirBuf);
  const fatSectorId = sectors.length;
  fatEntries.push(FAT_SECT);
  const fatSec = Buffer.alloc(512, 0xff);
  for (let j = 0; j < 128; j++) {
    fatSec.writeUInt32LE(
      (j < fatEntries.length ? (fatEntries[j] ?? FREE_SECT) : FREE_SECT) >>> 0,
      j * 4,
    );
  }
  sectors.push(fatSec);
  const header = Buffer.alloc(512);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x003e, 24);
  header.writeUInt16LE(0x0003, 26);
  header.writeUInt16LE(0xfffe, 28);
  header.writeUInt16LE(9, 30);
  header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44);
  header.writeUInt32LE(firstDirSector, 48);
  header.writeUInt32LE(END_OF_CHAIN >>> 0, 60);
  header.writeUInt32LE(END_OF_CHAIN >>> 0, 68);
  for (let i = 0; i < 109; i++) {
    header.writeUInt32LE((i === 0 ? fatSectorId : FREE_SECT) >>> 0, 76 + i * 4);
  }
  return Buffer.concat([header, ...sectors]);
}

const capeOpgaafHeader = [
  'chdr_id',
  'district',
  'year',
  'source_folio',
  'entry_number_raw',
  'folio_raw',
  'add_info',
  'sub_district',
  'field_cornet',
  'names_men',
  'names_women',
  'surname',
  'given_names',
  'farm_name',
  'source_page_info',
  'settler_children',
  'servants',
  'cattle_bull',
  'cattle_work',
  'cattle_calves',
  'slave_men',
  'cattle_cows',
  'settler_men',
  'settler_women',
  'slave_women',
  'slave_children',
  'sheep',
  'settler_sons',
  'settler_daughters',
  'cattle_heifers',
  'horses',
  'wheat_vol',
  'rye_vol',
  'barley_vol',
  'cattle',
  'settlers_died',
  'pigs',
  'vines',
  'goats',
  'slave_daughters',
  'slave_sons',
  'wine',
  'wheat_seed',
  'rye_seed',
  'barley_seed',
  'khoe_women',
  'khoe_daughters',
  'sheep_wether',
  'donkeys',
  'oat_vol',
  'carts',
  'khoe_men',
  'khoe_sons',
  'cattle_breeding',
  'prizenegro_men',
  'prizenegro_women',
  'prizenegro_sons',
  'prizenegro_daughters',
  'khoe_died',
  'slaves_died',
  'prizenegro_died',
  'prizenegro_born_male',
  'prizenegro_born_female',
  'khoe_died_male',
  'slaves_died_male',
  'prizenegro_died_male',
  'freeblack_men',
  'freeblack_women',
  'freeblack_sons',
  'freeblack_daughters',
  'brandy',
  'wagons',
  'settlers_born',
  'khoe_born',
  'freeblacks_born',
  'prizenegro_born',
  'slaves_born',
  'freeblacks_died',
  'horse_breeding',
  'sheep_breeding',
  'taxable_men',
  'taxable_women',
  'taxable_servants',
  'servant_coachman',
  'servant_personal',
  'servant_home',
  'white_men',
  'white_women',
  'coloured_men',
  'coloured_women',
  'workers_farm',
  'workers_factory',
  'workers_retail',
  'persons_born',
  'persons_died',
  'persons_married',
  'servant_men',
  'servant_women',
  'settlers_died_male',
  'settlers_died_female',
  'khoe_died_female',
  'slaves_died_female',
  'horse_work',
  'sheep_wool',
  'oat_seed',
  'land_owned_raw',
  'land_quitrent_raw',
  'land_loan_raw',
  'distance_owned_raw',
  'distance_loan_raw',
  'agricultural_use_loan_raw',
  'wagon_contribution_rixdollars',
  'wagon_contribution_skillings',
  'wagon_contribution_stuivers',
  'church_contribution_rixdollars',
  'church_contribution_skillings',
  'opgaaf_tax_rixdollars',
  'opgaaf_tax_skillings',
  'opgaaf_tax_stuivers',
  'khoe_in_service_men',
  'khoe_in_service_sons',
  'khoe_in_service_women',
  'khoe_in_service_daughters',
  'slave_in_service_men',
  'slave_in_service_sons',
  'slave_in_service_women',
  'slave_in_service_daughters',
  'opgaaf_tax_raw',
  'land_loan_places_raw',
  'land_quitrent_places_raw',
  'land_quitrent_morgen_raw',
  'land_quitrent_square_roods_raw',
  'distance_raw',
  'agricultural_use_raw',
] as const;

function encodeUtf8Csv(header: readonly string[], rows: readonly Record<string, string>[]): Buffer {
  const esc = (v: string) => (/[",\r\n]/u.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  const lines = [
    header.map(esc).join(','),
    ...rows.map((row) => header.map((col) => esc(row[col] ?? '')).join(',')),
  ];
  return Buffer.from(`${lines.join('\n')}\n`, 'utf8');
}

function buildCapeColonyZip(): Buffer {
  return zip({
    [capeColonyMembers.za_cape_opgaaf]: encodeUtf8Csv(capeOpgaafHeader, [
      {
        chdr_id: 'OPG-ALB-1822-00163',
        district: 'Albany',
        year: '1822',
        names_men: 'Delport, Izaak',
        names_women: 'Botha, Maria',
        farm_name: 'Palmietfonteyn',
        settler_men: '1',
        settler_women: '1',
      },
    ]),
    [capeColonyMembers.za_cape_almanacs]: encodeUtf8Csv(
      [
        'chdr_id',
        'publication',
        'year',
        'surname',
        'first_names',
        'title',
        'occupation',
        'address',
        'section',
        'erf_number',
        'notes',
        'image',
        'transcriber',
      ],
      [
        {
          chdr_id: 'ALM-1830-001',
          publication: 'Cape Almanac',
          year: '1830',
          surname: 'De Villiers',
          first_names: 'Pieter',
          address: 'Strand Street',
          section: 'Cape Town',
        },
      ],
    ),
    [capeColonyMembers.za_cape_emancipation]: encodeUtf8Csv(
      [
        'chdr_id',
        'name',
        'age',
        'sex',
        'occupation',
        'origin',
        'lbs_claim_number',
        'owner_surname',
        'owner_given_names',
        'owner_note',
        'owner_minor',
        'owner_deceased',
        'place_a',
        'place_b',
        'valuation',
        'claim_compensation',
        'district',
        'comments',
      ],
      [
        {
          chdr_id: 'EMA-1834-001',
          name: 'Flora',
          age: '25',
          sex: 'F',
          origin: 'Cape',
          lbs_claim_number: '101',
          owner_surname: 'Botha',
          owner_given_names: 'Hendrik',
          claim_compensation: '200',
          district: 'Swellendam',
        },
      ],
    ),
    [capeColonyMembers.za_cape_voortrekkers]: encodeUtf8Csv(
      [
        'chdr_id',
        'genealogical_number',
        'surname',
        'first_names',
        'birth_place',
        'birth_date',
        'baptism_place',
        'baptism_date',
        'death_place',
        'death_date',
        'ward',
        'district',
        'trek_date',
        'trek_party',
        'trek_destination',
        'notes',
        'leaders',
      ],
      [
        {
          chdr_id: 'VTR-0001',
          genealogical_number: 'b1c2',
          surname: 'Retief',
          first_names: 'Pieter',
          birth_date: '1780-11-12',
          district: 'Albany',
          trek_date: '1837',
          trek_destination: 'Natal',
        },
      ],
    ),
    [capeColonyMembers.za_cape_voortrekker_marriages]: encodeUtf8Csv(
      [
        'chdr_id',
        'principal_chdr_id',
        'marriage_order',
        'marriage_place',
        'marriage_date',
        'spouse_first_names',
        'spouse_surname',
        'spouse_genealogical_number',
        'spouse_birth_place',
        'spouse_birth_date',
        'spouse_baptism_place',
        'spouse_baptism_date',
        'spouse_death_place',
        'spouse_death_date',
      ],
      [
        {
          chdr_id: 'VTM-0001',
          principal_chdr_id: 'VTR-0001',
          marriage_order: '1',
          marriage_place: 'Grahamstown',
          marriage_date: '1814-07-10',
          spouse_first_names: 'Magdalena',
          spouse_surname: 'Greyling',
        },
      ],
    ),
    [capeColonyMembers.za_cape_runaways]: encodeUtf8Csv(
      [
        'chdr_id',
        'newspaper',
        'publication_date',
        'name',
        'sex',
        'age',
        'flight_year',
        'flight_month',
        'time_absconded',
        'ethnic_descriptor',
        'presents_as',
        'physical_description',
        'other_description',
        'clothing',
        'items_taken',
        'skill_occupation',
        'intentions',
        'sightings',
        'location',
        'advertiser',
        'reward',
        'full_text',
      ],
      [
        {
          chdr_id: 'RUN-0001',
          newspaper: 'De Zuid Afrikaan',
          publication_date: '1832-05-04',
          name: 'Solomon',
          sex: 'M',
          location: 'Stellenbosch',
          advertiser: 'Neethling JH',
        },
      ],
    ),
    [capeColonyMembers.za_cape_petition_1779]: encodeUtf8Csv(
      ['chdr_id', 'name', 'name_suffix', 'rank', 'note'],
      [{ chdr_id: 'PET-001', name: 'Jacobus van Reenen' }],
    ),
  });
}

function buildEnslavedFixtureGz(): Buffer {
  const itemVal = (id: string) => ({
    snaktype: 'value',
    datavalue: {
      type: 'wikibase-entityid',
      value: { 'entity-type': 'item', 'numeric-id': Number(id.slice(1)), id },
    },
    datatype: 'wikibase-item',
  });
  const strVal = (value: string) => ({
    snaktype: 'value',
    datavalue: { type: 'string', value },
    datatype: 'string',
  });
  const timeVal = (time: string, precision: number) => ({
    snaktype: 'value',
    datavalue: {
      type: 'time',
      value: { time, precision, timezone: 0, before: 0, after: 0 },
    },
    datatype: 'time',
  });
  const props: Array<[string, string, string]> = [
    ['P1', 'wikibase-item', 'instance of'],
    ['P15', 'wikibase-item', 'hasLicenseInfo'],
    ['P17', 'wikibase-item', 'hasParticipantRole'],
    ['P20', 'string', 'hasName'],
    ['P27', 'wikibase-item', 'atPlace'],
    ['P28', 'time', 'date'],
    ['P33', 'wikibase-item', 'hasPersonStatus'],
    ['P39', 'wikibase-item', 'hasInterAgentRelationshipTypeTo'],
    ['P40', 'wikibase-item', 'isRelationshipTo'],
  ];
  const items: Array<[string, string]> = [
    ['Q410', 'Person'],
    ['Q238', 'Event'],
    ['Q301', 'Place'],
    ['Q67', 'Entity with Provenance'],
    ['Q78', 'CC BY 4.0'],
  ];
  const entities: Record<string, unknown>[] = [
    ...props.map(([id, datatype, label]) => ({
      type: 'property',
      id,
      datatype,
      labels: { en: { value: label } },
    })),
    ...items.map(([id, label]) => ({
      type: 'item',
      id,
      labels: { en: { value: label } },
    })),
    {
      type: 'item',
      id: 'Q1209',
      labels: { en: { value: 'Louisiana Inventories' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q67'), rank: 'normal' }],
        P15: [{ mainsnak: itemVal('Q78'), rank: 'normal' }],
      },
    },
    {
      type: 'item',
      id: 'Q900',
      labels: { en: { value: 'Louisiana' } },
      claims: { P1: [{ mainsnak: itemVal('Q301'), rank: 'normal' }] },
    },
    {
      type: 'item',
      id: 'Q950',
      labels: { en: { value: 'Inventory of Catherina' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q238'), rank: 'normal' }],
        P27: [{ mainsnak: itemVal('Q900'), rank: 'normal' }],
        P28: [{ mainsnak: timeVal('+1780-01-01T00:00:00Z', 9), rank: 'normal' }],
      },
    },
    {
      type: 'item',
      id: 'Q1000',
      labels: { en: { value: 'Catherina' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410'), rank: 'normal' }],
        P20: [
          {
            mainsnak: strVal('Catherina'),
            qualifiers: { P18: [itemVal('Q950')] },
            references: [{ snaks: { P6: [itemVal('Q1209')] } }],
            rank: 'normal',
          },
        ],
      },
    },
  ];
  return gzipSync(
    Buffer.from(`[\n${entities.map((e) => JSON.stringify(e)).join(',\n')}\n]\n`, 'utf8'),
  );
}

function buildSsdiZip(file: MirrorFile): Buffer {
  const member = file.members?.[0] ?? 'ssdm1';
  const [ssn, last, first, death, birth] =
    member === 'ssdm2'
      ? ['002112222', 'JONES', 'MARY', '03151990', '04101915']
      : member === 'ssdm3'
        ? ['003113333', 'BROWN', 'JAMES', '07202005', '08121925']
        : ['123456789', 'DOE', 'JOHN', '05012010', '01151920'];
  const line =
    ' ' +
    ssn.padEnd(9, '0').slice(0, 9) +
    last.padEnd(20, ' ').slice(0, 20) +
    ' '.repeat(4) +
    first.padEnd(15, ' ').slice(0, 15) +
    ' '.repeat(15) +
    'V' +
    death.padEnd(8, '0').slice(0, 8) +
    birth.padEnd(8, '0').slice(0, 8) +
    ' '.repeat(19);
  return singleMemberZip(member, Buffer.from(`${line}\n`, 'latin1'));
}

/** The zip archive behind every selected file of one name on a publisher's site. */
function publisherZip(files: readonly MirrorFile[]) {
  const first = files[0];
  if (!first) return zip({});
  if (first.layout === 'de_ww1_casualties') return buildDeWw1FixtureZip();
  if (first.layout === 'nara_genedoc') return buildNaraGenEdocZip();
  if (first.layout === 'nara_passenger') return buildNaraPassengerZip(first);
  if (first.layout === 'nara_irish')
    return singleMemberZip(
      'RG200.FAMIR.Y4651.txt',
      cp1252Lines([
        'KELLY               WMARY                 34 F W         U  3 U                   USA                 S13    4     2483  5 22 1847',
        'CASEY               SJAMES                 4 M CH        U  3 U                   USA                 S13    4     2483  5 25 1848',
        'MCIVER              DELLEN               900 F FMLA      U  3 U                   USA                 S13    4      771  1 15 1846',
        'MCIVER              SJOHN                901 M INF       U  3 U                   USA                 S13    4      771  1 15 1846',
        'MCIVER              RPHILIP              800 M XXX       U  3 U                   USA                 S13    4      771  1 15 1846',
        'MCIVER               ALICE               912 F INF       U  3 U                   USA                 S13    4      771  1 15 1846',
        'BURKE                THOMAS              040 M FMR       U003 U                   USA                 S13  059 00003420 01-16-1848',
        'HEARN                JOHN                 50 M MCHT      U117 U                   USA                 S13  122     1019  6  4 1846',
        'KIRBY                SIMON                28 M CHND      U  3 U                   USA                 T13    4      906  5  4 1846',
        'MORATY               MATHEW              144 M PLGM      U  3 U                   USA                 S13    4      906  5  4 1846',
        'KELLY                JAMES                36 M FEFNDR    U  3 U                   USA                 S09    4      906  5  4 1846',
        'NOLAN                ANN                  30 F CRR       U  3 U                   USA                 S13    4      906  5  4 1846',
      ]),
    );
  if (first.layout === 'nara_army')
    return singleMemberZip(
      'ASNEF.FIN.DAT',
      cp1252Lines([
        '12102964VONNEGUT KURT JR        510972348051142P5T 8   43  40330512216992674163300901.83 ',
        'ONE OR MORE CARDS WERE UNREADABLE AT THIS LOCATION.'.padEnd(89),
        '12102964DE LA CRUZ DOY L        510975124220142PVT 8AC 20 5   05222150026701366 01822.39 ',
        'A-206026SMITHY KATHRYN M        230272364180643AUX 8WAC50 5   02304112259000009 00031.3  ',
        '15086342WITHHELD ARMY           510975124220145PVT 8AC 20 5   05226150026701366 01822.39 ',
        'L+000001HOBBY OVETA C            52253490150542D-  AWAC99 9     999 99999989999 00011.1  ',
        '06145932DESARRO JOSEPH          150070888020939        00 0    1500 00000000001 00251.25 ',
        '13083774RUTLEDGE JAMES H        320213150150243PVT 8NO 02 5   5 000 09920001403 01231.123',
      ]),
    );
  if (first.layout === 'se_medelstad_court') return buildMedelstadZip();
  if (first.layout === 'se_vastra_harad_court') return buildVastraHaradZip();
  if (first.layout.startsWith('za_cape_')) return buildCapeColonyZip();
  if (first.layout === 'us_ssdi') return buildSsdiZip(first);
  return zip(
    Object.fromEntries(
      files.flatMap(({ layout, members = [] }) =>
        members.map((member) => [
          member,
          swedishCsv(layout as Layout, swedishRows[layout as Layout]?.[member] ?? []),
        ]),
      ),
    ),
  );
}

export const omittedMarkers = [
  'WITHHELD ARMY',
  'HOBBY OVETA',
  'DESARRO JOSEPH',
  'RUTLEDGE JAMES',
  'BIRLS-HIDDEN-MAIN',
  'BIRLS-HIDDEN-UPDATE',
  'MN-HIDDEN',
  'OH-HIDDEN',
  'BASQUE-HIDDEN',
  '123456789',
];

function defaultFileBody(file: MirrorFile): string | Buffer {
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
      return csv(file.layout, [
        [
          'Fixture',
          'Person',
          'Maiden',
          '02/22/1928',
          '2012-12-08',
          'St. Paul',
          'WIDOWED (AND NOT REMARRIED)',
          'W',
          'Arthur',
          'Maiden',
          'Late',
          'Spouse',
          'MN-HIDDEN',
        ],
      ]);
    case 'mn_2019':
    case 'mn_modern':
      return csv(file.layout, [['Fixture', 'Person', '2019', 'MN-HIDDEN']]);
    case 'vt':
      return '\ufeffFirstName,LastName,DOD_Year,FatherLastName\r\nFixture,Person,2019,St. George,\r\n';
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
      return csv(file.layout, [
        ['First', 'Bride', '1919'],
        ['MidCentury', 'Bride', '1935'],
        ['Recent', 'Bride', '1942'],
      ]);
    case 'hi_groom':
      return csv(file.layout, [['Second', 'Groom', '1919']]);
    case 'sd':
      return csv(file.layout, [['Fixture', 'Person', '1919', 'Mother', 'Parent']]);
    case 'mo_recent':
    case 'mo_birth_recent':
      return csv(file.layout, [
        ['Fixture', 'Person', file.name.includes('Provisional') ? '2022' : '2021'],
      ]);
    case 'nara_manifest':
      return cp1252Lines([
        '"MID","SHIP","PORT","ARR_DATE"',
        '"00041662","PLATA","902",8/14/1892 0:00:00',
      ]);
    case 'nara_village':
      return cp1252Lines(['VIL,CODE,P', 'HAMBURG,AAAA,']);
    case 'nara_irish_country':
      return cp1252Lines(['003 IRELAND', '117 GREAT BRITAIN']);
    case 'nara_irish_port':
      return cp1252Lines(['004 LIVERPOOL', '059 DUBLIN', '122 PORT AU PRINCE, HAITI', '230 HAITI']);
    case 'nara_irish_manifest':
      return cp1252Lines([
        '00002483 ADAM WRIGHT          006 05-22-1847 122 ',
        '00002483 Unknown              004 05-25-1848 294 ',
        '00003420 MARIANNA             059 01-16-1849 174 ',
        '00001019 HAYTI                230 06-04-1846 002 ',
        '00000771 EXAMPLE              004 01-15-1846 004 ',
        '00000906 EXAMPLE              004 05-04-1846 004 ',
      ]);
    case 'es_basque_civil_war':
      return JSON.stringify([
        {
          Apellidos: 'Etxebarria',
          Batallon: 'Saseta',
          Biografia: 'Fixture bio',
          Causamuerte: 'Combate',
          Edad: '24',
          Estadocivil: 'S',
          Fechafallecimiento: '1937-04-26',
          Fechanacimiento: '1913-02-10',
          Filiacionpoliticasocial: '',
          Fuentes: 'Gogora',
          Lugarfallecimiento: 'Gernika',
          Lugarinhumacion: 'Gernika',
          Municipiodomicilio: 'Bilbao',
          Municipiofallecimiento: 'Gernika',
          Municipionacimiento: 'Bilbao',
          Nombre: 'Aitor',
          Nombrehijos: 'BASQUE-HIDDEN',
          Numhijos: '0',
          Profesion: 'Obrero',
          Provinciadomicilio: 'Bizkaia',
          Provinciafallecimiento: 'Bizkaia',
          Provincianacimiento: 'Bizkaia',
        },
      ]);
    case 'se_ostersund_prison':
      return cp1252Lines(['Abrahamsson el Hägglund;Marcus;47;Lidens sn.;Stöld;79;1868']);
    case 'se_ostersund_hospital':
      return cp1252Lines([
        'NUMMER;INSKRIVNINGSDATUM;FÖRNAMN;EFTERNAMN;ÅLDER;TITEL;FAMILJ;HEMORT, BY;HEMORT, SOCKEN;SJUKDOM;SJUKDOMSBESKRIVNING;SJUKDOMSBEHANDLING;UTSKRIVNINGSDATUM;UTSKRIVNINGSSTATUS;VÅRDTID;ANMÄRKNING;ARKIV;VOLYM',
        '1;1817-08-28;Kerstin;Jonsdotter;18 år;;;Mårdsjön;Stugun;Syfilis;Sår;;1818-01-08;Frisk;133 dagar;;ÖLA/11198;48',
      ]);
    case 'ro_war_dead':
      return buildRomaniaXls();
    case 'enslaved_org':
      return buildEnslavedFixtureGz();
    case 'us_census_1940':
      return buildCensusCatalogParquet();
    case 'us_census_1940_metadata':
      return buildCensusCatalogMetadataJson();
    default:
      return csv(file.layout as Layout, [['Fixture', 'Person', '1919']]);
  }
}

/** Supply synthetic HTTP responses. Only publication tests need to build the entire catalog. */
export function fixtureArchive(...ids: string[]) {
  if (ids.length) {
    const selected = new Set(ids);
    const sources = mirrorSources.filter(({ id }) => selected.has(id));
    if (sources.length !== selected.size) throw new Error(`Unknown fixture source among ${ids}`);
    mirrorSources.splice(0, mirrorSources.length, ...sources);
    mirrorFiles.splice(
      0,
      mirrorFiles.length,
      ...mirrorFiles.filter(({ source }) => selected.has(source)),
    );
  }
  const auxFiles = mirrorSources.flatMap(
    ({ id }) => getSourceHook(id)?.auxiliaryFiles?.(undefined) ?? [],
  );
  const files = [...selectMirrorFiles(), ...auxFiles];
  const bytes = new Map<string, string | Buffer>();
  const direct = new Map<string, string>();
  for (const file of files) {
    if (bytes.has(file.name)) continue;
    const sample = archivalFixture(file, zip) ?? warFixture(file, zip);
    if (sample) {
      bytes.set(file.name, sample);
      // The publisher's signed exports are pinned by the reviewed byte length and digest.
      if (file.item.startsWith('https://')) {
        if (!fixtureIdentities.has(file))
          fixtureIdentities.set(file, { bytes: file.bytes, md5: file.md5 });
        Object.assign(file, { bytes: sample.length, md5: hash('md5', sample) });
      }
      if (file.item.startsWith('https://')) direct.set(publisherFileUrl(file).href, file.name);
      continue;
    }
    const payload = file.members
      ? publisherZip(files.filter(({ name }) => name === file.name))
      : defaultFileBody(file);
    bytes.set(file.name, payload);
    if (file.layout === 'us_census_1940' || file.layout === 'us_census_1940_metadata') {
      const buf = Buffer.from(payload);
      if (!fixtureIdentities.has(file))
        fixtureIdentities.set(file, { bytes: file.bytes, md5: file.md5, sha256: file.sha256 });
      Object.assign(
        file,
        file.layout === 'us_census_1940'
          ? { bytes: buf.length, sha256: hash('sha256', buf) }
          : { bytes: buf.length, md5: hash('md5', buf) },
      );
      direct.set(publisherFileUrl(file).href, file.name);
      if (file.layout === 'us_census_1940') {
        direct.set(`https://us.aws.cdn.hf.co/fixture/${file.name}`, file.name);
      }
    }
  }
  const publisherBases = [
    ...new Set(files.map(({ item }) => item).filter((item) => item.startsWith('https://'))),
  ].map((item) => new URL(item));
  const matchesPublisherUrl = (candidate: URL) =>
    publisherBases.some(
      (base) =>
        candidate.origin === base.origin &&
        (base.pathname.endsWith('/')
          ? candidate.pathname.startsWith(base.pathname)
          : candidate.pathname === base.pathname),
    );
  const downloads: string[] = [];
  /** Files read from a publisher's own site, once to hash a changed file and once to import it. */
  const publisherReads: string[] = [];
  let intercept: ((file: MirrorFile) => Response | undefined) | undefined;
  const fetch = vi.fn((url: URL, options: RequestInit) => {
    if (options.redirect !== 'manual') {
      throw new Error(`Expected manual redirect mode for ${url}, got ${String(options.redirect)}`);
    }
    if (url.origin !== 'https://archive.org') {
      const name = direct.get(url.href) ?? decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
      const stored = bytes.get(name);
      const isHfCdn = url.hostname === 'us.aws.cdn.hf.co' && direct.has(url.href);
      if (stored === undefined || (!isHfCdn && !matchesPublisherUrl(url)))
        throw new Error(`Unknown fixture URL: ${url}`);
      const body = Buffer.from(stored);
      if (url.hostname === 'huggingface.co') {
        return new Response(null, {
          status: 302,
          headers: {
            location: `https://us.aws.cdn.hf.co/fixture/${name}`,
            'x-repo-commit': CENSUS_HF_COMMIT,
            'x-linked-size': String(body.length),
            'x-linked-etag': `"${hash('sha256', body)}"`,
          },
        });
      }
      if (options.method !== 'HEAD') publisherReads.push(name);
      return new Response(options.method === 'HEAD' ? null : body, {
        headers: {
          'content-length': String(body.length),
          'last-modified': 'Wed, 11 Mar 2026 09:00:00 GMT',
        },
      });
    }
    const userAgent = new Headers(options.headers).get('user-agent') ?? '';
    if (!userAgent.includes('genealogy-mcp-server')) {
      throw new Error(`Expected genealogy-mcp-server User-Agent for ${url}, got ${userAgent}`);
    }
    const [, action, item = '', encodedName = ''] = url.pathname.split('/');
    const decodedItem = decodeURIComponent(item);
    const matching = files.filter((file) => file.item === decodedItem);
    const [first] = matching;
    if (!first) throw new Error(`Unknown fixture item: ${item}`);
    if (action === 'metadata') {
      const isDmf = decodedItem === 'DeathMasterFile';
      return Response.json({
        metadata: {
          identifier: first.item,
          publicdate: isDmf ? '2014-02-13T00:00:00Z' : first.date,
          licenseurl: isDmf ? null : 'https://creativecommons.org/publicdomain/mark/1.0/',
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
    const body = bytes.get(file.name);
    return (
      intercept?.(file) ??
      new Response(typeof body === 'string' ? body : body && new Uint8Array(body))
    );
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
