/**
 * @fileoverview BIFF8 workbook projection and paced Wayback sync hook for Romanian war dead (`ro_war_dead`).
 * @module services/mirror/romania/war-dead
 */
import type { SyncGenerator, SyncPage } from '@cyanheads/mcp-ts-core/mirror';
import { z } from 'zod';
import type { GenealogyDate } from '../../genealogy/records.js';
import { readExactBuffer, retryPause, SourceIdentityError } from '../download.js';
import type { FileRowsProducer, SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import { formatFileCheckpoint, toRecordRow, verifiedFileStats } from '../mirror-sync.js';
import { nameTokens, surnameIndex } from '../name-tokens.js';
import type { ProjectedRow } from '../project-row.js';
import { openPublisherFile } from '../publisher-files.js';
import { dated, group, joined, present } from '../row-reader.js';
import { findXlsHeaderRow, readXlsSheets, type XlsSheet } from '../xls-rows.js';
import {
  RO_WAR_DEAD_LICENSE,
  RO_WAYBACK_MIN_GAP_MS,
  type RoWarDeadFile,
  roWarDeadFileByName,
} from './manifest.js';

const fold = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s\u00a0]+/g, ' ')
    .trim();

const cleanText = (value: string | undefined): string =>
  (value ?? '').replace(/[\s\u00a0]+/g, ' ').trim();

const meaningful = (value: string | undefined): string => {
  const text = cleanText(value);
  return !text || /^[\s?.\-–—,/]+$/.test(text) ? '' : text;
};

const romanianMonths = new Map<string, number>([
  ['ian', 1],
  ['ianuarie', 1],
  ['feb', 2],
  ['febr', 2],
  ['februarie', 2],
  ['mar', 3],
  ['mart', 3],
  ['martie', 3],
  ['apr', 4],
  ['aprilie', 4],
  ['mai', 5],
  ['iun', 6],
  ['iunie', 6],
  ['iul', 7],
  ['iulie', 7],
  ['aug', 8],
  ['august', 8],
  ['sep', 9],
  ['sept', 9],
  ['septembrie', 9],
  ['oct', 10],
  ['octombrie', 10],
  ['nov', 11],
  ['noemb', 11],
  ['noiembrie', 11],
  ['dec', 12],
  ['decembrie', 12],
]);

const deathYearBounds = [1870, 1955] as const;
const birthYearBounds = [1800, 1935] as const;

