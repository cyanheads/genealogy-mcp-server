/** @fileoverview NARA passenger arrival mirror modules: code tables, row projection, store sync, and FTS queries. */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { crc32, deflateRawSync } from 'node:zlib';
import { defineMirror } from '@cyanheads/mcp-ts-core/mirror';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordSchema } from '../../src/services/genealogy/records.js';
import { formatData } from '../../src/services/genealogy/tool-fields.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import { executeSearchQuery } from '../../src/services/mirror/mirror-query-worker.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { sourceStore, verifyStore } from '../../src/services/mirror/mirror-store.js';
import { mirrorSync, verifiedFileStats } from '../../src/services/mirror/mirror-sync.js';
import {
  manifestTokens,
  nameTokens,
  shipTokens,
  surnameIndex,
} from '../../src/services/mirror/name-tokens.js';
import {
  type NaraSourceId,
  naraAuxiliaryFiles,
  naraFiles,
  naraHooks,
  naraSeveralPlaces,
  naraSources,
  naraTraits,
  parseNaraAge,
  projectNaraRow,
} from '../../src/services/mirror/nara/arrivals.js';
import {
  loadNaraReferenceTables,
  naraAccession,
  naraCodeTableSignatures,
  naraLayoutSignatures,
  parseGenEdocArchive,
  parseManifestHeaders,
  parseNaraArrivalDate,
  parseVillageVariants,
  resolveArrivalPort,
} from '../../src/services/mirror/nara/code-tables.js';
import { publisherFileUrl } from '../../src/services/mirror/publisher-files.js';

const signal = () => new AbortController().signal;

