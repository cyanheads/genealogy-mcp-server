/** @fileoverview End-to-end streaming ZIP, strict zero-SSN non-persistence audit, SSA area table, and compact worker tests for US SSDI (#71). */
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { crc32, deflateRawSync } from 'node:zlib';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { defineMirror } from '@cyanheads/mcp-ts-core/mirror';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordSchema } from '../../src/services/genealogy/records.js';
import { formatData } from '../../src/services/genealogy/tool-fields.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import { readMirrorRows } from '../../src/services/mirror/mirror-reader.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { verifiedFileStats, verifySourceFiles } from '../../src/services/mirror/mirror-sync.js';
import { parseSsdiLine } from '../../src/services/mirror/us-ssdi/parse-line.js';
import {
  usSsdiFiles,
  usSsdiHook,
  usSsdiSource,
  usSsdiTraits,
} from '../../src/services/mirror/us-ssdi/source.js';
import {
  areaNumberToStateCode,
  resolveSsaStateCodes,
  stateLabelByCode,
} from '../../src/services/mirror/us-ssdi/ssa-areas.js';
import { buildSsdiQuery } from '../../src/services/mirror/us-ssdi/ssdi-store.js';
import { executeSsdiSearchQuery } from '../../src/services/mirror/us-ssdi/ssdi-worker.js';
import { failingStream, partialResponse } from './stream-helpers.js';

interface SsdiFixtureRow {
  birth: string;
  death: string;
  first: string;
  last: string;
  middle?: string;
  proof?: ' ' | 'V' | 'P';
  ssn: string;
  suffix?: string;
}

/** Build an exact 100-byte + LF SSA Death Master File line matching the verified May 2013 layout. */
function formatDmfLine(row: SsdiFixtureRow): string {
  const line =
    ' ' +
    row.ssn.padEnd(9, '0').slice(0, 9) +
    row.last.padEnd(20, ' ').slice(0, 20) +
    (row.suffix ?? '').padEnd(4, ' ').slice(0, 4) +
    row.first.padEnd(15, ' ').slice(0, 15) +
    (row.middle ?? '').padEnd(15, ' ').slice(0, 15) +
    (row.proof ?? ' ') +
    row.death.padEnd(8, '0').slice(0, 8) +
    row.birth.padEnd(8, '0').slice(0, 8) +
    ' '.repeat(19);
  if (line.length !== 100) throw new Error(`Fixture line length ${line.length} !== 100`);
  return `${line}\n`;
}

