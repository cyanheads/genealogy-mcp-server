/**
 * @fileoverview Verified NARA Center for Immigration Research reference tables and manifest headers.
 * @module services/mirror/nara/code-tables
 */
import type { GenealogyDate } from '../../genealogy/records.js';
import { type CsvDialect, csvRows, lookupLayoutSignature } from '../csv-rows.js';
import { retryPause, SourceIdentityError } from '../download.js';
import type { MirrorFile } from '../mirror-sources.js';
import { bufferCheckedFile, checkedBytes, openSourceFile } from '../mirror-sync.js';
import { zipMember } from '../zip-member.js';

export const naraBaseUrl = 'https://catalog.archives.gov/medialz/electronic-records/rg-CIR/';
export const naraAccession = 'NN3-CIR-98-001';

/** All NARA CIR CSV tables use Windows-1252 (131 non-ASCII rows in ITL, 3 in GRM, 17 bytes in IVILCOD). */
export const naraCsvDialect: CsvDialect = { encoding: 'windows-1252' };

/** Exact SHA-256 header signatures of the eight reviewed CSV members inside `G_R_It_GenEdoc.zip`. */
export const naraCodeTableSignatures = {
  'CIR0603.AGECOD.csv': '0958abaf97fbf0ea1f752b62414240d18df309fee26e3e1363d9503a30e140fa',
  'CIR0603.CTYCOD.csv': 'fcba620b57e2e0e5117d846e2cacf6da278643280cc7122f2b31291550b07d20',
  'CIR0603.LITCOD.csv': 'babb74d09684400507ddd7ad58aca5e5b583ab3bda6bbe4c01f147689d91670e',
  'CIR0603.OCCCOD.csv': '3658e6a93642092ac4440fc1a6016983392d21ba2e67a26bbe940834de228a5d',
  'CIR0603.PRTCOD.csv': 'a507b428cbfda9011dd917c49dd9cf812434d6451bd36a14aea964aa40694fcf',
  'CIR0603.PTOCOD.csv': '6d41ba5ebbcfcadf0a3ad3f2570b3b37c4de99432b9b6f2f986558bb806564d1',
  'CIR0603.TRNCOD.csv': '4f498e9b23f1397d26942e3e61b85dd3bab0d2e6a7a44b4c1b180d20852e88ae',
  'CIR0603.TRVCOD.csv': '4f498e9b23f1397d26942e3e61b85dd3bab0d2e6a7a44b4c1b180d20852e88ae',
} as const;

export type NaraCodeTableMember = keyof typeof naraCodeTableSignatures;

/** Reviewed members loaded from `G_R_It_GenEdoc.zip` (excludes malformed `GGRPCOD` and unindexed `DSTCOD`). */
export const naraGenEdocMembers: readonly NaraCodeTableMember[] = [
  'CIR0603.AGECOD.csv',
  'CIR0603.CTYCOD.csv',
  'CIR0603.LITCOD.csv',
  'CIR0603.OCCCOD.csv',
  'CIR0603.PRTCOD.csv',
  'CIR0603.PTOCOD.csv',
  'CIR0603.TRNCOD.csv',
  'CIR0603.TRVCOD.csv',
];

/** Reviewed SHA-256 layout signatures exported for `mirror-sources.ts` (`layoutSignatures`). */
export const naraLayoutSignatures = {
  nara_passenger: '5840a3a2ebadf0f093c886f73b5427c3fd4b61648927d3d07c38a1f9e55e16af',
  nara_manifest: '537f68ecee8e6e2d5e0a34c1147b87aa9d6db6bc21351fc7d8122c06a16556f8',
  nara_village: 'b088a3df23ee909ae76eade2a8dfc4027f2821998f1c667a9cf4ad8eb9e92a14',
  nara_genedoc: 'e309ff5aa102b75cb81f4953c40d101dae7373bd44b7ddf57bf167eefd11ae95',
} as const;

export type NaraLayout = keyof typeof naraLayoutSignatures;

/** Resolve the expected header SHA-256, respecting `layoutSignatures` overrides when wired in tests. */
export function resolveNaraSignature(layout: NaraLayout): string {
  return lookupLayoutSignature(layout) ?? naraLayoutSignatures[layout];
}

export interface ArrivalPortRange {
  max: number;
  min: number;
  port: string;
}

export interface ManifestHeader {
  arrDate: string;
  port: string;
  ship: string;
}