/** Build a valid single- or multi-member deflated ZIP archive with IEEE CRC-32 checksums. */
function buildZip(members: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, body] of Object.entries(members)) {
    const compressed = deflateRawSync(body);
    const checksum = crc32(body) >>> 0;
    const nameBytes = Buffer.from(name, 'utf8');
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(checksum, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(body.length, 22);
    lfh.writeUInt16LE(nameBytes.length, 26);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(checksum, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(body.length, 24);
    cd.writeUInt16LE(nameBytes.length, 28);
    cd.writeUInt32LE(offset, 42);

    locals.push(lfh, nameBytes, compressed);
    directory.push(cd, nameBytes);
    offset += lfh.length + nameBytes.length + compressed.length;
  }
  const cdBuf = Buffer.concat(directory);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(members).length, 8);
  eocd.writeUInt16LE(Object.keys(members).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

const md5 = (buf: Buffer) => createHash('md5').update(buf).digest('hex');
const csvBuf = (...lines: string[]) => Buffer.from(`${lines.join('\r\n')}\r\n`, 'latin1');

/** Real NARA CIR code-table rows from `G_R_It_GenEdoc.zip` (including CTYCOD row 097 newline quirk). */
const baseGenEdocMembers = (): Record<string, Buffer> => ({
  'CIR0603.AGECOD.csv': csvBuf(
    '"AGE","TIP"',
    '"800","UNKNOWN"',
    '"9NN (NN=01 - 12)","NN   MONTHs old"',
  ),
  'CIR0603.CTYCOD.csv': csvBuf(
    'CODE,COUNTRY',
    '001,ITALY',
    '004,USA',
    '010,FINLAND',
    '014,GERMANY',
    '015,RUSSIA',
    '030,PRUSSIA',
    '031,POLAND',
    '034,GALICIA',
    '038,ARMENIA',
    '044,RUSSIA',
    '"097","ANHALT DESSAU\r\n099 UN UNKNOWN"',
    '099,UNKNOWN',
    '114,UKRAINE',
    '119,LITHUANIA',
  ),
  'CIR0603.LITCOD.csv': csvBuf('Litr_CODE,LITERACY', 'Y,READ & WRITE', 'N,NO', 'U,UNKNOWN'),
  'CIR0603.OCCCOD.csv': csvBuf(
    'CODE,OCC',
    'APTC,APOTHECARY',
    'BKLYR,"BRICKLAYER, MAURER"',
    'CGRMKR,CIGAR MAKER',
    'CH,"CHILD, YOUNGSTER"',
    'CPTR,CARPENTER',
    'DLR,DEALER',
    'DMS,DOMESTIC',
    'FMR,FARMER',
    'HSWF,HOUSEWIFE',
    'INF,INFANT',
    'LABR,LABORER',
    'LITGR,LITHOGRAPHER',
    'MCHT,MERCHANT',
    'MD,DOCTOR OF MEDICINE',
    'SHMK,SHOEMAKER',
    'SHOFF,SHIPS OFFICER',
    'SHOFF,SHIP OFFICER',
    'SLR,SAILOR',
    'SMSTS,SEAMSTRESS',
    'SPNR,SPINNER',
    'TCHR,TEACHER',
    'TLR,TAILOR',
    'U,UNKNOWN',
    'W,WIFE',
    'WO,WOMAN',
  ),
  'CIR0603.PRTCOD.csv': csvBuf(
    'PORT,MID_MIN,MID_MAX',
    'BOSTON,00012000,00014999',
    'BALTIMORE,00015000,00017999',
    'PHILADELPHIA,00021000,00023999',
    'NEW ORLEANS,00018000,00020999',
  ),
  'CIR0603.PTOCOD.csv': csvBuf(
    'CODE,PORT',
    '001,NAPLES',
    '004,LIVERPOOL',
    '010,PALERMO',
    '016,HAVRE',
    '080,LIVERPOOL & QUEENSTOWN',
    '081,MARSEILLES & NAPLES',
    '902,"HAMBURG, CHERBOURG & SOUTHAMPTON"',
    '999,UNKNOWN',
  ),
  'CIR0603.TRNCOD.csv': csvBuf(
    'CODE,NAME',
    'S,Staying in the USA',
    'I,Final destination not USA or country of origin',
    'T,Returning to country of origin',
    'R,Return trip to USA - non US citizen',
    'C,Citizen of USA',
  ),
  'CIR0603.TRVCOD.csv': csvBuf('CODE,NAME', '09,Cabin Passenger', '13,Steerage', '15,Stowaway'),
});

/** Authentic manifest headers matching captured passenger MIDs across all five U.S. ports. */
const fixtureHdrsdatCsv = csvBuf(
  '"MID","SHIP","PORT","ARR_DATE"',
  '"00000001","MASSILIA","081",4/4/1894 0:00:00',
  '"00000294","GREAT WESTERN","902",1/15/1894 0:00:00',
  '"00012500","BRITANNIA","004",6/10/1890 0:00:00',
  '"00016343","TEUTONIC","080",12/15/1891 0:00:00',
  '"00019000","LOUISA","O89",3/12/1885 0:00:00',
  '"00021050","ALSATIA","016",7/20/1888 0:00:00',
  '"00033681","CASTALIA","016",5/30/1882 0:00:00',
  '"00041013","UMBRIA","004",4/4/1894 0:00:00',
  '"00041662","PLATA","902",8/14/1892 0:00:00',
  '"00060075","GOTTARDO","902",5/29/1884 0:00:00',
  '"00060146","BURGUNDIA","001",1/25/1894 0:00:00',
  '"00060321","NANCY","999",10/16/1891 0:00:00',
  '"00079013","ITALIA","001",4/7/1894 0:00:00',
  '"00081747","UNITED STATES","004",9/2/1889 0:00:00',
  '"00083279","ENTERPRISE","010",6/6/1895 0:00:00',
);

/** Captured German village variants (with trailing whitespace and `****` placeholder). */
const fixtureGvilcodCsv = csvBuf(
  'VIL,CODE,P',
  'BROMBACH,AIAE,',
  'BROMBECH,AIAE,*',
  'BRON-AT-SEA,****,*',
  'BRUBEN               ,AIIP,*',
  'BRUCHEN,AIIP,',
  'HANAU,AHAA,',
  'HANAN,AHAA,*',
  'NUERNBERG,ANBG,',
  'NURNBERG,ANBG,*',
);

/** Captured Italian village variants including real Windows-1252 `CEFAL\xf9` (`0xf9`). */
const fixtureIvilcodCsv = csvBuf(
  'VIL,CODE,P',
  ' -,ZZZZ,*',
  'CEFALU,AAPG,',
  ' CEFAL\xf9,AAPG,*',
  'NAPOLI,ANAP,',
  'NAPLES,ANAP,*',
);

/** Captured Russian village variants. */
const fixtureRvilcodCsv = csvBuf(
  'VIL,CODE,P',
  'ST. PETERBURG,ASTP,',
  'ST.PETERSBURG,ASTP,*',
  'MERKINE,AMER,',
  'MERETZ,AMER,*',
  'ODESSA,AFVG,',
  'ODESA,AFVG,*',
  'ODDESSA,AFVG,*',
);

/** Captured GRM passenger rows plus targeted edge cases (`800`, `900`, `097`, malformed ages, unmapped codes, CP1252 `0xa2`). */
const fixtureGrmCsv = csvBuf(
  'LN,FN,AGE,SEX,OCC,LITR,COUNTRY,LRES,DEST,PASG,MID',
  'HANCKER,FRIEDA,022,F,U,U,014,HAMBURG,USA,S13,00041662',
  'BECHTINGER,BARBARA,009,F,CH,U,014,U,USA,S13,00033681',
  'GRILL,JOH.,027,M,MCHT,Y,014,HANAN,USA,S09,00060075',
  'ARNOLD,ALBRECHT,018,M,LITGR,N,014,NURNBERG,USA,S13,00060146',
  'MAGOR,LEVENTINA,906,F,INF,U,014,NEW YORK,NEW YORK,S13,00000294',
  'MAGOR,JULIUS,046,M,BKLYR,U,014,NEW YORK,NEW YORK,S13,00000294',
  'UNKNOWNAGE,KARL,800,M,AGRC,X,097,BRUBEN,USA,S99,00012500',
  'NEWBORN,ANNA,900,F,INF,U,014,U,USA,C09,00019000',
  'BADAGE,OTTO,154,M,-,U,099,U,U,U,00019000',
  'NONNUM,HANS,00M,U,ECON,U,998,-,USA,UUU,00019000',
  'CENT\xa2R,ELSA,000,F,INF,U,014,BROMBECH,USA,U13,00000001',
  'VON BERG,FRITZ,035,M,MCHT,Y,014,HAMBURG,USA,S09,00000001',
);

/** Captured ITL passenger rows including blank/blank, `-`/`-`, blank surname, and Windows-1252 bytes (`0xe8`, `0xe9`, `0xf2`, `0xf9`). */
const fixtureItlCsv = csvBuf(
  'LN,FN,AGE,SEX,OCC,LITR,COUNTRY,LRES,DEST,PASG,MID',
  ',,029,M,MCHT,U,001,U,NEW YORK,S13,00083279',
  ',ANGELA,015,F,HSWF,U,001,U,NEW YORK,S13,00079013',
  ',ROBERTO VINCENZO,026,M,CPTR,U,001,U,NEW YORK,S13,00079013',
  '-,-,002,F,HSWF,U,001,U,NEW YORK,S13,00079013',
  'U,U,030,M,LABR,U,001,U,NEW YORK,S13,00079013',
  'NICOL\xf2,GIOS\xe8,034,M,SLR,Y,001,CEFAL\xf9,PHILADELPHIA,S13,00021050',
  'BATT\xe9,MARIA,901,F,INF,U,001,NAPLES,NEW YORK,S09,00000294',
);

/** Captured RUS passenger rows spanning multiple countries of origin (`044`, `031`, `010`, `034`, `114`, `038`, `119`). */
const fixtureRusCsv = csvBuf(
  'LN,FN,AGE,SEX,OCC,LITR,COUNTRY,LRES,DEST,PASG,MID',
  'ABEL,MENDEL,022,M,TLR,U,044,ST.PETERSBURG,PHILADELPHIA,S13,00060321',
  'ABEL,RIKE,910,F,INF,U,044,WIESENBACH,USA,S13,00041013',
  'ABEL,RACHEL,012,F,CH,U,031,KOWNO,NEW YORK,S13,00081747',
  'ABEL,U,911,M,INF,U,044,U,MD,S13,00016343',
  'KORHONEN,MATTI,028,M,FMR,Y,010,U,MN,S13,00016343',
  'KOWALSKI,JAN,031,M,MDSVNT,U,034,MERETZ,PA,S13,00021050',
  'SHEVCHENKO,IVAN,912,M,INF,U,114,ODESA,NY,S13,00016343',
  'SARKISIAN,ARAM,025,M,MCHT,Y,038,U,MA,S09,00012500',
  'JANKAUSKAS,JONAS,033,M,LABR,N,119,KOWNO,IL,S13,00021050',
);

interface FixtureBundle {
  auxFiles: MirrorFile[];
  bytesByUrl: Map<string, Buffer>;
  primaryFile: MirrorFile;
}

function buildSourceFixture(
  sourceId: NaraSourceId,
  overrides?: {
    genEdocMembers?: Record<string, Buffer>;
    hdrsdat?: Buffer;
    passengerCsv?: Buffer;
    villageCsv?: Buffer;
  },
): FixtureBundle {
  const rawPrimary = naraFiles.find((file) => file.source === sourceId);
  if (!rawPrimary) throw new Error(`Missing NARA primary file for ${sourceId}`);
  const rawAux = naraAuxiliaryFiles[sourceId];

  const passengerCsv =
    overrides?.passengerCsv ??
    (sourceId === 'us_german_arrivals'
      ? fixtureGrmCsv
      : sourceId === 'us_italian_arrivals'
        ? fixtureItlCsv
        : fixtureRusCsv);
  const memberName = rawPrimary.members?.[0] ?? 'passenger.csv';
  const passengerZip = buildZip({ [memberName]: passengerCsv });

  const hdrsdat = overrides?.hdrsdat ?? fixtureHdrsdatCsv;
  const genEdocZip = buildZip(overrides?.genEdocMembers ?? baseGenEdocMembers());
  const villageCsv =
    overrides?.villageCsv ??
    (sourceId === 'us_german_arrivals'
      ? fixtureGvilcodCsv
      : sourceId === 'us_italian_arrivals'
        ? fixtureIvilcodCsv
        : fixtureRvilcodCsv);

  const primaryFile: MirrorFile = {
    ...rawPrimary,
    bytes: passengerZip.length,
    md5: md5(passengerZip),
  };

  const auxFiles: MirrorFile[] = rawAux.map((file) => {
    const body =
      file.layout === ('nara_manifest' as string)
        ? hdrsdat
        : file.layout === ('nara_genedoc' as string)
          ? genEdocZip
          : villageCsv;
    return { ...file, bytes: body.length, md5: md5(body) };
  });

  const bytesByUrl = new Map<string, Buffer>([[publisherFileUrl(primaryFile).href, passengerZip]]);
  for (const file of auxFiles) {
    const body =
      file.layout === ('nara_manifest' as string)
        ? hdrsdat
        : file.layout === ('nara_genedoc' as string)
          ? genEdocZip
          : villageCsv;
    bytesByUrl.set(publisherFileUrl(file).href, body);
  }
  return { primaryFile, auxFiles, bytesByUrl };
}

function stubFetch(bytesByUrl: ReadonlyMap<string, Buffer>) {
  const mock = vi.fn((input: URL | string) => {
    const href = typeof input === 'string' ? input : input.href;
    const body = bytesByUrl.get(href);
    if (!body) return new Response('Not found', { status: 404 });
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: { 'content-length': String(body.length) },
    });
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

async function syncIntoStore(sourceId: NaraSourceId, dbPath: string, bundle: FixtureBundle) {
  const hook = naraHooks.get(sourceId);
  if (!hook) throw new Error(`Missing hook for ${sourceId}`);
  const descriptor = naraSources.find((s) => s.id === sourceId);
  if (!descriptor) throw new Error(`Missing descriptor for ${sourceId}`);
  const store = sourceStore(dbPath);
  try {
    const sync = mirrorSync([bundle.primaryFile], descriptor.kind, undefined, {
      auxiliaryFiles: bundle.auxFiles,
      prepare: hook.prepareFiles
        ? (prepSignal) =>
            hook.prepareFiles!({
              auxiliaryFiles: bundle.auxFiles,
              cutoff: undefined,
              descriptor,
              files: [bundle.primaryFile],
              signal: prepSignal,
              store,
            })
        : undefined,
      readFileRows: hook.readFileRows,
      store,
    });
    const mirror = defineMirror({ name: sourceId, store, sync });
    await mirror.runSync({ mode: 'init', signal: signal() });
    const total = await store.count();
    const stats = verifiedFileStats((await store.readState()).checkpoint);
    await verifyStore(store, sourceId, total, true);
    return { total, stats };
  } finally {
    await store.close();
  }
}

const phrase = (tokens: string[]) => `place : "${tokens.join(' ')}"`;
const firstMatch = (value: string) =>
  nameTokens(value)
    .map((t) => `first_name : "${t}"`)
    .join(' AND ');
const lastMatch = (value: string) => {
  const tokens = nameTokens(value);
  const words = tokens.map((t) => `last_name : "${t}"`).join(' AND ');
  return tokens.length > 1 ? `((${words}) OR last_name : "${tokens.join('')}")` : words;
};

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'genealogy-nara-test-'));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(tmpDir, { recursive: true, force: true });
});