function validYmd(
  year: number,
  month: number | undefined,
  day: number | undefined,
  bounds: readonly [number, number],
): boolean {
  if (year < bounds[0] || year > bounds[1]) return false;
  if (month === undefined) return true;
  if (month < 1 || month > 12) return false;
  if (day === undefined) return true;
  if (day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

function makeDate(
  raw: string,
  year: number,
  month: number | undefined,
  day: number | undefined,
  bounds: readonly [number, number],
): GenealogyDate {
  if (!validYmd(year, undefined, undefined, bounds)) return { raw };
  if (month === undefined) return { raw, year };
  if (!validYmd(year, month, undefined, bounds)) return { raw, year };
  if (day === undefined) return { raw, year, month };
  if (!validYmd(year, month, day, bounds)) return { raw, year, month };
  return { raw, year, month, day };
}

/** Parse Romanian military death/birth date formats (ISO serials, DD.MM.YYYY, DD.MM.YY, month names, bare YYYY). */
export function parseRomanianDate(
  input: string,
  bounds: readonly [number, number] = deathYearBounds,
): GenealogyDate | undefined {
  const raw = meaningful(input).replace(/,+\s*$/, '');
  if (!raw) return undefined;

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (iso) return makeDate(raw, Number(iso[1]), Number(iso[2]), Number(iso[3]), bounds);

  const dmy4 = /^(\d{1,2})[.\s]+(\d{1,2})[.,\s]+(\d{4})$/.exec(raw);
  if (dmy4) return makeDate(raw, Number(dmy4[3]), Number(dmy4[2]), Number(dmy4[1]), bounds);

  const dmy2 = /^(\d{1,2})[.,\s]+(\d{1,2})[.,\s]+(\d{2})$/.exec(raw);
  if (dmy2) {
    const yy = Number(dmy2[3]);
    const year = yy <= 55 ? 1900 + yy : 1800 + yy;
    return makeDate(raw, year, Number(dmy2[2]), Number(dmy2[1]), bounds);
  }

  const unknownDay2 = /^(?:_+|\?)\s*\.(\d{1,2})\.(\d{2})$/.exec(raw);
  if (unknownDay2) {
    const yy = Number(unknownDay2[2]);
    const year = yy <= 55 ? 1900 + yy : 1800 + yy;
    return makeDate(raw, year, Number(unknownDay2[1]), undefined, bounds);
  }

  const my = /^(?:\?\.)?(\d{1,2})\.(\d{4})$/.exec(raw);
  if (my) return makeDate(raw, Number(my[2]), Number(my[1]), undefined, bounds);

  const roMonthYear = /^([\p{L}]+)\.?\s+(\d{4})$/u.exec(raw);
  if (roMonthYear) {
    const month = romanianMonths.get(fold(roMonthYear[1] ?? ''));
    if (month !== undefined) return makeDate(raw, Number(roMonthYear[2]), month, undefined, bounds);
  }

  const ymdRo = /^(\d{4})\s+([\p{L}]+)\.?\s*(\d{1,2})?$/u.exec(raw);
  if (ymdRo) {
    const month = romanianMonths.get(fold(ymdRo[2] ?? ''));
    if (month !== undefined) {
      return makeDate(
        raw,
        Number(ymdRo[1]),
        month,
        ymdRo[3] ? Number(ymdRo[3]) : undefined,
        bounds,
      );
    }
  }

  const bareYear = /^(\d{4})$/.exec(raw);
  if (bareYear) return makeDate(raw, Number(bareYear[1]), undefined, undefined, bounds);

  return { raw };
}

function splitDateAndPlace(
  input: string,
  bounds: readonly [number, number],
): { date?: GenealogyDate; place?: string } {
  const raw = meaningful(input).replace(/[,;\s]+$/, '');
  if (!raw) return {};

  const exact = parseRomanianDate(raw, bounds);
  if (exact && (exact.year !== undefined || /^\d{4}-\d{2}-\d{2}$/.test(raw))) {
    return { date: exact };
  }

  const leading =
    /^(\d{4}-\d{2}-\d{2}|\d{1,2}[.\s]+\d{1,2}[.,\s]+\d{4}|\d{1,2}[.,\s]+\d{1,2}[.,\s]+\d{2}|(?:_+|\?)\s*\.\d{1,2}\.\d{2}|\d{4})(?:[,;\s]+(.+))?$/.exec(
      raw,
    );
  if (leading?.[1]) {
    const token = leading[1].trim();
    const parsedDate = parseRomanianDate(token, bounds);
    const place = meaningful(leading[2]);
    if (parsedDate && (parsedDate.year !== undefined || token.length > 4)) {
      return { date: parsedDate, ...(place && { place }) };
    }
    if (place) return { date: { raw: token }, place };
  }

  // Malformed numeric date prefix before a comma (e.g. "01.076.42,", "043.09.45", "28.0742, sector 1").
  const malformedDate = /^(\d{1,3}\.\d{2,4}(?:\.\d{2,4})?)(?:[,;\s]+(.+))?$/.exec(raw);
  if (malformedDate?.[1]) {
    const place = meaningful(malformedDate[2]);
    return { date: { raw: malformedDate[1] }, ...(place && { place }) };
  }

  return { place: raw };
}

const unknownTokenPattern =
  /^(?:necunoscut|necunost|necuniscut|necuoscut|necunsocut|neidentificat|necompletat|anonim|unknown|unbekannt|inconnu|n\.?n\.?)$/;

const unknownStandaloneOrNationalityPattern =
  /^(?:necunoscut|necunost|necuniscut|necuoscut|necunsocut|neidentificat|necompletat|anonim|unknown|unbekannt|inconnu)(?:\s+(?:necunoscut|necunost|neidentificat|romana|roman|algerian|francez|german|austriac|rus|ungur|turc))?$/;

const unknownRolePhrasePattern =
  /^(?:erou|eroul|eroi|eroii|ostas|ostasi|ostasii|militar|militari|soldat|soldati)\b.*\b(?:necun\w*|necuoscut|neidentif\w*|anonim\w*)\b/;

const groupCountPattern = /^\d+\s+(?:ostasi?|eroi|erou|militari?|soldati?)\b/;

function isUnknownNamePart(value: string): boolean {
  const folded = fold(value);
  return !folded || /^[\s?.\-–—]+$/.test(folded) || unknownTokenPattern.test(folded);
}

/** Whether a name string represents an unnamed soldier or group count rather than a named person. */
export function isUnnamedOrGroupEntry(fullName: string): boolean {
  const folded = fold(fullName);
  return (
    !folded ||
    /^[\s?.\-–—]+$/.test(folded) ||
    unknownStandaloneOrNationalityPattern.test(folded) ||
    unknownRolePhrasePattern.test(folded) ||
    groupCountPattern.test(folded)
  );
}

interface ParsedName {
  displayName: string;
  first: string;
  last: string;
}

function parseCombinedName(raw: string, givenFirst: boolean): ParsedName | undefined {
  const cleaned = cleanText(raw);
  if (isUnnamedOrGroupEntry(cleaned)) return undefined;
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return undefined;

  if (givenFirst) {
    if (parts.length === 1) {
      const single = parts[0] ?? '';
      return isUnknownNamePart(single)
        ? undefined
        : { displayName: single, first: '', last: surnameIndex(single) };
    }
    const rawLast = parts.at(-1) ?? '';
    const rawFirst = parts
      .slice(0, -1)
      .filter((part) => !isUnknownNamePart(part))
      .join(' ');
    const lastPart = isUnknownNamePart(rawLast) ? '' : rawLast;
    if (!rawFirst && !lastPart) return undefined;
    return {
      displayName: [rawFirst, lastPart].filter(Boolean).join(' '),
      first: nameTokens(rawFirst).join(' '),
      last: surnameIndex(lastPart),
    };
  }

  if (parts.length === 1) {
    const single = parts[0] ?? '';
    return isUnknownNamePart(single)
      ? undefined
      : { displayName: single, first: '', last: surnameIndex(single) };
  }
  const rawLast = parts[0] ?? '';
  const lastPart = isUnknownNamePart(rawLast) ? '' : rawLast;
  const firstPart = parts
    .slice(1)
    .filter((part) => !isUnknownNamePart(part))
    .join(' ');
  if (!firstPart && !lastPart) return undefined;
  return {
    displayName: [lastPart, firstPart].filter(Boolean).join(' '),
    first: nameTokens(firstPart).join(' '),
    last: surnameIndex(lastPart),
  };
}

function parseSeparateName(rawSurname: string, rawGiven: string): ParsedName | undefined {
  const surname = cleanText(rawSurname);
  const given = cleanText(rawGiven);
  if (isUnnamedOrGroupEntry([surname, given].filter(Boolean).join(' '))) return undefined;
  const lastPart = isUnknownNamePart(surname) || isUnnamedOrGroupEntry(surname) ? '' : surname;
  const firstPart = isUnknownNamePart(given) || isUnnamedOrGroupEntry(given) ? '' : given;
  if (!firstPart && !lastPart) return undefined;
  return {
    displayName: [firstPart, lastPart].filter(Boolean).join(' '),
    first: nameTokens(firstPart).join(' '),
    last: surnameIndex(lastPart),
  };
}

function placesIndex(...values: Array<string | undefined>): string {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    for (const token of nameTokens(value)) {
      if (!seen.has(token)) {
        seen.add(token);
        tokens.push(token);
      }
    }
  }
  return tokens.join(' ');
}

type TabularRole =
  | 'seq'
  | 'surname'
  | 'given'
  | 'full_name_surname_first'
  | 'full_name_given_first'
  | 'rank'
  | 'unit'
  | 'contingent'
  | 'nationality'
  | 'burial_place'
  | 'reburial_place'
  | 'cemetery'
  | 'plot'
  | 'grave_row'
  | 'grave'
  | 'death_date'
  | 'death_place'
  | 'death_date_place'
  | 'birth_date'
  | 'birth_place'
  | 'birth_date_place'
  | 'exhumed'
  | 'reburial_year'
  | 'wwi_flag'
  | 'wwii_flag'
  | 'remarks';

const tabularHeaderRoles = new Map<string, TabularRole>([
  ['nr. crt.', 'seq'],
  ['nr. crt', 'seq'],
  ['nr crt', 'seq'],
  ['nr.', 'seq'],
  ['nr', 'seq'],
  ['id', 'seq'],
  ['numar curent', 'seq'],
  ['numele', 'surname'],
  ['nume', 'surname'],
  ['prenumele', 'given'],
  ['prenume', 'given'],
  ['numele si prenumele', 'full_name_surname_first'],
  ['nume prenume', 'full_name_surname_first'],
  ['nume si prenume', 'full_name_surname_first'],
  ['prenume nume', 'full_name_given_first'],
  ['gradul', 'rank'],
  ['grad', 'rank'],
  ['gradul militar', 'rank'],
  ['unitatea', 'unit'],
  ['unitatea militara', 'unit'],
  ['um', 'unit'],
  ['ctg-ul', 'contingent'],
  ['nationalitatea', 'nationality'],
  ['locul mormantului', 'burial_place'],
  ['locul inhumarii', 'burial_place'],
  ['localitatea in care este situat mormantul', 'burial_place'],
  ['reinhumat in localitatea', 'reburial_place'],
  ['locul reinhumarii', 'reburial_place'],
  ['cimitir', 'cemetery'],
  ['parcela', 'plot'],
  ['randul', 'grave_row'],
  ['nr mormant', 'grave'],
  ['nr ordine in cimitir', 'grave'],
  ['randul si locul inhumarii', 'grave'],
  ['data mortii', 'death_date'],
  ['data decesului', 'death_date'],
  ['anul mortii', 'death_date'],
  ['locul mortii', 'death_place'],
  ['data si locul mortii', 'death_date_place'],
  ['data nasterii', 'birth_date'],
  ['locul nasterii', 'birth_place'],
  ['data si locul nasterii', 'birth_date_place'],
  ['exhumat data si locul', 'exhumed'],
  ['anul', 'reburial_year'],
  ['primul razboi mondial', 'wwi_flag'],
  ['al doilea razboi mondial', 'wwii_flag'],
  ['observatii', 'remarks'],
]);

function* projectTabularSheet(
  sheet: XlsSheet,
  spec: RoWarDeadFile,
  headerArrayIndex: number,
  headers: readonly string[],
): Generator<ProjectedRow | undefined> {
  const roles = headers.map((heading) => {
    const role = tabularHeaderRoles.get(fold(heading));
    if (!role) {
      throw new SourceIdentityError(
        `Unreviewed heading ${JSON.stringify(heading)} in ${spec.name}.`,
      );
    }
    return role;
  });

  const isProPatria = roles.includes('wwi_flag');
  const isRossoska = roles.includes('reburial_year');
  const usesGivenFirst = roles.includes('full_name_given_first');
  const usesSurnameFirst = roles.includes('full_name_surname_first');

  for (const row of sheet.rows.slice(headerArrayIndex + 1)) {
    const fields = new Map<TabularRole, string>();
    for (let col = 0; col < roles.length; col++) {
      const value = cleanText(row.values[col]);
      const role = roles[col];
      if (value && role) fields.set(role, value);
    }

    // Skip 2-row header continuation lines such as ["crt"] / ["CRT"].
    if (fields.size === 1 && fields.has('seq') && /^crt\.?$/i.test(fields.get('seq') ?? '')) {
      yield;
      continue;
    }

    const name = usesGivenFirst
      ? parseCombinedName(fields.get('full_name_given_first') ?? '', true)
      : usesSurnameFirst
        ? parseCombinedName(fields.get('full_name_surname_first') ?? '', false)
        : parseSeparateName(fields.get('surname') ?? '', fields.get('given') ?? '');

    if (!name) {
      yield;
      continue;
    }

    const rank = meaningful(fields.get('rank'));
    const unit = meaningful(fields.get('unit'));
    const contingent = meaningful(fields.get('contingent'));
    const nationality = meaningful(fields.get('nationality'));
    const burialPlace = meaningful(fields.get('burial_place'));
    let reburialPlace = meaningful(fields.get('reburial_place'));
    // Zvolen r8200 records a stray single-letter typo "v" in the reburial locality column.
    if (reburialPlace === 'v' && spec.defaultPlace?.startsWith('Zvolen')) reburialPlace = '';
    const cemetery = meaningful(fields.get('cemetery'));
    const plot = meaningful(fields.get('plot'));
    const graveRow = meaningful(fields.get('grave_row'));
    const grave = meaningful(fields.get('grave'));
    const exhumed = meaningful(fields.get('exhumed'));
    const reburialYear = isRossoska ? meaningful(fields.get('reburial_year')) : '';

    let deathDate = parseRomanianDate(fields.get('death_date') ?? '', deathYearBounds);
    let deathPlace = meaningful(fields.get('death_place'));
    const deathDatePlace = fields.get('death_date_place');
    if (deathDatePlace) {
      const split = splitDateAndPlace(deathDatePlace, deathYearBounds);
      deathDate ??= split.date;
      if (split.place) deathPlace = joined(deathPlace, split.place);
    }

    let birthDate = parseRomanianDate(fields.get('birth_date') ?? '', birthYearBounds);
    let birthPlace = meaningful(fields.get('birth_place'));
    const birthDatePlace = fields.get('birth_date_place');
    if (birthDatePlace) {
      const split = splitDateAndPlace(birthDatePlace, birthYearBounds);
      birthDate ??= split.date;
      if (split.place) birthPlace = joined(birthPlace, split.place);
    }

    let conflict: string | undefined;
    let age: string | undefined;
    let remarks = meaningful(fields.get('remarks'));
    if (isProPatria) {
      // In Pro Patria, the WWII column is visually merged into the adjacent Observații column ("1"/"2").
      if (fields.get('wwi_flag') === '1') conflict = 'First World War';
      if (fields.get('wwii_flag') === '1' || remarks === '1' || remarks === '2') {
        conflict = 'Second World War';
        if (remarks === '1' || remarks === '2') remarks = '';
      }
    } else if (remarks && /^\d+\s+(?:de\s+)?ani$/i.test(remarks)) {
      age = remarks;
      remarks = '';
    }

    const burial = isRossoska ? '' : joined(burialPlace, reburialPlace);
    const reburialSite = isRossoska ? reburialPlace : '';
    const eventPlace = burial || deathPlace || spec.defaultPlace;

    const details = present({
      list: spec.list,
      license: RO_WAR_DEAD_LICENSE,
      rank,
      unit,
      contingent,
      nationality,
      conflict,
      age,
      birth_date: dated(birthDate),
      birth_place: birthPlace,
      death_place: deathPlace && deathPlace !== eventPlace ? deathPlace : undefined,
      burial_place: reburialSite || (burial && burial !== eventPlace ? burial : undefined),
      cemetery,
      plot,
      grave_row: graveRow,
      grave,
      exhumed,
      reburial_year: reburialYear,
      remarks,
    });

    yield {
      first: name.first,
      last: name.last,
      place: placesIndex(
        eventPlace,
        spec.defaultPlace,
        burialPlace,
        reburialPlace,
        cemetery,
        deathPlace,
        birthPlace,
        exhumed,
      ),
      record: {
        record_type: 'military death',
        persons: [{ name: name.displayName, role: 'soldier' }],
        ...(deathDate && { event_date: deathDate }),
        ...(eventPlace && { event_place: eventPlace }),
        details,
      },
    };
  }
}

function* projectIndependence1877Sheet(
  sheet: XlsSheet,
  spec: RoWarDeadFile,
  headerArrayIndex: number,
): Generator<ProjectedRow | undefined> {
  let currentUnit = '';
  for (const row of sheet.rows.slice(headerArrayIndex + 1)) {
    const seq = cleanText(row.values[0]);
    const rankCell = cleanText(row.values[1]);
    const nameCell = cleanText(row.values[2]);
    const districtCell = cleanText(row.values[3]);

    if (
      fold(districtCell) === 'districtul' ||
      (seq === '1' && rankCell === '2' && nameCell === '3')
    ) {
      yield;
      continue;
    }
    if (/^total\b/i.test(fold(rankCell)) || /^total\b/i.test(fold(seq))) {
      yield;
      continue;
    }
    if (!/^\d+\.?$/.test(seq)) {
      if (districtCell && /^(?:BATALIONUL|REGIMENTUL)\b/i.test(districtCell)) {
        currentUnit = districtCell;
      }
      yield;
      continue;
    }

    const name = parseCombinedName(nameCell, false);
    if (!name) {
      yield;
      continue;
    }

    const rank = meaningful(rankCell);
    const rawDistrict = meaningful(districtCell);
    const districtIsNote = /^necunoscut\b/i.test(fold(rawDistrict));
    const district = districtIsNote ? '' : rawDistrict;
    const commune = meaningful(row.values[6]);
    const birthPlace = joined(commune, district);

    const rawBirth = meaningful(row.values[7]);
    let birthDate: GenealogyDate | undefined;
    let birthNote = '';
    if (rawBirth) {
      const parsed = parseRomanianDate(rawBirth, birthYearBounds);
      if (parsed?.year !== undefined) birthDate = parsed;
      else birthNote = rawBirth;
    }

    const yearText = meaningful(row.values[8]);
    const monthText = meaningful(row.values[9]);
    const dayText = meaningful(row.values[10]);
    let deathDate: GenealogyDate | undefined;
    if (yearText || monthText || dayText) {
      const rawDate = [dayText, monthText, yearText].filter(Boolean).join(' ');
      const yearNum = /^\d{4}$/.test(yearText) ? Number(yearText) : undefined;
      const monthNum = monthText
        ? romanianMonths.get(fold(monthText).replace(/\.$/, ''))
        : undefined;
      const dayNum = /^\d{1,2}$/.test(dayText) ? Number(dayText) : undefined;
      deathDate =
        yearNum !== undefined
          ? makeDate(rawDate, yearNum, monthNum, dayNum, deathYearBounds)
          : { raw: rawDate };
    }

    const battle = meaningful(row.values[11]);
    const remarks = joined(districtIsNote ? rawDistrict : '', birthNote);

    yield {
      first: name.first,
      last: name.last,
      place: placesIndex(battle, birthPlace),
      record: {
        record_type: 'military death',
        persons: [{ name: name.displayName, role: 'soldier' }],
        ...(deathDate && { event_date: deathDate }),
        ...(battle && { event_place: battle }),
        details: present({
          list: spec.list,
          license: RO_WAR_DEAD_LICENSE,
          rank,
          unit: currentUnit || undefined,
          birth_date: dated(birthDate),
          birth_place: birthPlace,
          remarks,
        }),
      },
    };
  }
}

interface KaragandaAccumulator {
  address: string[];
  birth: string[];
  capture: string[];
  county: string[];
  death: string[];
  name: string[];
  rank: string[];
  transfers: string[];
}

function finalizeKaragandaEntry(
  entry: KaragandaAccumulator,
  spec: RoWarDeadFile,
): ProjectedRow | undefined {
  const name = parseCombinedName(entry.name.join(' '), false);
  if (!name) return undefined;

  const birthLines = entry.birth.map(cleanText).filter(Boolean);
  let birthDate: GenealogyDate | undefined;
  const birthPlaceParts: string[] = [];
  for (let i = 0; i < birthLines.length; i++) {
    const line = birthLines[i] ?? '';
    if (i === 0) {
      const split = splitDateAndPlace(line, birthYearBounds);
      if (split.date) birthDate = split.date;
      if (split.place) birthPlaceParts.push(split.place.replace(/,+$/, ''));
    } else {
      const cleaned = line.replace(/,+$/, '');
      if (cleaned && !birthPlaceParts.includes(cleaned)) birthPlaceParts.push(cleaned);
    }
  }
  const county = meaningful(entry.county.join(' '));
  const birthSoFar = birthPlaceParts.join(', ');
  const countyTokens = nameTokens(county);
  const birthSoFarTokens = new Set(nameTokens(birthSoFar));
  const needsCounty =
    county !== '' &&
    (countyTokens.length === 0 || countyTokens.some((token) => !birthSoFarTokens.has(token)));
  const birthPlace = needsCounty ? joined(...birthPlaceParts, county) : joined(...birthPlaceParts);

  const address = entry.address
    .map((line) => cleanText(line).replace(/,+$/, ''))
    .filter((line) => meaningful(line) !== '')
    .join(', ');
  const rank = meaningful(entry.rank.join(' '));

  const captureLines = entry.capture.map(cleanText).filter((line) => meaningful(line) !== '');
  let captureDate: GenealogyDate | undefined;
  const capturePlaceParts: string[] = [];
  for (let i = 0; i < captureLines.length; i++) {
    const line = captureLines[i] ?? '';
    if (i === 0) {
      const split = splitDateAndPlace(line, deathYearBounds);
      if (split.date) captureDate = split.date;
      if (split.place) capturePlaceParts.push(split.place.replace(/,+$/, ''));
    } else {
      capturePlaceParts.push(line.replace(/,+$/, ''));
    }
  }
  const capturePlace = capturePlaceParts.join(', ');
  const captured = group({
    date: dated(captureDate),
    place: capturePlace || undefined,
  });

  const transfers = entry.transfers
    .map((line) => cleanText(line).replace(/,+$/, ''))
    .filter((line) => meaningful(line) !== '')
    .join(', ');

  const deathLines = entry.death.map(cleanText).filter((line) => meaningful(line) !== '');
  let deathDate: GenealogyDate | undefined;
  const graveParts: string[] = [];
  for (let i = 0; i < deathLines.length; i++) {
    const line = deathLines[i] ?? '';
    if (i === 0) {
      const split = splitDateAndPlace(line, deathYearBounds);
      if (split.date) deathDate = split.date;
      if (split.place) graveParts.push(split.place.replace(/,+$/, ''));
    } else {
      graveParts.push(line.replace(/,+$/, ''));
    }
  }
  const grave = graveParts.join(', ');
  const eventPlace = spec.defaultPlace ?? 'Karaganda, Kazahstan';

  return {
    first: name.first,
    last: name.last,
    place: placesIndex(eventPlace, birthPlace, county, address, capturePlace),
    record: {
      record_type: 'military death',
      persons: [{ name: name.displayName, role: 'soldier' }],
      ...(deathDate && { event_date: deathDate }),
      event_place: eventPlace,
      details: present({
        list: spec.list,
        license: RO_WAR_DEAD_LICENSE,
        rank,
        birth_date: dated(birthDate),
        birth_place: birthPlace,
        address,
        captured,
        transfers,
        grave,
      }),
    },
  };
}

function* projectKaragandaSheet(
  sheet: XlsSheet,
  spec: RoWarDeadFile,
  headerArrayIndex: number,
): Generator<ProjectedRow | undefined> {
  let shift = 0;
  let current: KaragandaAccumulator | undefined;

  for (const row of sheet.rows.slice(headerArrayIndex + 1)) {
    const joinedLine = fold(row.values.join(' '));
    // Repeated county-section header block (Argeș block shifts 1 column right).
    if (
      joinedLine.includes('anul si locul nasterii') ||
      joinedLine.includes('evidenta transferarilor')
    ) {
      if (current) {
        yield finalizeKaragandaEntry(current, spec);
        current = undefined;
      }
      const nrCol = row.values.findIndex((cell) => fold(cell).startsWith('nr'));
      shift = Math.max(nrCol, 0);
      continue;
    }

    // County section banner ("Născuţi în judeţul ...", "Năcut în judeţul ...", "- născuţi în ... -").
    if (
      /^-?\s*na(?:s|sc)?cuti?\s+in\b/.test(joinedLine) ||
      joinedLine.includes('nascuti in judet') ||
      joinedLine.includes('nascuti in municipiul') ||
      joinedLine.includes('nacut in judet')
    ) {
      if (current) {
        yield finalizeKaragandaEntry(current, spec);
        current = undefined;
      }
      continue;
    }

    const seqCell = cleanText(row.values[shift]);
    const nameCell = cleanText(row.values[shift + 1]);
    const deathCell = cleanText(row.values[shift + 8]);

    // Sub-header continuation ("Crt", "Locul unde este îngropat").
    if (
      (/^crt\.?$/i.test(seqCell) || fold(deathCell) === 'locul unde este ingropat') &&
      !nameCell
    ) {
      continue;
    }

    // Column-index line ("0,1,2..." or "1,2,3...").
    if (
      (seqCell === '0' && nameCell === '1') ||
      (seqCell === '1' && nameCell === '2' && cleanText(row.values[shift + 2]) === '3')
    ) {
      continue;
    }

    if (/^\d+\.?$/.test(seqCell)) {
      if (current) yield finalizeKaragandaEntry(current, spec);
      current = {
        name: [],
        birth: [],
        county: [],
        address: [],
        rank: [],
        capture: [],
        transfers: [],
        death: [],
      };
    }

    if (!current) continue;
    const append = (target: string[], offset: number) => {
      const value = cleanText(row.values[shift + offset]);
      if (value) target.push(value);
    };
    append(current.name, 1);
    append(current.birth, 2);
    append(current.county, 3);
    append(current.address, 4);
    append(current.rank, 5);
    append(current.capture, 6);
    append(current.transfers, 7);
    append(current.death, 8);
  }

  if (current) yield finalizeKaragandaEntry(current, spec);
}

/**
 * Validate a decoded Romanian war-dead `.xls` workbook against its reviewed sheet name, header
 * row index, and SHA-256 layout signature, then yield one `ProjectedRow` per named entry
 * (`undefined` for excluded unnamed, group, or structural rows).
 */
export function* projectRomaniaWorkbook(
  sheets: readonly XlsSheet[],
  spec: RoWarDeadFile,
): Generator<ProjectedRow | undefined> {
  const sheet = sheets.find((candidate) => candidate.name === spec.sheetName);
  if (!sheet) {
    throw new SourceIdentityError(
      `Expected worksheet ${JSON.stringify(spec.sheetName)} was not found in ${spec.name}.`,
    );
  }
  const header = findXlsHeaderRow(sheet, {
    name: spec.name,
    maxRowIndex: Math.max(6, spec.headerRow),
  });
  if (header.rowIndex !== spec.headerRow || header.signature !== spec.layoutSignature) {
    throw new SourceIdentityError(
      `Layout signature changed for ${spec.name} (${sheet.name}@r${header.rowIndex}).`,
    );
  }

  switch (spec.schema) {
    case 'tabular':
      yield* projectTabularSheet(sheet, spec, header.arrayIndex, header.headers);
      return;
    case 'independence_1877':
      yield* projectIndependence1877Sheet(sheet, spec, header.arrayIndex);
      return;
    case 'karaganda_multirow':
      yield* projectKaragandaSheet(sheet, spec, header.arrayIndex);
      return;
  }
}

/**
 * Verify exact bytes and MD5 of a downloaded `.xls` stream, decode BIFF8 sheets, verify the
 * reviewed layout signature, and yield projected rows.
 */
export const readRomaniaFileRows: FileRowsProducer = async function* (file, chunks, context) {
  const spec = roWarDeadFileByName.get(file.name);
  if (!spec) {
    throw new SourceIdentityError(`Unreviewed Romanian war-dead file ${file.name}.`);
  }
  const { buffer, md5 } = await readExactBuffer(chunks, file.bytes, file.name, context.signal);
  if (md5 !== file.md5) {
    throw new SourceIdentityError(`Download digest did not match reviewed MD5 for ${file.name}.`);
  }
  const sheets = readXlsSheets(buffer, file.name);
  yield* projectRomaniaWorkbook(sheets, spec);
};

const cursorSchema = z.object({
  file: z.number().int().min(0),
  ordinal: z.number().int().min(0),
  accepted: z.number().int().min(0),
});

/**
 * Build a resumable `SyncGenerator` for `ro_war_dead` that fetches pinned Wayback Machine `.xls`
 * snapshots sequentially with `minGapMs` spacing and `allowMissingContentLength: true`, verifying
 * exact byte length, MD5, and per-file BIFF8 layout signature before writing rows.
 */
export function createRomaniaWarDeadSync(
  files: readonly MirrorFile[],
  options: { minGapMs?: number | undefined } = {},
): SyncGenerator {
  const minGapMs = options.minGapMs ?? RO_WAYBACK_MIN_GAP_MS;
  return async function* ({ cursor, checkpoint, signal }) {
    let resume =
      cursor === undefined
        ? { file: 0, ordinal: 0, accepted: 0 }
        : cursorSchema.parse(JSON.parse(cursor));
    let earlier = verifiedFileStats(checkpoint);
    if (
      resume.file !== earlier.length ||
      resume.file > files.length ||
      resume.accepted > resume.ordinal ||
      (resume.file === files.length && resume.ordinal !== 0)
    ) {
      throw new SourceIdentityError('Mirror resume position exceeds the reviewed source files.');
    }

    for (const [fileIndex, file] of files.entries()) {
      if (fileIndex < resume.file) continue;
      const spec = roWarDeadFileByName.get(file.name);
      if (!spec) {
        throw new SourceIdentityError(`Unreviewed Romanian war-dead file ${file.name}.`);
      }
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_800_000)]);
      for (let attempt = 0; ; attempt++) {
        try {
          const attemptSignal = AbortSignal.any([deadline, AbortSignal.timeout(600_000)]);
          const chunks = await openPublisherFile(file, attemptSignal, {
            allowMissingContentLength: true,
            minGapMs,
          });
          const { buffer, md5 } = await readExactBuffer(
            chunks,
            file.bytes,
            file.name,
            attemptSignal,
          );
          if (md5 !== file.md5) {
            throw new SourceIdentityError(
              `Download digest did not match reviewed MD5 for ${file.name}.`,
            );
          }
          const sheets = readXlsSheets(buffer, file.name);
          let ordinal = 0;
          let accepted = resume.accepted;
          let batch: SyncPage['records'] = [];

          for (const projected of projectRomaniaWorkbook(sheets, spec)) {
            attemptSignal.throwIfAborted();
            ordinal++;
            if (ordinal <= resume.ordinal) continue;
            if (projected) {
              accepted++;
              batch.push(toRecordRow(fileIndex, ordinal, projected));
            }
            if (batch.length >= 1000) {
              const page: SyncPage = {
                records: batch,
                cursor: JSON.stringify({ file: fileIndex, ordinal, accepted }),
              };
              yield page;
              resume = { file: fileIndex, ordinal, accepted };
              batch = [];
            }
          }

          if (ordinal < resume.ordinal) {
            throw new SourceIdentityError(
              `Download resume position exceeded row count for ${file.name}.`,
            );
          }
          const finalCheckpoint = formatFileCheckpoint([...earlier, { input: ordinal, accepted }]);
          const finalPage: SyncPage = {
            records: batch,
            cursor: JSON.stringify({ file: fileIndex + 1, ordinal: 0, accepted: 0 }),
            checkpoint: finalCheckpoint,
          };
          yield finalPage;
          resume = { file: fileIndex + 1, ordinal: 0, accepted: 0 };
          earlier = verifiedFileStats(finalCheckpoint);
          break;
        } catch (err) {
          await retryPause(err, attempt, deadline);
        }
      }
    }
  };
}

/** Store sync hook registered for `ro_war_dead` in `register-sources.ts`. */
export const roWarDeadHook: SourceStoreHook = {
  createSync: ({ files }) => createRomaniaWarDeadSync(files),
  readFileRows: readRomaniaFileRows,
};