export interface NaraCodeTables {
  arrivalPorts: readonly ArrivalPortRange[];
  countries: ReadonlyMap<string, string>;
  embarkationPorts: ReadonlyMap<string, string>;
  literacy: ReadonlyMap<string, string>;
  occupations: ReadonlyMap<string, string>;
  transit: ReadonlyMap<string, string>;
  travel: ReadonlyMap<string, string>;
}

export interface NaraReferenceTables extends NaraCodeTables {
  manifests: ReadonlyMap<string, ManifestHeader>;
  villages: ReadonlyMap<string, string>;
}

const manifestColumns = new Set(['MID', 'SHIP', 'PORT', 'ARR_DATE']);
const villageColumns = new Set(['VIL', 'CODE', 'P']);
const ageCodeColumns = new Set(['AGE', 'TIP']);
const countryColumns = new Set(['CODE', 'COUNTRY']);
const literacyColumns = new Set(['Litr_CODE', 'LITERACY']);
const occupationColumns = new Set(['CODE', 'OCC']);
const arrivalPortColumns = new Set(['PORT', 'MID_MIN', 'MID_MAX']);
const embarkPortColumns = new Set(['CODE', 'PORT']);
const nameCodeColumns = new Set(['CODE', 'NAME']);

/** Take the first non-empty line of a value (repairs CTYCOD row 097's embedded `099 UN UNKNOWN` newline). */
function firstLine(value: string): string {
  return (
    value
      .split(/\r?\n/u)
      .map((part) => part.trim())
      .find(Boolean) ?? ''
  );
}

/** Parse one two-column lookup CSV member with strict header SHA-256 verification. */
async function readCodeMap(
  chunks: AsyncIterable<Uint8Array>,
  name: string,
  signature: string,
  keyCol: string,
  valueCol: string,
  allowed: ReadonlySet<string>,
  signal: AbortSignal,
  cleanValue: (raw: string) => string = (raw) => raw.trim(),
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for await (const read of csvRows(
    chunks,
    { name, signature, dialect: naraCsvDialect },
    allowed,
    signal,
  )) {
    const row = read();
    const key = (row[keyCol] ?? '').trim();
    const value = cleanValue(row[valueCol] ?? '');
    if (key && value) map.set(key, value);
  }
  return map;
}

/** Parse `CIR0603.HDRSDAT.csv` (`MID`, `SHIP`, `PORT`, `ARR_DATE`) into a manifest lookup map. */
export async function parseManifestHeaders(
  chunks: AsyncIterable<Uint8Array>,
  name: string,
  signal: AbortSignal,
): Promise<Map<string, ManifestHeader>> {
  const manifests = new Map<string, ManifestHeader>();
  const signature = resolveNaraSignature('nara_manifest');
  for await (const read of csvRows(
    chunks,
    { name, signature, dialect: naraCsvDialect },
    manifestColumns,
    signal,
  )) {
    const row = read();
    const mid = (row.MID ?? '').trim();
    if (!mid) continue;
    manifests.set(mid, {
      ship: (row.SHIP ?? '').trim(),
      port: (row.PORT ?? '').trim(),
      arrDate: (row.ARR_DATE ?? '').trim(),
    });
  }
  return manifests;
}

/**
 * Parse a group village table (`CIR0603.{G,I,R}VILCOD.csv`) into a map from uppercased starred
 * spelling variants (`P === "*"`) to their canonical village spelling (`P === ""`).
 */
export async function parseVillageVariants(
  chunks: AsyncIterable<Uint8Array>,
  name: string,
  signal: AbortSignal,
): Promise<Map<string, string>> {
  const canonicalByCode = new Map<string, string>();
  const variants: Array<[variantUpper: string, code: string]> = [];
  const signature = resolveNaraSignature('nara_village');
  for await (const read of csvRows(
    chunks,
    { name, signature, dialect: naraCsvDialect },
    villageColumns,
    signal,
  )) {
    const row = read();
    const village = (row.VIL ?? '').trim();
    const code = (row.CODE ?? '').trim();
    const primary = (row.P ?? '').trim();
    if (!village || !code || !/[\p{L}\p{N}]/u.test(village)) continue;
    if (primary === '') {
      if (!canonicalByCode.has(code)) canonicalByCode.set(code, village);
    } else if (primary === '*') {
      variants.push([village.toUpperCase(), code]);
    }
  }
  const map = new Map<string, string>();
  for (const [variantUpper, code] of variants) {
    const canonical = canonicalByCode.get(code);
    if (canonical && canonical.toUpperCase() !== variantUpper && !map.has(variantUpper)) {
      map.set(variantUpper, canonical);
    }
  }
  return map;
}