describe('NARA passenger arrival metadata & exports', () => {
  it('exports all three sources, primary files, auxiliary files, traits, hooks, and severalPlaces', () => {
    expect(naraSources.map((s) => s.id)).toEqual([
      'us_german_arrivals',
      'us_italian_arrivals',
      'us_russian_arrivals',
    ]);
    expect(naraSeveralPlaces).toEqual([
      'us_german_arrivals',
      'us_italian_arrivals',
      'us_russian_arrivals',
    ]);

    const expectedMeta: Record<
      NaraSourceId,
      { rows: number; url: string; yearFrom: number; yearTo: number }
    > = {
      us_german_arrivals: {
        url: 'https://catalog.archives.gov/id/1746067',
        yearFrom: 1850,
        yearTo: 1897,
        rows: 4_068_907,
      },
      us_italian_arrivals: {
        url: 'https://catalog.archives.gov/id/1746097',
        yearFrom: 1855,
        yearTo: 1900,
        rows: 845_368,
      },
      us_russian_arrivals: {
        url: 'https://catalog.archives.gov/id/1746337',
        yearFrom: 1834,
        yearTo: 1897,
        rows: 527_394,
      },
    };

    for (const descriptor of naraSources) {
      const id = descriptor.id as NaraSourceId;
      const meta = expectedMeta[id];
      expect(descriptor).toMatchObject({
        access: 'mirror',
        country: [
          'US',
          { us_german_arrivals: 'DE', us_italian_arrivals: 'IT', us_russian_arrivals: 'RU' }[id],
        ],
        kind: 'passenger arrival',
        publisher:
          'U.S. National Archives (NARA) / Balch Institute, Temple University Center for Immigration Research',
        url: meta.url,
        year_from: meta.yearFrom,
        year_to: meta.yearTo,
        source_rows: meta.rows,
        filters: [
          'first_name',
          'last_name',
          'year_from',
          'year_to',
          'birth_year_from',
          'birth_year_to',
          'place',
          'ship',
          'manifest_id',
        ],
      });
      expect(descriptor.place_filter).toBeTruthy();
      expect(descriptor.description).toContain('Balch Institute');
      expect(descriptor.description).toContain(naraAccession);

      expect(naraTraits.get(id)).toEqual({
        pageLimit: 800,
        group: 'migration',
        window: 'lifetime',
        historical: false,
      });

      const aux = naraHooks.get(id)?.auxiliaryFiles?.(undefined) ?? [];
      expect(aux).toHaveLength(3);
      expect(aux.map((f) => f.name)).toContain('CIR0603.HDRSDAT.csv');
      expect(aux.map((f) => f.name)).toContain('G_R_It_GenEdoc.zip');
      expect(aux.some((f) => f.name.includes('GRPCOD'))).toBe(false);
    }

    const russianDesc = naraSources.find((s) => s.id === 'us_russian_arrivals')?.description ?? '';
    expect(russianDesc).toContain('9 country-of-origin');
    expect(naraFiles).toHaveLength(3);
    expect(naraFiles.map((f) => f.bytes)).toEqual([38_252_680, 12_038_932, 6_359_099]);
    expect(naraFiles.map((f) => f.md5)).toEqual([
      'b5d815286b9c6eff4e0c574c5abfc8d6',
      '3dfd85882f6c251b817370b779fc681b',
      '9553e6f52c456f528a40adc822310271',
    ]);
  });

  it('keeps pageLimit=800 near 1 MiB of formatted content[] text including publisher and release', async () => {
    const genEdoc = await parseGenEdocArchive(
      buildZip(baseGenEdocMembers()),
      'G_R_It_GenEdoc.zip',
      signal(),
    );
    const manifests = await parseManifestHeaders(
      Readable.from([fixtureHdrsdatCsv]),
      'CIR0603.HDRSDAT.csv',
      signal(),
    );
    const villages = await parseVillageVariants(
      Readable.from([fixtureGvilcodCsv]),
      'CIR0603.GVILCOD.csv',
      signal(),
    );
    const tables = { ...genEdoc, manifests, villages };

    const sampleRow = projectNaraRow(
      {
        LN: 'GRILL',
        FN: 'JOH.',
        AGE: '027',
        SEX: 'M',
        OCC: 'MCHT',
        LITR: 'Y',
        COUNTRY: '014',
        LRES: 'HANAN',
        DEST: 'USA',
        PASG: 'S09',
        MID: '00060075',
      },
      tables,
      '1746067',
    );
    expect(sampleRow).toBeDefined();
    const descriptor = naraSources[0]!;
    const file = naraFiles[0]!;
    const enriched = {
      ...sampleRow!.record,
      url: file.page,
      details: {
        publisher: descriptor.publisher,
        ...sampleRow!.record.details,
        release: { date: file.date, file: file.name, url: file.page },
      },
    };
    const emptyText = formatData({
      source: descriptor.id,
      total: 0,
      limit: 800,
      offset: 0,
      as_of: file.date,
      has_more: false,
      records: [],
    })[0]!.text;
    const singleText = formatData({
      source: descriptor.id,
      total: 1,
      limit: 800,
      offset: 0,
      as_of: file.date,
      has_more: false,
      records: [enriched],
    })[0]!.text;
    const rowBytes = Buffer.byteLength(singleText, 'utf8') - Buffer.byteLength(emptyText, 'utf8');
    // Even for a dense row (canonical village + literacy + long 3-city embarkation port), 800 rows stay near 1 MiB.
    expect(rowBytes).toBeGreaterThan(900);
    expect(rowBytes).toBeLessThan(1500);
    const limit = naraTraits.get('us_german_arrivals')!.pageLimit;
    expect(limit).toBe(800);
    expect(singleText).toContain(descriptor.publisher);
    expect(singleText).toContain('CIR0603.GRM.Y5097.zip');
    expect(singleText).toContain('https://catalog.archives.gov/id/1746067');
  });
});