/** Build a valid single-member deflated ZIP archive with exact CRC-32 and central directory. */
function buildSingleMemberZip(memberName: string, uncompressed: Buffer): Buffer {
  const compressed = deflateRawSync(uncompressed);
  const checksum = crc32(uncompressed) >>> 0;
  const nameBuf = Buffer.from(memberName, 'utf8');

  const lfh = Buffer.alloc(30);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(0, 6);
  lfh.writeUInt16LE(8, 8);
  lfh.writeUInt32LE(checksum, 14);
  lfh.writeUInt32LE(compressed.length, 18);
  lfh.writeUInt32LE(uncompressed.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  lfh.writeUInt16LE(0, 28);

  const cdOffset = lfh.length + nameBuf.length + compressed.length;
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(0, 8);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(checksum, 16);
  cd.writeUInt32LE(compressed.length, 20);
  cd.writeUInt32LE(uncompressed.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);

  const cdSize = cd.length + nameBuf.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([lfh, nameBuf, compressed, cd, nameBuf, eocd]);
}

function makeZipFile(
  archiveName: string,
  memberName: string,
  rows: readonly SsdiFixtureRow[],
): { archive: Buffer; file: MirrorFile } {
  const text = rows.map(formatDmfLine).join('');
  const archive = buildSingleMemberZip(memberName, Buffer.from(text, 'latin1'));
  const md5 = createHash('md5').update(archive).digest('hex');
  return {
    archive,
    file: {
      source: 'us_ssdi',
      item: 'DeathMasterFile',
      name: archiveName,
      date: '2013-05-31',
      bytes: archive.length,
      md5,
      layout: 'ny', // ignored by usSsdiHook.createSync
      members: [memberName],
    },
  };
}

/** Distinctive synthetic 9-digit SSN sentinels (plus their 6-digit tails) audited for zero persistence. */
const fixtureRowsFile0: SsdiFixtureRow[] = [
  // New Hampshire (001), partial death date (12001975), full birth date, blank proof
  { ssn: '001889900', last: 'MUZZEY', first: 'GRACE', death: '12001975', birth: '04161902' },
  // Washington (531), verified 'V' proof, middle initial, full dates
  {
    ssn: '531987654',
    last: 'DREW',
    first: 'LEON',
    middle: 'R',
    proof: 'V',
    death: '08301987',
    birth: '06141908',
  },
  // Pacific Territories (586), proven_by_certificate 'P' proof, suffix 'SR'
  {
    ssn: '586112233',
    last: 'CUSHING',
    suffix: 'SR',
    first: 'ROBERT',
    middle: 'J',
    proof: 'P',
    death: '06081994',
    birth: '10181901',
  },
  // Railroad Retirement Board (700), empty birth date (00000000)
  { ssn: '700445566', last: 'MCDONNELL', first: 'ALLEN', death: '12001946', birth: '00000000' },
  // Enumeration at Entry (729), year-only birth date (00001975)
  {
    ssn: '729556677',
    last: 'VALDEZ',
    first: 'ELENA',
    proof: 'V',
    death: '05112010',
    birth: '00001975',
  },
  // Unassigned/randomized ranges -> issuing_state MUST be omitted
  { ssn: '734667788', last: 'RANDOMA', first: 'ALEX', death: '03012013', birth: '01011980' },
  { ssn: '000123789', last: 'ZEROPREFIX', first: 'SAM', death: '01011990', birth: '01011920' },
  { ssn: '666234890', last: 'SIXPREFIX', first: 'PAT', death: '01011991', birth: '01011921' },
  { ssn: '773345901', last: 'HIGHRANDOM', first: 'KIM', death: '04152013', birth: '02021985' },
  { ssn: '901456012', last: 'NINEPREFIX', first: 'LEE', death: '04152013', birth: '03031986' },
  // Randomization birth-date boundary: 2011-06-25 omitted, 2011-06-24 kept!
  { ssn: '050912345', last: 'INFANT', first: 'AFTERCUT', death: '05012013', birth: '06252011' },
  { ssn: '050912346', last: 'INFANT', first: 'BEFORECUT', death: '05012013', birth: '06242011' },
];

const fixtureRowsFile1: SsdiFixtureRow[] = [
  // Shared area 232 (NC or WV), shared area 580 (VI or PR), DC (577), Hawaii overflow (750), multi-part surname
  { ssn: '232567123', last: 'SMITH', first: 'JOHN', death: '03151995', birth: '07041925' },
  { ssn: '580678234', last: 'SMITH', first: 'MARIA', death: '09202002', birth: '11121930' },
  { ssn: '577789345', last: 'SMITH', first: 'ARTHUR', death: '02011988', birth: '05191915' },
  { ssn: '750890456', last: 'SMITH', first: 'KEONI', death: '11302012', birth: '08081960' },
  { ssn: '010991122', last: "O'BRIEN", first: 'PATRICK', death: '04102005', birth: '03171935' },
  { ssn: '050778899', last: 'WEISS', first: 'HANS', death: '05101999', birth: '03121920' },
];

const allSentinels = [...fixtureRowsFile0, ...fixtureRowsFile1].map((r) => r.ssn);

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'genealogy-ssdi-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('us_ssdi metadata & SSA area-number table', () => {
  it('exposes exact verified IA archive metadata, descriptor, traits, and disclosure', () => {
    expect(usSsdiSource.id).toBe('us_ssdi');
    expect(usSsdiSource.country).toEqual(['US']);
    expect(usSsdiSource.kind).toBe('death');
    expect(usSsdiSource.as_of).toBe('2013-05-31');
    expect(usSsdiSource.source_rows).toBe(87_735_016);
    expect(usSsdiSource.description).toContain('June 25, 2011');
    expect(usSsdiSource.place_filter).toContain('issuing_state');
    expect(usSsdiTraits).toMatchObject({
      pageLimit: 1200,
      group: 'death',
      window: 'death',
      historical: false,
    });
    expect(usSsdiFiles).toHaveLength(3);
    expect(usSsdiFiles.reduce((sum, f) => sum + f.bytes, 0)).toBe(1_678_973_990);
    expect(usSsdiFiles.map((f) => f.md5)).toEqual([
      'b3eb4a1f67aef4134edab3be4f3cdc2b',
      'ac1c3d04af2431266a7111de8bddd194',
      'fe8115d3e946f5374d8d7a8d5089d24b',
    ]);
  });

  it('maps every historical pre-2011 SSA area range and omits unassigned/randomized ranges', () => {
    expect(stateLabelByCode(areaNumberToStateCode(1))).toBe('New Hampshire');
    expect(stateLabelByCode(areaNumberToStateCode(3))).toBe('New Hampshire');
    expect(stateLabelByCode(areaNumberToStateCode(50))).toBe('New York');
    expect(stateLabelByCode(areaNumberToStateCode(232))).toBe('North Carolina or West Virginia');
    expect(stateLabelByCode(areaNumberToStateCode(233))).toBe('West Virginia');
    expect(stateLabelByCode(areaNumberToStateCode(237))).toBe('North Carolina');
    expect(stateLabelByCode(areaNumberToStateCode(531))).toBe('Washington');
    expect(stateLabelByCode(areaNumberToStateCode(577))).toBe('District of Columbia');
    expect(stateLabelByCode(areaNumberToStateCode(580))).toBe('U.S. Virgin Islands or Puerto Rico');
    expect(stateLabelByCode(areaNumberToStateCode(581))).toBe('Puerto Rico');
    expect(stateLabelByCode(areaNumberToStateCode(586))).toBe('Pacific Territories');
    expect(stateLabelByCode(areaNumberToStateCode(602))).toBe('California');
    expect(stateLabelByCode(areaNumberToStateCode(665))).toBe('Louisiana');
    expect(stateLabelByCode(areaNumberToStateCode(667))).toBe('Georgia');
    expect(stateLabelByCode(areaNumberToStateCode(699))).toBe('Virginia');
    expect(stateLabelByCode(areaNumberToStateCode(700))).toBe('Railroad Retirement Board');
    expect(stateLabelByCode(areaNumberToStateCode(728))).toBe('Railroad Retirement Board');
    expect(stateLabelByCode(areaNumberToStateCode(729))).toBe('Enumeration at Entry');
    expect(stateLabelByCode(areaNumberToStateCode(733))).toBe('Enumeration at Entry');
    expect(stateLabelByCode(areaNumberToStateCode(750))).toBe('Hawaii');
    expect(stateLabelByCode(areaNumberToStateCode(755))).toBe('Mississippi');
    expect(stateLabelByCode(areaNumberToStateCode(763))).toBe('Tennessee');
    expect(stateLabelByCode(areaNumberToStateCode(765))).toBe('Arizona');
    expect(stateLabelByCode(areaNumberToStateCode(772))).toBe('Florida');

    // Unassigned / randomized / permanently invalid prefixes MUST return 0 (omitted)
    for (const omitted of [0, 666, 734, 749, 773, 899, 900, 999, -1, 1000]) {
      expect(areaNumberToStateCode(omitted), `area ${omitted}`).toBe(0);
    }

    // Place resolution covers abbreviations, full names, shared codes, territories, and non-state programs
    expect(resolveSsaStateCodes('NH')).toEqual([29]);
    expect(resolveSsaStateCodes('New Hampshire, USA')).toEqual([29]);
    expect(resolveSsaStateCodes('NC')).toEqual([33, 54]);
    expect(resolveSsaStateCodes('West Virginia')).toEqual([48, 54]);
    expect(resolveSsaStateCodes('PR')).toEqual([52, 53]);
    expect(resolveSsaStateCodes('USVI')).toEqual([53]);
    expect(resolveSsaStateCodes('Guam')).toEqual([55]);
    expect(resolveSsaStateCodes('Railroad Retirement Board')).toEqual([56]);
    expect(resolveSsaStateCodes('Enumeration at Entry')).toEqual([57]);
    expect(resolveSsaStateCodes('Seattle')).toEqual([]);
  });
});