/** Extract and header-verify all eight reviewed code tables from `G_R_It_GenEdoc.zip`. */
export async function parseGenEdocArchive(
  archive: Buffer,
  archiveName: string,
  signal: AbortSignal,
): Promise<NaraCodeTables> {
  const memberName = (member: NaraCodeTableMember) => `${archiveName}:${member}`;

  // Verify AGECOD header and the 800=UNKNOWN convention that governs age decoding.
  const ageTable = await readCodeMap(
    zipMember(archive, 'CIR0603.AGECOD.csv'),
    memberName('CIR0603.AGECOD.csv'),
    naraCodeTableSignatures['CIR0603.AGECOD.csv'],
    'AGE',
    'TIP',
    ageCodeColumns,
    signal,
  );
  if (ageTable.get('800')?.toUpperCase() !== 'UNKNOWN') {
    throw new SourceIdentityError(`Unexpected age code mapping in ${archiveName}.`);
  }

  const countries = await readCodeMap(
    zipMember(archive, 'CIR0603.CTYCOD.csv'),
    memberName('CIR0603.CTYCOD.csv'),
    naraCodeTableSignatures['CIR0603.CTYCOD.csv'],
    'CODE',
    'COUNTRY',
    countryColumns,
    signal,
    firstLine,
  );
  const occupations = await readCodeMap(
    zipMember(archive, 'CIR0603.OCCCOD.csv'),
    memberName('CIR0603.OCCCOD.csv'),
    naraCodeTableSignatures['CIR0603.OCCCOD.csv'],
    'CODE',
    'OCC',
    occupationColumns,
    signal,
  );
  const embarkationPorts = await readCodeMap(
    zipMember(archive, 'CIR0603.PTOCOD.csv'),
    memberName('CIR0603.PTOCOD.csv'),
    naraCodeTableSignatures['CIR0603.PTOCOD.csv'],
    'CODE',
    'PORT',
    embarkPortColumns,
    signal,
  );
  const literacy = await readCodeMap(
    zipMember(archive, 'CIR0603.LITCOD.csv'),
    memberName('CIR0603.LITCOD.csv'),
    naraCodeTableSignatures['CIR0603.LITCOD.csv'],
    'Litr_CODE',
    'LITERACY',
    literacyColumns,
    signal,
  );
  const transit = await readCodeMap(
    zipMember(archive, 'CIR0603.TRNCOD.csv'),
    memberName('CIR0603.TRNCOD.csv'),
    naraCodeTableSignatures['CIR0603.TRNCOD.csv'],
    'CODE',
    'NAME',
    nameCodeColumns,
    signal,
  );
  const travel = await readCodeMap(
    zipMember(archive, 'CIR0603.TRVCOD.csv'),
    memberName('CIR0603.TRVCOD.csv'),
    naraCodeTableSignatures['CIR0603.TRVCOD.csv'],
    'CODE',
    'NAME',
    nameCodeColumns,
    signal,
  );

  const arrivalPorts: ArrivalPortRange[] = [];
  for await (const read of csvRows(
    zipMember(archive, 'CIR0603.PRTCOD.csv'),
    {
      name: memberName('CIR0603.PRTCOD.csv'),
      signature: naraCodeTableSignatures['CIR0603.PRTCOD.csv'],
      dialect: naraCsvDialect,
    },
    arrivalPortColumns,
    signal,
  )) {
    const row = read();
    const port = (row.PORT ?? '').trim();
    const minText = (row.MID_MIN ?? '').trim();
    const maxText = (row.MID_MAX ?? '').trim();
    if (!port || !/^\d+$/u.test(minText) || !/^\d+$/u.test(maxText)) {
      throw new SourceIdentityError(`Invalid arrival port range in ${archiveName}.`);
    }
    const min = Number(minText);
    const max = Number(maxText);
    if (min > max) {
      throw new SourceIdentityError(`Inverted arrival port range in ${archiveName}.`);
    }
    arrivalPorts.push({ port, min, max });
  }
  if (arrivalPorts.length === 0) {
    throw new SourceIdentityError(`Empty arrival port table in ${archiveName}.`);
  }

  return {
    arrivalPorts,
    countries,
    embarkationPorts,
    literacy,
    occupations,
    transit,
    travel,
  };
}