describe('NARA age, date, port, and row projection rules', () => {
  it('decodes AGE 0..120, 800 (unknown), 900 (<1 yr), 901..912 across year boundaries, and rejects malformed values', () => {
    const jan1894 = parseNaraArrivalDate('1/15/1894 0:00:00');
    const jun1894 = parseNaraArrivalDate('6/15/1894 0:00:00');
    const jul1894 = parseNaraArrivalDate('7/15/1894 0:00:00');
    const dec1894 = parseNaraArrivalDate('12/15/1894 0:00:00');
    const apr1894 = parseNaraArrivalDate('4/4/1894 0:00:00');

    expect(jan1894).toEqual({ raw: '1/15/1894', year: 1894, month: 1, day: 15 });
    expect(parseNaraArrivalDate('2/29/1892 0:00:00')).toEqual({
      raw: '2/29/1892',
      year: 1892,
      month: 2,
      day: 29,
    });
    // Invalid non-leap-year calendar date keeps raw only without bogus year/month/day.
    expect(parseNaraArrivalDate('2/29/1894 0:00:00')).toEqual({ raw: '2/29/1894' });

    // Standard ages 0..120
    expect(parseNaraAge('000', jan1894)).toEqual({
      age: '0',
      birthDate: { raw: '1894', year: 1894, status: 'estimated' },
    });
    expect(parseNaraAge('027', apr1894)).toEqual({
      age: '27',
      birthDate: { raw: '1867', year: 1867, status: 'estimated' },
    });
    expect(parseNaraAge('120', apr1894)).toEqual({
      age: '120',
      birthDate: { raw: '1774', year: 1774, status: 'estimated' },
    });

    // 800 = UNKNOWN -> MUST omit both age and birthDate (never 1894 - 800 = 1094!)
    expect(parseNaraAge('800', apr1894)).toEqual({});

    // 900 = < 1 year
    expect(parseNaraAge('900', apr1894)).toEqual({
      age: '< 1 year',
      birthDate: { raw: '1894', year: 1894, status: 'estimated' },
    });

    // 901..912 = 1..12 months old with accurate calendar year-boundary crossing
    expect(parseNaraAge('901', jan1894)).toEqual({
      age: '1 month',
      birthDate: { raw: '1893', year: 1893, status: 'estimated' },
    });
    expect(parseNaraAge('906', jan1894)).toEqual({
      age: '6 months',
      birthDate: { raw: '1893', year: 1893, status: 'estimated' },
    });
    expect(parseNaraAge('906', jun1894)).toEqual({
      age: '6 months',
      birthDate: { raw: '1893', year: 1893, status: 'estimated' },
    });
    expect(parseNaraAge('906', jul1894)).toEqual({
      age: '6 months',
      birthDate: { raw: '1894', year: 1894, status: 'estimated' },
    });
    expect(parseNaraAge('910', apr1894)).toEqual({
      age: '10 months',
      birthDate: { raw: '1893', year: 1893, status: 'estimated' },
    });
    expect(parseNaraAge('911', dec1894)).toEqual({
      age: '11 months',
      birthDate: { raw: '1894', year: 1894, status: 'estimated' },
    });
    expect(parseNaraAge('912', dec1894)).toEqual({
      age: '12 months',
      birthDate: { raw: '1893', year: 1893, status: 'estimated' },
    });

    // Malformed / out-of-range ages omit both age and birthDate
    for (const bad of ['', '00M', '00F', '121', '154', '799', '801', '913', '920', 'VAC', '-5']) {
      expect(parseNaraAge(bad, apr1894)).toEqual({});
    }

    // Without arrival date, keeps age but never fabricates birthDate
    expect(parseNaraAge('027', undefined)).toEqual({ age: '27' });
    expect(parseNaraAge('906', undefined)).toEqual({ age: '6 months' });
  });

  it('maps all five PRTCOD arrival ports and repairs CTYCOD row 097 embedded newline', async () => {
    const codeTables = await parseGenEdocArchive(
      buildZip(baseGenEdocMembers()),
      'G_R_It_GenEdoc.zip',
      signal(),
    );
    expect(codeTables.countries.get('097')).toBe('ANHALT DESSAU');
    expect(codeTables.countries.get('099')).toBe('UNKNOWN');
    expect(codeTables.occupations.get('SHOFF')).toBe('SHIP OFFICER');

    expect(resolveArrivalPort('00000001', codeTables.arrivalPorts)).toBe('NEW YORK');
    expect(resolveArrivalPort('00011999', codeTables.arrivalPorts)).toBe('NEW YORK');
    expect(resolveArrivalPort('00012000', codeTables.arrivalPorts)).toBe('BOSTON');
    expect(resolveArrivalPort('00014999', codeTables.arrivalPorts)).toBe('BOSTON');
    expect(resolveArrivalPort('00015000', codeTables.arrivalPorts)).toBe('BALTIMORE');
    expect(resolveArrivalPort('00017999', codeTables.arrivalPorts)).toBe('BALTIMORE');
    expect(resolveArrivalPort('00018000', codeTables.arrivalPorts)).toBe('NEW ORLEANS');
    expect(resolveArrivalPort('00020999', codeTables.arrivalPorts)).toBe('NEW ORLEANS');
    expect(resolveArrivalPort('00021000', codeTables.arrivalPorts)).toBe('PHILADELPHIA');
    expect(resolveArrivalPort('00023999', codeTables.arrivalPorts)).toBe('PHILADELPHIA');
    expect(resolveArrivalPort('00024000', codeTables.arrivalPorts)).toBe('NEW YORK');
    expect(resolveArrivalPort('00083279', codeTables.arrivalPorts)).toBe('NEW YORK');
    expect(resolveArrivalPort('', codeTables.arrivalPorts)).toBeUndefined();
    expect(resolveArrivalPort('ABC', codeTables.arrivalPorts)).toBeUndefined();
  });

  it('handles sparse rows with omitted fields and missing MID without fabricating facts', async () => {
    const codeTables = await parseGenEdocArchive(
      buildZip(baseGenEdocMembers()),
      'G_R_It_GenEdoc.zip',
      signal(),
    );
    const emptyTables = {
      ...codeTables,
      manifests: new Map(),
      villages: new Map(),
    };
    // Both name parts blank/unknown -> skipped
    expect(projectNaraRow({ LN: '', FN: '' }, emptyTables, '1746067')).toBeUndefined();
    expect(projectNaraRow({ LN: '-', FN: '-' }, emptyTables, '1746067')).toBeUndefined();
    expect(projectNaraRow({ LN: 'U', FN: 'U' }, emptyTables, '1746067')).toBeUndefined();

    // Minimal sparse row (only LN and initial FN "U.", missing MID and all optional columns)
    const sparse = projectNaraRow({ LN: 'MEYER', FN: 'U.' }, emptyTables, '1746067');
    expect(sparse).toBeDefined();
    expect(sparse!.record).toEqual({
      record_type: 'passenger arrival',
      persons: [{ name: 'U. MEYER', role: 'passenger' }],
      details: {
        accession: naraAccession,
        catalog_naid: '1746067',
      },
    });
    expect(() => recordSchema.parse(sparse!.record)).not.toThrow();
    expect(sparse!.place).toBe('');
  });
});