describe('us_ssdi end-to-end build, zero-SSN sentinel audit, and worker queries', () => {
  it('streams ZIPs into compact columnar SQLite, persists ZERO SSN bytes anywhere, and queries via ssdi-worker subprocess', async () => {
    const zip0 = makeZipFile('Death Master File 31 May 2013 ssdm1.zip', 'ssdm1', fixtureRowsFile0);
    const zip1 = makeZipFile('Death Master File 31 May 2013 ssdm2.zip', 'ssdm2', fixtureRowsFile1);
    const archives = new Map<string, Buffer>([
      [zip0.file.name, zip0.archive],
      [zip1.file.name, zip1.archive],
    ]);

    vi.stubGlobal(
      'fetch',
      vi.fn((url: URL) => {
        const name = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
        const body = archives.get(name);
        if (!body) throw new Error(`Unexpected URL: ${url.href}`);
        // Stream in small chunks to verify O(1)-memory ZIP + fixed-width streaming across boundaries
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const step = 113;
            for (let i = 0; i < body.length; i += step) {
              controller.enqueue(body.subarray(i, Math.min(i + step, body.length)));
            }
            controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }),
    );

    const dir = await makeTempDir();
    const dbPath = join(dir, 'us_ssdi.sqlite');
    const store = usSsdiHook.createStore!(dbPath);
    try {
      const sync = usSsdiHook.createSync!({
        auxiliaryFiles: [],
        cutoff: undefined,
        descriptor: usSsdiSource,
        files: [zip0.file, zip1.file],
        store,
      });
      await defineMirror({ name: 'us_ssdi', store, sync }).runSync({
        mode: 'init',
        signal: new AbortController().signal,
      });

      const expectedTotal = fixtureRowsFile0.length + fixtureRowsFile1.length;
      expect(await store.count()).toBe(expectedTotal);
      expect(verifiedFileStats((await store.readState()).checkpoint)).toEqual([
        { input: fixtureRowsFile0.length, accepted: fixtureRowsFile0.length },
        { input: fixtureRowsFile1.length, accepted: fixtureRowsFile1.length },
      ]);
      await usSsdiHook.verifyStore!(store, 'us_ssdi', expectedTotal, true);
    } finally {
      await store.close();
    }

    // MANDATORY ZERO-SSN SENTINEL AUDIT across every file in the directory (DB, WAL, SHM, staging)
    const dirEntries = await readdir(dir);
    expect(dirEntries.some((name) => name.endsWith('.zip') || name.endsWith('.txt'))).toBe(false);
    for (const entry of dirEntries) {
      const raw = await readFile(join(dir, entry));
      for (const ssn of allSentinels) {
        expect(raw.includes(Buffer.from(ssn, 'ascii')), `${entry} contains SSN ${ssn}`).toBe(false);
        // Also check 6-digit group+serial tail never appears anywhere on disk
        const tail = ssn.slice(3);
        expect(raw.includes(Buffer.from(tail, 'ascii')), `${entry} contains tail ${tail}`).toBe(
          false,
        );
      }
    }

    // Verify compact schema has NO body JSON column and query plan uses FTS5 + INTEGER PRIMARY KEY
    {
      using db = new DatabaseSync(dbPath, { readOnly: true });
      const cols = (
        db.prepare("SELECT name FROM pragma_table_info('records')").all() as Array<{ name: string }>
      ).map((r) => r.name);
      expect(cols).toEqual([
        'id',
        'last_name',
        'first_name',
        'middle_name',
        'suffix',
        'death_date',
        'birth_date',
        'state_code',
        'proof_code',
      ]);
      expect(cols).not.toContain('body');
      const plan = db
        .prepare(
          'EXPLAIN QUERY PLAN SELECT records.id FROM records_fts CROSS JOIN records ON records.id = records_fts.rowid WHERE records_fts MATCH ? AND records.birth_date >= ? AND records.state_code = ?',
        )
        .all('last_name : "smith"', 19000000, 51) as Array<{ detail: string }>;
      const planText = plan.map((p) => p.detail).join('\n');
      expect(planText).toContain('records_fts');
      expect(planText).toContain('INTEGER PRIMARY KEY');
      expect(planText).not.toContain('json_extract');
    }

    const signal = new AbortController().signal;
    const request = (query: Partial<Parameters<typeof buildSsdiQuery>[0]>) =>
      usSsdiHook.buildQuery!({ source: 'us_ssdi', limit: 20, offset: 0, ...query }, dbPath);
    // The worker's own query function in-process. One case below also goes through the subprocess.
    const runSearch = (query: Parameters<typeof request>[0]) =>
      executeSsdiSearchQuery(JSON.parse(JSON.stringify(request(query))));

    // 1. Partial death date (12001975), New Hampshire, blank proof, file_index 0
    const muzzeyQuery = { last_name: 'Muzzey', place: 'NH' };
    const muzzey = await readMirrorRows(request(muzzeyQuery), signal, usSsdiHook.workerPath);
    expect(runSearch(muzzeyQuery)).toEqual(muzzey);
    expect(muzzey.total).toBe(1);
    expect(muzzey.rows[0]?.file_index).toBe(0);
    expect(muzzey.rows[0]?.duplicate_file_index).toBeNull();
    const muzzeyRec = recordSchema.parse(JSON.parse(muzzey.rows[0]!.body));
    expect(muzzeyRec).toEqual({
      record_type: 'death',
      persons: [{ name: 'GRACE MUZZEY', role: 'decedent' }],
      event_date: { raw: '12001975', year: 1975, month: 12 },
      details: {
        birth_date: { raw: '04161902', year: 1902, month: 4, day: 16 },
        issuing_state: 'New Hampshire',
      },
    });
    // Response and formatData output carry zero SSNs
    const formattedMuzzey = formatData(muzzeyRec)[0]?.text ?? '';
    expect(formattedMuzzey).toContain('GRACE MUZZEY');
    expect(formattedMuzzey).toContain('New Hampshire');
    for (const ssn of allSentinels) expect(formattedMuzzey).not.toContain(ssn);

    // 2. Verified 'V' proof, Washington, middle name
    const drew = runSearch({ first_name: 'Leon', last_name: 'Drew', place: 'Washington' });
    expect(drew.total).toBe(1);
    expect(recordSchema.parse(JSON.parse(drew.rows[0]!.body))).toEqual({
      record_type: 'death',
      persons: [{ name: 'LEON R DREW', role: 'decedent' }],
      event_date: { raw: '08301987', year: 1987, month: 8, day: 30 },
      details: {
        birth_date: { raw: '06141908', year: 1908, month: 6, day: 14 },
        issuing_state: 'Washington',
        proof: 'verified',
        proof_code: 'V',
      },
    });

    // 3. Proven by certificate 'P' proof, Pacific Territories (586), suffix 'SR'
    const cushing = runSearch({ last_name: 'Cushing', place: 'Guam' });
    expect(cushing.total).toBe(1);
    expect(recordSchema.parse(JSON.parse(cushing.rows[0]!.body))).toEqual({
      record_type: 'death',
      persons: [{ name: 'ROBERT J CUSHING SR', role: 'decedent' }],
      event_date: { raw: '06081994', year: 1994, month: 6, day: 8 },
      details: {
        birth_date: { raw: '10181901', year: 1901, month: 10, day: 18 },
        issuing_state: 'Pacific Territories',
        proof: 'proven_by_certificate',
        proof_code: 'P',
      },
    });

    // 4. Railroad Retirement Board (700) + omitted empty birth date (00000000) + birth_year_to excludes empty birth dates
    const mcdonnell = runSearch({
      last_name: 'McDonnell',
      place: 'Railroad Retirement Board',
    });
    expect(mcdonnell.total).toBe(1);
    const mcRec = recordSchema.parse(JSON.parse(mcdonnell.rows[0]!.body));
    expect(mcRec.details.birth_date).toBeUndefined();
    expect(mcRec.details.issuing_state).toBe('Railroad Retirement Board');
    expect(runSearch({ last_name: 'McDonnell', birth_year_to: 2000 })).toEqual({
      total: 0,
      rows: [],
    });
    expect(runSearch({ last_name: 'Muzzey', year_from: 1975, year_to: 1975 })).toMatchObject({
      total: 1,
    });
    expect(runSearch({ last_name: 'Muzzey', year_from: 1976 })).toEqual({
      total: 0,
      rows: [],
    });

    // 5. Enumeration at Entry (729) + year-only birth date (00001975)
    const valdez = runSearch({ last_name: 'Valdez', place: 'Enumeration at Entry' });
    expect(valdez.total).toBe(1);
    expect(recordSchema.parse(JSON.parse(valdez.rows[0]!.body)).details).toMatchObject({
      birth_date: { raw: '00001975', year: 1975 },
      issuing_state: 'Enumeration at Entry',
      proof: 'verified',
      proof_code: 'V',
    });

    // 6. Unassigned / randomized prefixes omit issuing_state completely
    for (const last of ['RANDOMA', 'ZEROPREFIX', 'SIXPREFIX', 'HIGHRANDOM', 'NINEPREFIX']) {
      const res = runSearch({ last_name: last });
      expect(res.total, last).toBe(1);
      expect(
        recordSchema.parse(JSON.parse(res.rows[0]!.body)).details.issuing_state,
      ).toBeUndefined();
    }

    // 7. June 25, 2011 birth-date randomization cutoff (2011-06-25 omitted, 2011-06-24 kept)
    const infants = runSearch({ last_name: 'Infant' });
    expect(infants.total).toBe(2);
    const infantRecs = infants.rows.map((r) => recordSchema.parse(JSON.parse(r.body)));
    expect(
      infantRecs.find((r) => r.persons[0]?.name.includes('AFTERCUT'))?.details.issuing_state,
    ).toBeUndefined();
    expect(
      infantRecs.find((r) => r.persons[0]?.name.includes('BEFORECUT'))?.details.issuing_state,
    ).toBe('New York');

    // 8. Multi-file rowid file_index = 1, shared area 232 (NC/WV), shared area 580 (VI/PR), integer birth/death year filters & paging
    const allSmiths = runSearch({ last_name: 'Smith', limit: 2, offset: 1 });
    expect(allSmiths.total).toBe(4);
    expect(allSmiths.rows).toHaveLength(2);
    expect(allSmiths.rows.every((r) => r.file_index === 1)).toBe(true);

    const smithNC = runSearch({ last_name: 'Smith', place: 'NC' });
    const smithWV = runSearch({ last_name: 'Smith', place: 'West Virginia' });
    expect(smithNC.total).toBe(1);
    expect(smithWV.total).toBe(1);
    expect(recordSchema.parse(JSON.parse(smithNC.rows[0]!.body)).details.issuing_state).toBe(
      'North Carolina or West Virginia',
    );

    const smithVI = runSearch({ last_name: 'Smith', place: 'VI' });
    const smithPR = runSearch({ last_name: 'Smith', place: 'Puerto Rico' });
    expect(smithVI.total).toBe(1);
    expect(smithPR.total).toBe(1);

    const smithByYears = runSearch({
      last_name: 'Smith',
      year_from: 1990,
      year_to: 2010,
      birth_year_from: 1920,
      birth_year_to: 1929,
    });
    expect(smithByYears.total).toBe(1);
    expect(recordSchema.parse(JSON.parse(smithByYears.rows[0]!.body)).persons[0]?.name).toBe(
      'JOHN SMITH',
    );

    // Multi-part apostrophe surname search
    const obrien = runSearch({ last_name: "O'Brien" });
    expect(obrien.total).toBe(1);
    expect(recordSchema.parse(JSON.parse(obrien.rows[0]!.body)).persons[0]?.name).toBe(
      "PATRICK O'BRIEN",
    );

    // German ß/ẞ query folds to ASCII ss against SSDI
    for (const last_name of ['Weiß', 'WEIẞ', 'Weiss']) {
      const weiss = runSearch({ last_name });
      expect(weiss.total, last_name).toBe(1);
      expect(recordSchema.parse(JSON.parse(weiss.rows[0]!.body)).persons[0]?.name).toBe(
        'HANS WEISS',
      );
    }
    expect(runSearch({ last_name: 'Weis' })).toEqual({ total: 0, rows: [] });
    expect(runSearch({ last_name: "Ø'Brien" })).toEqual(obrien);
    expect(runSearch({ first_name: 'Jøhn', last_name: 'Smiþ', place: 'Norþ Carolina' })).toEqual(
      smithNC,
    );

    // Boundaries: unrecognized place, offset past end, empty result, invalid input
    expect(runSearch({ last_name: 'Smith', place: 'Atlantis' })).toEqual({
      total: 0,
      rows: [],
    });
    expect(runSearch({ last_name: 'Smith', limit: 10, offset: 50 })).toEqual({
      total: 4,
      rows: [],
    });
    expect(() =>
      buildSsdiQuery({ source: 'us_ssdi', last_name: '---', limit: 10, offset: 0 }, dbPath),
    ).toThrow(/letter or number/);
    expect(() => buildSsdiQuery({ source: 'us_ssdi', limit: 10, offset: 0 }, dbPath)).toThrow(
      /first_name or last_name/,
    );

    // Post-2011 randomization search notice
    const hawaiiSmith = recordSchema.parse(
      JSON.parse(runSearch({ last_name: 'Smith', place: 'HI' }).rows[0]!.body),
    );
    const notices = usSsdiHook.extraNotices!(
      { source: 'us_ssdi', last_name: 'Smith', year_to: 2013, limit: 10, offset: 0 },
      [hawaiiSmith],
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('25 June 2011');
  }, 30_000);

  it('rejects malformed fixed-width lines without ever leaking SSNs in error messages or causes', () => {
    const sentinel = '531987654';
    const validLine = formatDmfLine({
      ssn: sentinel,
      last: 'DREW',
      first: 'LEON',
      death: '08301987',
      birth: '06141908',
    }).slice(0, 100);

    const badCases: Array<[string, Buffer]> = [
      ['wrong length', Buffer.from(validLine.slice(0, 99), 'latin1')],
      ['bad record type', Buffer.from(`A${validLine.slice(1)}`, 'latin1')],
      ['non-digit SSN', Buffer.from(` 53198765X${validLine.slice(10)}`, 'latin1')],
      ['bad proof code', Buffer.from(`${validLine.slice(0, 64)}Z${validLine.slice(65)}`, 'latin1')],
      [
        'bad death date',
        Buffer.from(`${validLine.slice(0, 65)}12XX1975${validLine.slice(73)}`, 'latin1'),
      ],
      [
        'bad birth date',
        Buffer.from(`${validLine.slice(0, 73)}XXXX1908${validLine.slice(81)}`, 'latin1'),
      ],
    ];

    for (const [label, buf] of badCases) {
      let caught: unknown;
      try {
        parseSsdiLine(buf, 0, 1);
      } catch (err) {
        caught = err;
      }
      expect(caught, label).toBeInstanceOf(SourceIdentityError);
      const err = caught as Error;
      expect(err.message, `${label} message leak`).not.toContain(sentinel);
      expect(err.message, `${label} tail leak`).not.toContain('987654');
      expect(err.cause, `${label} cause`).toBeUndefined();
    }
  });

  it('resumes cleanly across file boundaries and rejects wrong ZIP member or digest', async () => {
    const zip0 = makeZipFile('Death Master File 31 May 2013 ssdm1.zip', 'ssdm1', fixtureRowsFile0);
    const zip1 = makeZipFile('Death Master File 31 May 2013 ssdm2.zip', 'ssdm2', fixtureRowsFile1);
    const archives = new Map<string, Buffer>([
      [zip0.file.name, zip0.archive],
      [zip1.file.name, zip1.archive],
    ]);
    const fetches: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: URL) => {
        const name = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
        fetches.push(name);
        const body = archives.get(name);
        if (!body) throw new Error(`Unexpected URL: ${url.href}`);
        return new Response(body, { status: 200 });
      }),
    );

    const dir = await makeTempDir();
    const dbPath = join(dir, 'us_ssdi_resume.sqlite');
    const store = usSsdiHook.createStore!(dbPath);
    try {
      // Abort right after File 0 commits its checkpoint
      const baseSync = usSsdiHook.createSync!({
        auxiliaryFiles: [],
        cutoff: undefined,
        descriptor: usSsdiSource,
        files: [zip0.file, zip1.file],
        store,
      });
      const interrupt = new AbortController();
      await expect(
        defineMirror({
          name: 'us_ssdi',
          store,
          async *sync(ctx) {
            for await (const page of baseSync(ctx)) {
              yield page;
              if (page.checkpoint) interrupt.abort();
            }
          },
        }).runSync({ mode: 'init', signal: interrupt.signal }),
      ).rejects.toHaveProperty('name', 'AbortError');
      expect(await store.count()).toBe(fixtureRowsFile0.length);
      expect(fetches).toEqual([zip0.file.name]);

      // Resume continues at File 1 without re-fetching File 0
      await defineMirror({ name: 'us_ssdi', store, sync: baseSync }).runSync({
        mode: 'init',
        signal: new AbortController().signal,
      });
      expect(fetches).toEqual([zip0.file.name, zip1.file.name]);
      const expectedTotal = fixtureRowsFile0.length + fixtureRowsFile1.length;
      expect(await store.count()).toBe(expectedTotal);
      await usSsdiHook.verifyStore!(store, 'us_ssdi', expectedTotal, true);
    } finally {
      await store.close();
    }

    // Wrong member name inside ZIP fails with SourceIdentityError
    const badMemberStore = usSsdiHook.createStore!(join(dir, 'bad_member.sqlite'));
    try {
      const badFile: MirrorFile = { ...zip0.file, members: ['wrong_member'] };
      const badSync = usSsdiHook.createSync!({
        auxiliaryFiles: [],
        cutoff: undefined,
        descriptor: usSsdiSource,
        files: [badFile],
        store: badMemberStore,
      });
      await expect(
        defineMirror({ name: 'us_ssdi', store: badMemberStore, sync: badSync }).runSync({
          mode: 'init',
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(SourceIdentityError);
    } finally {
      await badMemberStore.close();
    }

    // Incomplete compact SSDI store fails with typed InternalError (not auto-classified ValidationError)
    const incompleteStore = usSsdiHook.createStore!(join(dir, 'incomplete_ssdi.sqlite'));
    try {
      let caught: unknown;
      try {
        await usSsdiHook.verifyStore!(incompleteStore, 'us_ssdi', 1, false);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(McpError);
      expect((caught as McpError).code).toBe(JsonRpcErrorCode.InternalError);
    } finally {
      await incompleteStore.close();
    }
  });

  it('resumes streaming us_ssdi ZIP mid-deflate across d1/d2 via Range without restarting decompression (#92)', async () => {
    const dir = await makeTempDir();
    const dbPath = join(dir, 'us_ssdi_range.sqlite');
    const store = usSsdiHook.createStore!(dbPath);
    const failStore = usSsdiHook.createStore!(join(dir, 'us_ssdi_fail.sqlite'));
    // Initialize SQLite handles before enabling fake timers so native I/O does not race timer stepping.
    await store.readState();
    await failStore.readState();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const advanceUntilSettled = async <T>(promise: Promise<T>): Promise<T> => {
      let settled = false;
      const tracked = promise.finally(() => {
        settled = true;
      });
      while (!settled) {
        if (vi.getTimerCount() > 0) {
          await vi.advanceTimersByTimeAsync(1_000);
        } else {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
      return await tracked;
    };
    try {
      const zip0 = makeZipFile(
        'Death Master File 31 May 2013 ssdm1.zip',
        'ssdm1',
        fixtureRowsFile0,
      );
      const cut1 = 18; // inside local file header
      const cut2 = Math.floor(zip0.archive.length / 2); // mid raw-deflate payload
      const cut3 = zip0.archive.length - 25; // inside central directory trailer
      const cuts = [cut1, cut2, cut3];
      const requests: Array<{ host: string; range: string | null }> = [];

      vi.stubGlobal(
        'fetch',
        vi.fn((input: URL | string, init?: RequestInit) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.hostname === 'archive.org' && url.pathname === '/metadata/DeathMasterFile') {
            return Response.json({
              d1: 'ia601604.us.archive.org',
              d2: 'ia801604.us.archive.org',
              dir: '/10/items/DeathMasterFile',
              metadata: {
                identifier: 'DeathMasterFile',
                publicdate: '2014-02-13 07:22:34',
                licenseurl: null,
              },
              files: [
                {
                  name: zip0.file.name,
                  size: String(zip0.file.bytes),
                  md5: zip0.file.md5,
                },
              ],
            });
          }
          const range = new Headers(init?.headers).get('range');
          requests.push({ host: url.hostname, range });
          const idx = requests.length - 1;
          const start = idx === 0 ? 0 : (cuts[idx - 1] ?? 0);
          const end = cuts[idx];
          if (end !== undefined) {
            return new Response(
              failingStream(zip0.archive.subarray(start, end)),
              idx === 0
                ? { status: 200, headers: { 'content-length': String(zip0.archive.length) } }
                : {
                    status: 206,
                    headers: {
                      'content-range': `bytes ${start}-${zip0.archive.length - 1}/${zip0.archive.length}`,
                      'content-length': String(zip0.archive.length - start),
                    },
                  },
            );
          }
          return partialResponse(zip0.archive, start);
        }),
      );

      const [verified] = await verifySourceFiles([zip0.file], new AbortController().signal);
      const sync = usSsdiHook.createSync!({
        auxiliaryFiles: [],
        cutoff: undefined,
        descriptor: usSsdiSource,
        files: [verified!],
        store,
      });

      const syncPromise = defineMirror({ name: 'us_ssdi', store, sync }).runSync({
        mode: 'init',
        signal: new AbortController().signal,
      });
      await advanceUntilSettled(syncPromise);

      expect(requests).toEqual([
        { host: 'ia601604.us.archive.org', range: null },
        { host: 'ia801604.us.archive.org', range: `bytes=${cut1}-` },
        { host: 'ia601604.us.archive.org', range: `bytes=${cut2}-` },
        { host: 'ia801604.us.archive.org', range: `bytes=${cut3}-` },
      ]);
      expect(await store.count()).toBe(fixtureRowsFile0.length);
      await usSsdiHook.verifyStore!(store, 'us_ssdi', fixtureRowsFile0.length, true);

      // Verify createSsdiSync does NOT duplicate outer retries for archive.org files (3 attempts, not 9).
      let failCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          failCalls++;
          return new Response(null, { status: 503, headers: { 'retry-after': '0' } });
        }),
      );
      const failSync = usSsdiHook.createSync!({
        auxiliaryFiles: [],
        cutoff: undefined,
        descriptor: usSsdiSource,
        files: [verified!],
        store: failStore,
      });
      const failPromise = defineMirror({ name: 'us_ssdi', store: failStore, sync: failSync })
        .runSync({ mode: 'init', signal: new AbortController().signal })
        .catch((e: unknown) => e);
      expect(await advanceUntilSettled(failPromise)).toBeInstanceOf(Error);
      expect(failCalls).toBe(3);
    } finally {
      vi.useRealTimers();
      await failStore.close();
      await store.close();
    }
  });
});