/**
 * Resolve the US port of arrival from a numeric `MID` via `CIR0603.PRTCOD.csv`. Per NARA CIR
 * documentation (`573_1-3DP.pdf`, Supplementary User Note 1), all valid manifests outside the four
 * listed port ranges (`BOSTON`, `BALTIMORE`, `NEW ORLEANS`, `PHILADELPHIA`) arrived at `NEW YORK`.
 */
export function resolveArrivalPort(
  mid: string,
  ranges: readonly ArrivalPortRange[],
): string | undefined {
  const trimmed = mid.trim();
  if (!/^\d+$/u.test(trimmed)) return undefined;
  const numeric = Number(trimmed);
  if (!Number.isSafeInteger(numeric) || numeric <= 0) return undefined;
  for (const { port, min, max } of ranges) {
    if (numeric >= min && numeric <= max) return port;
  }
  return 'NEW YORK';
}

function validCalendarDate(raw: string, year: number, month: number, day: number): GenealogyDate {
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return { raw };
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  return probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
    ? { raw, year, month, day }
    : { raw };
}

/**
 * Parse a NARA `HDRSDAT.ARR_DATE` string (`4/4/1894 0:00:00`, `5/30/1848 0:00:00`, ISO, or bare
 * year). Strips the MS Access midnight suffix and verifies calendar validity.
 */
export function parseNaraArrivalDate(raw: string): GenealogyDate | undefined {
  const stated = raw.trim().replace(/[ T]0?0:00:00(?:\.\d+)?Z?$/u, '');
  if (!stated) return undefined;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(stated);
  if (us?.[1] && us[2] && us[3]) {
    return validCalendarDate(stated, Number(us[3]), Number(us[1]), Number(us[2]));
  }
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(stated);
  if (iso?.[1] && iso[2] && iso[3]) {
    return validCalendarDate(stated, Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }
  if (/^\d{4}$/u.test(stated)) {
    const year = Number(stated);
    return year > 0 ? { raw: stated, year } : { raw: stated };
  }
  return { raw: stated };
}

/** Retry the auxiliary download and its consumption together under one deadline. */
export async function fetchWithRetry<T>(
  file: MirrorFile,
  signal: AbortSignal,
  consume: (chunks: AsyncIterable<Uint8Array>, attemptSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(1_800_000)]);
  for (let attempt = 0; ; attempt++) {
    try {
      const attemptSignal = AbortSignal.any([deadline, AbortSignal.timeout(600_000)]);
      const chunks = await openSourceFile(file, attemptSignal, attempt);
      return await consume(chunks, attemptSignal);
    } catch (err) {
      await retryPause(err, attempt, deadline);
    }
  }
}

/**
 * Download, verify (`bytes`, `md5`, header SHA-256), and parse the three NARA auxiliary files
 * (`CIR0603.HDRSDAT.csv`, `G_R_It_GenEdoc.zip`, and `CIR0603.{G,I,R}VILCOD.csv`) into memory
 * before streaming passenger rows.
 */
export async function loadNaraReferenceTables(
  auxiliaryFiles: readonly MirrorFile[],
  signal: AbortSignal,
): Promise<NaraReferenceTables> {
  const byLayout = new Map<string, MirrorFile>();
  for (const file of auxiliaryFiles) byLayout.set(file.layout, file);

  const manifestFile = byLayout.get('nara_manifest');
  const genEdocFile = byLayout.get('nara_genedoc');
  const villageFile = byLayout.get('nara_village');
  if (!manifestFile || !genEdocFile || !villageFile) {
    throw new SourceIdentityError(
      'Missing required NARA auxiliary reference files (HDRSDAT, GenEdoc, or VILCOD).',
    );
  }

  const manifests = await fetchWithRetry(manifestFile, signal, (chunks, attemptSignal) =>
    parseManifestHeaders(checkedBytes(manifestFile, chunks), manifestFile.name, attemptSignal),
  );
  const codeTables = await fetchWithRetry(genEdocFile, signal, async (chunks, attemptSignal) => {
    const archive = await bufferCheckedFile(genEdocFile, chunks);
    return parseGenEdocArchive(archive, genEdocFile.name, attemptSignal);
  });
  const villages = await fetchWithRetry(villageFile, signal, (chunks, attemptSignal) =>
    parseVillageVariants(checkedBytes(villageFile, chunks), villageFile.name, attemptSignal),
  );

  return {
    ...codeTables,
    manifests,
    villages,
  };
}