describe('End-to-end NARA mirror sync, store, and FTS search on Bun and Node', () => {
  it('syncs and queries us_german_arrivals: *VILCOD places, ship, manifest_id (named & nameless), birth_year, unmapped codes, and pagination', async () => {
    const bundle = buildSourceFixture('us_german_arrivals');
    stubFetch(bundle.bytesByUrl);
    const dbPath = join(tmpDir, 'us_german_arrivals.sqlite');
    const { total, stats } = await syncIntoStore('us_german_arrivals', dbPath, bundle);

    expect(total).toBe(12);
    expect(stats).toEqual([{ input: 12, accepted: 12 }]);

    // 1. Starred village variant matches BOTH raw (`HANAN`) and canonical (`HANAU`) spelling.
    for (const village of ['Hanan', 'Hanau']) {
      const hit = executeSearchQuery({
        path: dbPath,
        match: `${lastMatch('Grill')} AND ${phrase(nameTokens(village))}`,
        limit: 10,
        offset: 0,
      });
      expect(hit.total).toBe(1);
      const record = recordSchema.parse(JSON.parse(hit.rows[0]!.body));
      expect(record).toEqual({
        record_type: 'passenger arrival',
        persons: [{ name: 'JOH. GRILL', role: 'passenger' }],
        event_date: { raw: '5/29/1884', year: 1884, month: 5, day: 29 },
        event_place: 'NEW YORK',
        details: {
          sex: 'M',
          age: '27',
          birth_date: { raw: '1857', year: 1857, status: 'estimated' },
          occupation: 'MERCHANT',
          literacy: 'READ & WRITE',
          country_of_origin: 'GERMANY',
          last_residence: 'HANAN',
          canonical_last_residence: 'HANAU',
          destination: 'USA',
          transit: 'Staying in the USA',
          travel_compartment: 'Cabin Passenger',
          ship: 'GOTTARDO',
          embarkation_port: 'HAMBURG, CHERBOURG & SOUTHAMPTON',
          manifest_id: '00060075',
          accession: naraAccession,
          catalog_naid: '1746067',
        },
      });
    }

    // Nürnberg (umlaut folded -> nurnberg) AND canonical Nuernberg both match ALBRECHT ARNOLD.
    for (const village of ['Nürnberg', 'Nurnberg', 'Nuernberg']) {
      expect(
        executeSearchQuery({
          path: dbPath,
          match: phrase(nameTokens(village)),
          limit: 10,
          offset: 0,
        }).total,
      ).toBe(1);
    }

    // 2. `"U"` in LRES is excluded from place index, and event_place ("NEW YORK") does NOT pollute LRES="U" rows.
    expect(
      executeSearchQuery({
        path: dbPath,
        match: phrase(nameTokens('U')),
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);
    // Only the 2 MAGOR rows have LRES="NEW YORK"; BECHTINGER (LRES="U", arrived New York) must not match!
    const lresNy = executeSearchQuery({
      path: dbPath,
      match: phrase(nameTokens('New York')),
      limit: 10,
      offset: 0,
    });
    expect(lresNy.total).toBe(2);

    // 3. `ship` filter matches HDRSDAT.SHIP and never collides with `place`.
    const byShip = executeSearchQuery({
      path: dbPath,
      match: phrase(shipTokens('Great Western')),
      limit: 10,
      offset: 0,
    });
    expect(byShip.total).toBe(2);
    expect(
      executeSearchQuery({
        path: dbPath,
        match: phrase(nameTokens('Great Western')),
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);

    // 4. `manifest_id` works WITHOUT a name (padded `00000294` and unpadded `294`) AND WITH a name.
    for (const mid of ['00000294', '294']) {
      const nameless = executeSearchQuery({
        path: dbPath,
        match: phrase(manifestTokens(mid)),
        limit: 10,
        offset: 0,
      });
      expect(nameless.total).toBe(2);
    }
    const namedManifest = executeSearchQuery({
      path: dbPath,
      match: `${firstMatch('Leventina')} AND ${phrase(manifestTokens('00000294'))}`,
      limit: 10,
      offset: 0,
    });
    expect(namedManifest.total).toBe(1);
    const infant = recordSchema.parse(JSON.parse(namedManifest.rows[0]!.body));
    // Arrived 1/15/1894, AGE=906 (6 months old) -> estimated birth year 1893 (across Jan year boundary!).
    expect(infant.details).toMatchObject({
      age: '6 months',
      birth_date: { raw: '1893', year: 1893, status: 'estimated' },
    });
    // Manifest tokens never match as a plain place term.
    expect(
      executeSearchQuery({
        path: dbPath,
        match: phrase(nameTokens('00000294')),
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);

    // 5. `birth_year_from` / `birth_year_to` filters estimated birth years and excludes AGE=800 & malformed ages!
    const born1893 = executeSearchQuery({
      path: dbPath,
      match: lastMatch('Magor'),
      birthYearFrom: 1893,
      birthYearTo: 1893,
      limit: 10,
      offset: 0,
    });
    expect(born1893.total).toBe(1);
    expect(JSON.parse(born1893.rows[0]!.body).persons[0].name).toBe('LEVENTINA MAGOR');

    // AGE=800 (`UNKNOWNAGE, KARL`, arrived 1890 at Boston) has NO birth_date (never 1890-800=1090!)
    const karl = executeSearchQuery({
      path: dbPath,
      match: lastMatch('Unknownage'),
      limit: 10,
      offset: 0,
    });
    expect(karl.total).toBe(1);
    const karlRec = recordSchema.parse(JSON.parse(karl.rows[0]!.body));
    expect(karlRec.event_place).toBe('BOSTON');
    expect(karlRec.details).toMatchObject({
      sex: 'M',
      occupation: 'AGRC',
      literacy: 'X',
      country_of_origin: 'ANHALT DESSAU',
      last_residence: 'BRUBEN',
      canonical_last_residence: 'BRUCHEN',
      transit: 'Staying in the USA',
      travel_compartment: '99',
    });
    expect(karlRec.details).not.toHaveProperty('age');
    expect(karlRec.details).not.toHaveProperty('birth_date');
    expect(
      executeSearchQuery({
        path: dbPath,
        match: lastMatch('Unknownage'),
        birthYearFrom: 1000,
        birthYearTo: 2000,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);

    // Malformed ages (`154`, `00M`), unmapped embarkation port (`O89`), unmapped country (`998`), and New Orleans port (`00019000`)
    const newOrleans = executeSearchQuery({
      path: dbPath,
      match: phrase(manifestTokens('00019000')),
      limit: 10,
      offset: 0,
    });
    expect(newOrleans.total).toBe(3);
    const noRecords = newOrleans.rows.map((r) => recordSchema.parse(JSON.parse(r.body)));
    expect(noRecords[0]).toMatchObject({
      persons: [{ name: 'ANNA NEWBORN', role: 'passenger' }],
      event_place: 'NEW ORLEANS',
      details: {
        age: '< 1 year',
        birth_date: { raw: '1885', year: 1885, status: 'estimated' },
        transit: 'Citizen of USA',
        travel_compartment: 'Cabin Passenger',
        embarkation_port: 'O89',
      },
    });
    expect(noRecords[1]?.details).not.toHaveProperty('age');
    expect(noRecords[1]?.details).not.toHaveProperty('birth_date');
    expect(noRecords[1]?.details).not.toHaveProperty('occupation');
    expect(noRecords[1]?.details).not.toHaveProperty('country_of_origin');
    expect(noRecords[2]?.details).toMatchObject({
      occupation: 'ECON',
      country_of_origin: '998',
      embarkation_port: 'O89',
    });
    expect(noRecords[2]?.details).not.toHaveProperty('sex');
    expect(noRecords[2]?.details).not.toHaveProperty('last_residence');
    expect(noRecords[2]?.details).not.toHaveProperty('transit');

    // Windows-1252 `0xa2` (`¢`) row decoded cleanly + age `000` -> `0` + `PASG=U13` omits transit, keeps Steerage.
    const cp1252Row = executeSearchQuery({
      path: dbPath,
      match: firstMatch('Elsa'),
      limit: 10,
      offset: 0,
    });
    expect(cp1252Row.total).toBe(1);
    const elsa = recordSchema.parse(JSON.parse(cp1252Row.rows[0]!.body));
    expect(elsa.persons[0]?.name).toBe('ELSA CENT¢R');
    expect(elsa.details).toMatchObject({
      age: '0',
      birth_date: { raw: '1894', year: 1894, status: 'estimated' },
      last_residence: 'BROMBECH',
      canonical_last_residence: 'BROMBACH',
      travel_compartment: 'Steerage',
    });
    expect(elsa.details).not.toHaveProperty('transit');

    // Multi-word surname (`VON BERG`) matches both split (`Von Berg`) and joined (`VonBerg`) via `surnameIndex`.
    expect(surnameIndex('VON BERG')).toContain('766f6e62657267');
    for (const query of ['Von Berg', 'VonBerg']) {
      expect(
        executeSearchQuery({
          path: dbPath,
          match: lastMatch(query),
          limit: 10,
          offset: 0,
        }).total,
      ).toBe(1);
    }

    // 6. Pagination boundaries: limit=1, offset=1, offset past end, and empty query result.
    const page1 = executeSearchQuery({
      path: dbPath,
      match: phrase(manifestTokens('00019000')),
      limit: 1,
      offset: 0,
    });
    const page2 = executeSearchQuery({
      path: dbPath,
      match: phrase(manifestTokens('00019000')),
      limit: 1,
      offset: 1,
    });
    const pastEnd = executeSearchQuery({
      path: dbPath,
      match: phrase(manifestTokens('00019000')),
      limit: 10,
      offset: 99,
    });
    expect(page1).toMatchObject({ total: 3 });
    expect(page1.rows).toHaveLength(1);
    expect(page2).toMatchObject({ total: 3 });
    expect(page2.rows).toHaveLength(1);
    expect(page2.rows[0]?.body).not.toBe(page1.rows[0]?.body);
    expect(pastEnd).toEqual({ total: 3, rows: [] });
    expect(
      executeSearchQuery({
        path: dbPath,
        match: lastMatch('NoSuchSurname'),
        limit: 10,
        offset: 0,
      }),
    ).toEqual({ total: 0, rows: [] });

    // Extra notice fires only when birth-year filter is supplied.
    const hook = naraHooks.get('us_german_arrivals')!;
    expect(
      hook.extraNotices?.(
        { source: 'us_german_arrivals', limit: 10, offset: 0, birth_year_from: 1860 },
        [],
      ),
    ).toEqual([expect.stringContaining('estimated from the arrival date and recorded age')]);
    expect(hook.extraNotices?.({ source: 'us_german_arrivals', limit: 10, offset: 0 }, [])).toEqual(
      [],
    );
  });

  it('syncs and queries us_italian_arrivals: drops blank/`-`/`U` rows, decodes Windows-1252 names and IVILCOD villages', async () => {
    const bundle = buildSourceFixture('us_italian_arrivals');
    stubFetch(bundle.bytesByUrl);
    const dbPath = join(tmpDir, 'us_italian_arrivals.sqlite');
    const { total, stats } = await syncIntoStore('us_italian_arrivals', dbPath, bundle);

    // 7 input rows: 3 skipped (`,,`, `-,-`, `U,U`), 4 accepted.
    expect(stats).toEqual([{ input: 7, accepted: 4 }]);
    expect(total).toBe(4);

    // Windows-1252 accented name (`NICOLÒ`, `GIOSÈ`) & village (`CEFALù` -> canonical `CEFALU`) match ASCII queries.
    const accented = executeSearchQuery({
      path: dbPath,
      match: `${firstMatch('Giose')} AND ${lastMatch('Nicolo')} AND ${phrase(nameTokens('Cefalu'))}`,
      limit: 10,
      offset: 0,
    });
    expect(accented.total).toBe(1);
    const rec = recordSchema.parse(JSON.parse(accented.rows[0]!.body));
    expect(rec).toMatchObject({
      record_type: 'passenger arrival',
      persons: [{ name: 'GIOSè NICOLò', role: 'passenger' }],
      event_place: 'PHILADELPHIA',
      details: {
        country_of_origin: 'ITALY',
        last_residence: 'CEFALù',
        canonical_last_residence: 'CEFALU',
        occupation: 'SAILOR',
        literacy: 'READ & WRITE',
        catalog_naid: '1746097',
      },
    });

    // Blank-surname Italian passengers remain searchable by first_name + manifest_id.
    const blankSurname = executeSearchQuery({
      path: dbPath,
      match: `${firstMatch('Roberto Vincenzo')} AND ${phrase(manifestTokens('00079013'))}`,
      limit: 10,
      offset: 0,
    });
    expect(blankSurname.total).toBe(1);
    expect(JSON.parse(blankSurname.rows[0]!.body).persons).toEqual([
      { name: 'ROBERTO VINCENZO', role: 'passenger' },
    ]);

    // 1-month-old (`901`) arriving 1/15/1894 -> estimated birth year 1893, plus Windows-1252 `BATTÉ`.
    const infant = executeSearchQuery({
      path: dbPath,
      match: lastMatch('Batte'),
      birthYearFrom: 1893,
      birthYearTo: 1893,
      limit: 10,
      offset: 0,
    });
    expect(infant.total).toBe(1);
    expect(JSON.parse(infant.rows[0]!.body)).toMatchObject({
      persons: [{ name: 'MARIA BATTé', role: 'passenger' }],
      details: {
        age: '1 month',
        birth_date: { raw: '1893', year: 1893, status: 'estimated' },
        last_residence: 'NAPLES',
        canonical_last_residence: 'NAPOLI',
      },
    });
  });

  it('syncs and queries us_russian_arrivals across 7 country codes, RVILCOD variants, and Baltimore/Philadelphia/Boston ports', async () => {
    const bundle = buildSourceFixture('us_russian_arrivals');
    stubFetch(bundle.bytesByUrl);
    const dbPath = join(tmpDir, 'us_russian_arrivals.sqlite');
    const { total, stats } = await syncIntoStore('us_russian_arrivals', dbPath, bundle);

    expect(stats).toEqual([{ input: 9, accepted: 9 }]);
    expect(total).toBe(9);

    // Every multi-country entry preserves its exact decoded CTYCOD country of origin.
    const countries = new Set<string>();
    for (const surname of [
      'Abel',
      'Korhonen',
      'Kowalski',
      'Shevchenko',
      'Sarkisian',
      'Jankauskas',
    ]) {
      const res = executeSearchQuery({
        path: dbPath,
        match: lastMatch(surname),
        limit: 10,
        offset: 0,
      });
      for (const row of res.rows) {
        const parsed = recordSchema.parse(JSON.parse(row.body));
        if (typeof parsed.details.country_of_origin === 'string') {
          countries.add(parsed.details.country_of_origin);
        }
      }
    }
    expect([...countries].sort()).toEqual([
      'ARMENIA',
      'FINLAND',
      'GALICIA',
      'LITHUANIA',
      'POLAND',
      'RUSSIA',
      'UKRAINE',
    ]);

    // `ABEL, U` (FN="U" stripped -> "ABEL"), AGE=911 arriving 12/15/1891 at BALTIMORE -> birth year 1891.
    const baltimoreManifest = executeSearchQuery({
      path: dbPath,
      match: phrase(manifestTokens('00016343')),
      limit: 10,
      offset: 0,
    });
    expect(baltimoreManifest.total).toBe(3);
    const baltRecords = baltimoreManifest.rows.map((r) => recordSchema.parse(JSON.parse(r.body)));
    expect(baltRecords[0]).toMatchObject({
      persons: [{ name: 'ABEL', role: 'passenger' }],
      event_place: 'BALTIMORE',
      details: {
        age: '11 months',
        birth_date: { raw: '1891', year: 1891, status: 'estimated' },
      },
    });
    // `SHEVCHENKO, IVAN` AGE=912 arriving 12/15/1891 -> 12 months -> birth year 1890, UKRAINE, ODESA -> ODESSA!
    expect(baltRecords[2]).toMatchObject({
      persons: [{ name: 'IVAN SHEVCHENKO', role: 'passenger' }],
      event_place: 'BALTIMORE',
      details: {
        age: '12 months',
        birth_date: { raw: '1890', year: 1890, status: 'estimated' },
        country_of_origin: 'UKRAINE',
        last_residence: 'ODESA',
        canonical_last_residence: 'ODESSA',
      },
    });

    // RVILCOD canonical village search (`ST. PETERBURG` matches `ST.PETERSBURG`, `MERKINE` matches `MERETZ`, `ODESSA` matches `ODESA`).
    expect(
      executeSearchQuery({
        path: dbPath,
        match: phrase(nameTokens('St. Peterburg')),
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);
    const meretz = executeSearchQuery({
      path: dbPath,
      match: phrase(nameTokens('Merkine')),
      limit: 10,
      offset: 0,
    });
    expect(meretz.total).toBe(1);
    expect(JSON.parse(meretz.rows[0]!.body)).toMatchObject({
      event_place: 'PHILADELPHIA',
      details: {
        occupation: 'MDSVNT',
        country_of_origin: 'GALICIA',
        last_residence: 'MERETZ',
        canonical_last_residence: 'MERKINE',
      },
    });
    expect(
      executeSearchQuery({
        path: dbPath,
        match: phrase(nameTokens('Odessa')),
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);
  });

  it('rejects header SHA-256 drift, mutated AGECOD, bad MD5, and missing auxiliary files with SourceIdentityError', async () => {
    // 1. Passenger CSV header drift
    const badPassenger = buildSourceFixture('us_german_arrivals', {
      passengerCsv: Buffer.from(
        fixtureGrmCsv.toString('latin1').replace('LN,FN,', 'FN,LN,'),
        'latin1',
      ),
    });
    stubFetch(badPassenger.bytesByUrl);
    await expect(
      syncIntoStore('us_german_arrivals', join(tmpDir, 'bad-passenger.sqlite'), badPassenger),
    ).rejects.toThrow(SourceIdentityError);

    // 2. HDRSDAT header drift
    const badHdrs = buildSourceFixture('us_german_arrivals', {
      hdrsdat: Buffer.from(
        fixtureHdrsdatCsv.toString('latin1').replace('"MID","SHIP"', '"SHIP","MID"'),
        'latin1',
      ),
    });
    stubFetch(badHdrs.bytesByUrl);
    await expect(
      syncIntoStore('us_german_arrivals', join(tmpDir, 'bad-hdrs.sqlite'), badHdrs),
    ).rejects.toThrow(SourceIdentityError);

    // 3. *VILCOD header drift
    const badVil = buildSourceFixture('us_german_arrivals', {
      villageCsv: Buffer.from(
        fixtureGvilcodCsv.toString('latin1').replace('VIL,CODE,P', 'CODE,VIL,P'),
        'latin1',
      ),
    });
    stubFetch(badVil.bytesByUrl);
    await expect(
      syncIntoStore('us_german_arrivals', join(tmpDir, 'bad-vil.sqlite'), badVil),
    ).rejects.toThrow(SourceIdentityError);

    // 4. Inner G_R_It_GenEdoc.zip member (`CIR0603.CTYCOD.csv`) header drift
    const badCtyMembers = {
      ...baseGenEdocMembers(),
      'CIR0603.CTYCOD.csv': Buffer.from('COUNTRY,CODE\r\nGERMANY,014\r\n', 'latin1'),
    };
    const badCty = buildSourceFixture('us_german_arrivals', { genEdocMembers: badCtyMembers });
    stubFetch(badCty.bytesByUrl);
    await expect(
      syncIntoStore('us_german_arrivals', join(tmpDir, 'bad-cty.sqlite'), badCty),
    ).rejects.toThrow(SourceIdentityError);

    // 5. Mutated AGECOD (`800` no longer `UNKNOWN`)
    const badAgeMembers = {
      ...baseGenEdocMembers(),
      'CIR0603.AGECOD.csv': Buffer.from('"AGE","TIP"\r\n"800","80 YEARS"\r\n', 'latin1'),
    };
    const badAge = buildSourceFixture('us_german_arrivals', { genEdocMembers: badAgeMembers });
    stubFetch(badAge.bytesByUrl);
    await expect(
      syncIntoStore('us_german_arrivals', join(tmpDir, 'bad-age.sqlite'), badAge),
    ).rejects.toThrow(SourceIdentityError);

    // 6. Auxiliary file MD5 mismatch
    const badMd5 = buildSourceFixture('us_german_arrivals');
    badMd5.auxFiles[0] = { ...badMd5.auxFiles[0]!, md5: '0'.repeat(32) };
    stubFetch(badMd5.bytesByUrl);
    await expect(
      syncIntoStore('us_german_arrivals', join(tmpDir, 'bad-md5.sqlite'), badMd5),
    ).rejects.toThrow(SourceIdentityError);

    // 7. Missing required auxiliary file
    await expect(loadNaraReferenceTables([], signal())).rejects.toThrow(SourceIdentityError);

    // Verify all declared layout & code-table signatures are 64-char lowercase hex SHA-256 strings.
    for (const sig of [
      ...Object.values(naraLayoutSignatures),
      ...Object.values(naraCodeTableSignatures),
    ]) {
      expect(sig).toMatch(/^[0-9a-f]{64}$/u);
    }
  });

  it('retries transient HTTP 503 on auxiliary reference downloads and succeeds', async () => {
    const bundle = buildSourceFixture('us_russian_arrivals');
    let hdrsAttempts = 0;
    const hdrsUrl = publisherFileUrl(bundle.auxFiles[0]!).href;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string) => {
        const href = typeof input === 'string' ? input : input.href;
        if (href === hdrsUrl && ++hdrsAttempts === 1) {
          return new Response(null, { status: 503, headers: { 'retry-after': '0' } });
        }
        const body = bundle.bytesByUrl.get(href);
        if (!body) return new Response('Not found', { status: 404 });
        return new Response(new Uint8Array(body), { status: 200 });
      }),
    );

    const dbPath = join(tmpDir, 'retry.sqlite');
    const { total } = await syncIntoStore('us_russian_arrivals', dbPath, bundle);
    expect(hdrsAttempts).toBe(2);
    expect(total).toBe(9);
  });

  it('resumes an interrupted multi-page NARA passenger import cleanly by ordinal', async () => {
    const rows = Array.from(
      { length: 1005 },
      (_, i) => `MULLER,HANS${i + 1},025,M,FMR,U,014,HAMBURG,USA,S13,00041662`,
    );
    const largeCsv = Buffer.from(
      `LN,FN,AGE,SEX,OCC,LITR,COUNTRY,LRES,DEST,PASG,MID\r\n${rows.join('\r\n')}\r\n`,
      'latin1',
    );
    const bundle = buildSourceFixture('us_german_arrivals', { passengerCsv: largeCsv });
    stubFetch(bundle.bytesByUrl);

    const hook = naraHooks.get('us_german_arrivals')!;
    const descriptor = naraSources[0]!;
    const dbPath = join(tmpDir, 'resume-nara.sqlite');
    const store = sourceStore(dbPath);
    try {
      const baseSync = mirrorSync([bundle.primaryFile], descriptor.kind, undefined, {
        auxiliaryFiles: bundle.auxFiles,
        prepare: (prepSignal) =>
          hook.prepareFiles!({
            auxiliaryFiles: bundle.auxFiles,
            cutoff: undefined,
            descriptor,
            files: [bundle.primaryFile],
            signal: prepSignal,
            store,
          }),
        readFileRows: hook.readFileRows,
        store,
      });

      const interrupt = new AbortController();
      const firstRun = defineMirror({
        name: 'us_german_arrivals',
        store,
        async *sync(context) {
          for await (const page of baseSync(context)) {
            yield page;
            interrupt.abort();
          }
        },
      });
      await expect(
        firstRun.runSync({ mode: 'init', signal: interrupt.signal }),
      ).rejects.toHaveProperty('name', 'AbortError');
      expect(await store.count()).toBe(1000);
      expect(await firstRun.ready()).toBe(false);

      const resumed = defineMirror({
        name: 'us_german_arrivals',
        store,
        sync: baseSync,
      });
      await resumed.runSync({ mode: 'init', signal: signal() });
      expect(await resumed.ready()).toBe(true);
      expect(await store.count()).toBe(1005);
      expect(verifiedFileStats((await store.readState()).checkpoint)).toEqual([
        { input: 1005, accepted: 1005 },
      ]);
      await verifyStore(store, 'us_german_arrivals', 1005, true);
    } finally {
      await store.close();
    }

    const tailHit = executeSearchQuery({
      path: dbPath,
      match: firstMatch('HANS1005'),
      limit: 10,
      offset: 0,
    });
    expect(tailHit.total).toBe(1);
  });
});
