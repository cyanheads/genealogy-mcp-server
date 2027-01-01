/** @fileoverview Query the publishing portal with a fixed projection and the same predicate for count and page. */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, serializationError } from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '../../config/server-config.js';
import { datasetDate } from '../genealogy/dataset-date.js';
import { commaParts, foldWords, matchesWholeName } from '../genealogy/name-folding.js';
import {
  birthYearRange,
  cutoffNotice,
  estimatedBirthNotice,
  recordedBirthNotice,
  toRecordPage,
  undatedNotice,
  yearRangeText,
} from '../genealogy/record-page.js';
import type { GenealogyRecord, RecordPage, RecordQuery } from '../genealogy/records.js';
import { overlapsYears, type ReadDate, readColumnDate } from '../genealogy/source-date.js';
import { requestJson } from '../genealogy/upstream.js';
import { parishMatches, parishPeople, parishPredicate } from './acadian-parish.js';
import { detailField, type Index, type Party, type WholeName } from './index-definition.js';
import { datasetMetadataUrl, indexes } from './indexes.js';
import { addMarriageParties } from './nyc-marriages.js';
import { cell, type Row, rowSchema, surnameCell } from './socrata-row.js';
import {
  birthDateYearPredicate,
  containsWords,
  literal,
  matches,
  matchesGivenName,
  matchesSurname,
  startsWithSurname,
  startsWithWords,
} from './soql.js';
import { usStateCodes } from './us-state-codes.js';

const pacers = new Map(
  [...new Set(indexes.map((index) => index.portal))].map((portal) => [
    portal,
    createPacer({ name: portal, maxConcurrent: 3, minStartGapMs: 50, maxQueueDepth: 100 }),
  ]),
);
const metadataSchema = z.object({ rowsUpdatedAt: z.number().finite().positive() });

const countSchema = z.tuple([z.object({ matches: z.string().regex(/^\d+$/) })]);
const ageGroups = z.array(
  z.object({ year: z.string(), age: z.string(), matches: z.string().regex(/^\d+$/) }),
);
const projectionPage = 50_000;
/** Rows read per request when a source's rows are filtered here. */
const scanPage = 5000;

/** The day a dataset's rows last changed, from its view metadata. */
function datasetAsOf(index: Index, signal: AbortSignal) {
  return datasetDate(
    datasetMetadataUrl(index),
    (body) => {
      const parsed = metadataSchema.safeParse(body);
      return parsed.success
        ? new Date(parsed.data.rowsUpdatedAt * 1000).toISOString().slice(0, 10)
        : undefined;
    },
    signal,
  );
}

/** Resolve the live or cached `as_of` date for a Socrata source ID. */
export function socrataAsOf(sourceId: string, signal: AbortSignal): Promise<string | undefined> {
  const index = indexes.find((entry) => entry.id === sourceId);
  return index ? datasetAsOf(index, signal) : Promise.resolve(undefined);
}

const historicalYears = 101;
/** The latest birth year of people the historical privacy policy lets this server name. */
const latestVisibleBirth = () => new Date().getUTCFullYear() - historicalYears;

/** Event date of a row with the years it can stand for. */
function rowDate(index: Index, row: Row): ReadDate | undefined {
  if (index.readDate) return index.readDate(row);
  const raw = cell(row, index.date);
  if (raw === undefined) return;
  const date = readColumnDate(raw, {
    yearOnly: index.date === 'year',
    month: cell(row, 'month'),
    day: cell(row, 'day'),
  });
  return { date, ...(date.year !== undefined && { years: [date.year, date.year] as const }) };
}

/** The birth years a row's age at its event allows. */
function birthYears(index: Index, row: Row) {
  const age = index.age?.read(row);
  const year = index.age?.year(row);
  return age === undefined || year === undefined ? undefined : birthYearRange(year, age);
}

function personName(row: Row, party: Party | WholeName) {
  if ('name' in party) return cell(row, party.name);
  const part = (column: string | undefined) => (column ? cell(row, column) : undefined);
  return (
    [part(party.first), part(party.middle), surnameCell(row, party.last), part(party.suffix)]
      .filter(Boolean)
      .join(' ') || undefined
  );
}

/** A parent or witness the source names only as unknown says nothing, so it is left out. */
const unstatedName = /^(?:(?:unknown|not stated|not known|not recorded) ?)+$/iu;

const vaVeteranParty: Party = {
  role: 'veteran',
  first: 'v_first_name',
  middle: 'v_mid_name',
  last: 'v_last_name',
  suffix: 'v_suffix',
};
const vaVeteranSelect =
  'cem_name,section_id,row_num,site_num,d_first_name,d_last_name,d_death_date';
const vaVeteranPrefix = "relationship = 'Veteran (Self)' AND d_death_date is not null AND (";
const vaVeteranLookupLimit = '5000';
/** Keep every batched veteran-lookup URL comfortably under Socrata's query-length ceiling. */
const vaVeteranMaxUrlLength = 6_000;
/** Dedicated budget for optional VA veteran lookups so stalled retries degrade well before the 48s call deadline. */
const vaVeteranLookupBudgetMs = 10_000;
const vaVeteranOmittedNotice =
  'Historical privacy filtering omits veteran names on family burial rows without an unambiguous deceased Veteran (Self) record at the same gravesite.';
const vaVeteranDegradedNotice =
  'Could not complete the VA deceased-veteran lookup; unverified veteran names on family burial rows were omitted.';

interface VaLookupTarget {
  cemName: string;
  firstName: string;
  lastName: string;
  rowNum: string | undefined;
  sectionId: string;
  siteNum: string;
}

interface VaVeteranLookupResult {
  degraded: boolean;
  omitted: boolean;
  verified: ReadonlyMap<string, string>;
}

const isVaFamilyRow = (index: Index, row: Row) =>
  index.id === 'va_gravesites' && cell(row, 'relationship') !== 'Veteran (Self)';

function hasVaVeteranFields(row: Row): boolean {
  return Boolean(
    cell(row, 'v_first_name') ||
      cell(row, 'v_mid_name') ||
      surnameCell(row, 'v_last_name') ||
      cell(row, 'v_suffix'),
  );
}

function vaLookupKey(target: VaLookupTarget): string {
  return [
    target.cemName.toUpperCase(),
    target.sectionId.toUpperCase(),
    target.siteNum.toUpperCase(),
    target.rowNum?.toUpperCase() ?? '',
    target.firstName.toUpperCase(),
    target.lastName.toUpperCase(),
  ].join('\0');
}

function vaRowLookupTarget(row: Row): VaLookupTarget | undefined {
  const cemName = cell(row, 'cem_name');
  const sectionId = cell(row, 'section_id');
  const siteNum = cell(row, 'site_num');
  const firstName = cell(row, 'v_first_name');
  const lastName = surnameCell(row, 'v_last_name');
  if (
    !cemName ||
    !sectionId ||
    !siteNum ||
    !firstName ||
    !lastName ||
    unstatedName.test(firstName) ||
    unstatedName.test(lastName)
  )
    return undefined;
  return {
    cemName,
    sectionId,
    siteNum,
    rowNum: cell(row, 'row_num'),
    firstName,
    lastName,
  };
}

function vaTargetClause(target: VaLookupTarget): string {
  /**
   * Site keys use exact equality so data.va.gov hits its column indexes rather than full-table
   * scanning 8.4M rows; row_num is pinned (or required null) to isolate columbarium niches.
   */
  const parts = [
    `cem_name = ${literal(target.cemName)}`,
    `section_id = ${literal(target.sectionId)}`,
    `site_num = ${literal(target.siteNum)}`,
    target.rowNum !== undefined ? `row_num = ${literal(target.rowNum)}` : 'row_num is null',
    `upper(trim(d_first_name)) = ${literal(target.firstName.toUpperCase())}`,
    `upper(trim(d_last_name)) = ${literal(target.lastName.toUpperCase())}`,
  ];
  return `(${parts.join(' AND ')})`;
}

function vaVeteranQueryParams(clauses: readonly string[]): Record<string, string> {
  return {
    $select: vaVeteranSelect,
    $where: `${vaVeteranPrefix}${clauses.join(' OR ')})`,
    $limit: vaVeteranLookupLimit,
  };
}

function vaVeteranUrlLength(index: Index, clauses: readonly string[]): number {
  const url = new URL(`https://${index.portal}/resource/${index.dataset}.json`);
  url.search = new URLSearchParams(vaVeteranQueryParams(clauses)).toString();
  return url.toString().length;
}

function chunkVaClauses(index: Index, targets: readonly VaLookupTarget[]): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  for (const target of targets) {
    const clause = vaTargetClause(target);
    if (
      current.length > 0 &&
      vaVeteranUrlLength(index, [...current, clause]) > vaVeteranMaxUrlLength
    ) {
      batches.push(current);
      current = [clause];
    } else {
      current.push(clause);
    }
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * Verify which VA family burial rows on this page refer to a veteran recorded as deceased in the
 * same gravesite (including columbarium row_num). Batches run sequentially (at most one pacer slot)
 * under a bounded budget and degrade safely on upstream errors while preserving caller aborts.
 */
async function lookupVaDeceasedVeterans(
  index: Index,
  rows: readonly Row[],
  signal: AbortSignal,
): Promise<VaVeteranLookupResult> {
  const targets = new Map<string, VaLookupTarget>();
  let hasSkippedFamilyRow = false;
  for (const row of rows) {
    if (!isVaFamilyRow(index, row) || !hasVaVeteranFields(row)) continue;
    const target = vaRowLookupTarget(row);
    if (!target) {
      hasSkippedFamilyRow = true;
      continue;
    }
    const key = vaLookupKey(target);
    if (!targets.has(key)) targets.set(key, target);
  }
  if (targets.size === 0) {
    return { verified: new Map(), omitted: hasSkippedFamilyRow, degraded: false };
  }
  const batches = chunkVaClauses(index, [...targets.values()]);
  const datesByKey = new Map<string, Set<string>>();
  const lookupBudget = new AbortController();
  const budgetTimer = setTimeout(
    () =>
      lookupBudget.abort(new DOMException('VA deceased-veteran lookup timed out.', 'TimeoutError')),
    vaVeteranLookupBudgetMs,
  );
  budgetTimer.unref?.();
  const lookupSignal = AbortSignal.any([signal, lookupBudget.signal]);
  let degraded = false;
  try {
    for (const batch of batches) {
      signal.throwIfAborted();
      if (lookupBudget.signal.aborted) {
        degraded = true;
        break;
      }
      const raw = await read(index, vaVeteranQueryParams(batch), lookupSignal);
      const vetRows = rowSchema.parse(raw);
      for (const vetRow of vetRows) {
        if ('relationship' in vetRow && cell(vetRow, 'relationship') !== 'Veteran (Self)') continue;
        const cemName = cell(vetRow, 'cem_name');
        const sectionId = cell(vetRow, 'section_id');
        const siteNum = cell(vetRow, 'site_num');
        const firstName = cell(vetRow, 'd_first_name');
        const lastName = surnameCell(vetRow, 'd_last_name');
        const deathDate = cell(vetRow, 'd_death_date');
        if (
          !cemName ||
          !sectionId ||
          !siteNum ||
          !firstName ||
          !lastName ||
          !deathDate ||
          readColumnDate(deathDate, { yearOnly: false }).year === undefined
        )
          continue;
        const key = vaLookupKey({
          cemName,
          sectionId,
          siteNum,
          rowNum: cell(vetRow, 'row_num'),
          firstName,
          lastName,
        });
        if (!targets.has(key)) continue;
        let dates = datesByKey.get(key);
        if (!dates) {
          dates = new Set();
          datesByKey.set(key, dates);
        }
        dates.add(deathDate);
      }
    }
  } catch (error) {
    if (signal.aborted) throw error;
    degraded = true;
  } finally {
    clearTimeout(budgetTimer);
  }
  const verified = new Map<string, string>();
  for (const [key, dates] of datesByKey) {
    if (dates.size === 1) {
      const [deathDate] = dates;
      if (deathDate !== undefined) verified.set(key, deathDate);
    }
  }
  const omitted = hasSkippedFamilyRow || [...targets.keys()].some((key) => !verified.has(key));
  return { verified, omitted, degraded };
}

/** A parent or spouse can outlive the person by many years, so a recent death can name a living one. */
const checksKin = (index: Index, protectedMode: boolean) =>
  protectedMode && index.kind === 'death' && index.relatives !== undefined;
/** The fewest years by which a parent is older than a child, and the youngest age of a spouse. */
const youngestKin = 12;

function normalize(
  index: Index,
  row: Row,
  protectedMode: boolean,
  vaVerified?: ReadonlyMap<string, string>,
): GenealogyRecord {
  const eventDate = rowDate(index, row)?.date;
  const born = birthYears(index, row);
  const died = eventDate?.year ?? Infinity;
  const bornBefore = (year: number) =>
    !checksKin(index, protectedMode) || year - youngestKin <= latestVisibleBirth();
  const showsSpouse = bornBefore(died);
  const showsParents = bornBefore(born?.[1] ?? died);
  const vaFamily = isVaFamilyRow(index, row);
  const vaTarget = vaFamily && protectedMode ? vaRowLookupTarget(row) : undefined;
  const veteranDeathDate = vaTarget ? vaVerified?.get(vaLookupKey(vaTarget)) : undefined;
  const details: GenealogyRecord['details'] = {
    publisher: index.publisher,
    dataset: index.dataset,
    metadata_url: datasetMetadataUrl(index),
    ...(index.portal === 'data.cityofnewyork.us' && {
      transformation: 'Fields projected and normalized from the published NYC index.',
    }),
  };
  for (const entry of index.detail) {
    const { column, key, rewrite } = detailField(entry);
    if (protectedMode && column.startsWith('v_') && vaFamily && veteranDeathDate === undefined)
      continue;
    if (key === 'spouse' && !showsSpouse) continue;
    const value = row[column];
    if (typeof value === 'string') {
      const stated = (column.endsWith('last_name') ? surnameCell : cell)(row, column);
      const shown = stated === undefined ? undefined : rewrite ? rewrite(value) : value;
      if (shown !== undefined) details[key] = shown;
    } else if (value)
      details[key] = value.description
        ? { url: value.url, description: value.description }
        : { url: value.url };
  }
  if (veteranDeathDate !== undefined) details.veteran_death_date = veteranDeathDate;
  if (born) details.estimated_birth_year = yearRangeText(born);
  const rawVeteranName =
    vaFamily && (!protectedMode || veteranDeathDate !== undefined)
      ? personName(row, vaVeteranParty)
      : undefined;
  const veteranName =
    rawVeteranName && !unstatedName.test(rawVeteranName) ? rawVeteranName : undefined;
  const persons = [
    ...index.parties.flatMap((party) => {
      const name = personName(row, party);
      return name ? [{ name, role: party.role }] : [];
    }),
    ...(veteranName ? [{ name: veteranName, role: vaVeteranParty.role }] : []),
    ...((showsParents && index.relatives) || []).flatMap((relative) => {
      const name = personName(row, relative);
      return name && !unstatedName.test(name) ? [{ name, role: relative.role }] : [];
    }),
  ];
  return {
    ...(index.id === 'ns_acadian_parish'
      ? parishPeople(row, persons)
      : { record_type: index.kind, persons }),
    event_date: eventDate,
    event_place:
      (index.eventPlaces ?? index.places).flatMap((col) => cell(row, col) ?? []).join(', ') ||
      undefined,
    details,
    url: `https://${index.portal}/d/${index.dataset}`,
  };
}
function read(index: Index, params: Record<string, string>, signal: AbortSignal) {
  const url = new URL(`https://${index.portal}/resource/${index.dataset}.json`);
  url.search = new URLSearchParams(params).toString();
  const pacer = pacers.get(index.portal);
  if (!pacer) throw new Error('Missing Socrata portal pacer.');
  return requestJson(url, pacer, signal, index.portal);
}

function partyPredicate(index: Index, party: Party | WholeName, input: RecordQuery) {
  const { first_name: first, last_name: last } = input;
  // One column holds both names, so the portal narrows the rows and matchesWholeName decides.
  if ('name' in party)
    return [
      last && startsWithSurname(party.name, last),
      first && containsWords([party.name], [first]),
    ];
  if (party.wholeWords)
    return [
      first && startsWithWords(party.first, first),
      last &&
        `(${matchesSurname(`trim(${party.last})`, last)} OR ${containsWords([party.last], [last])})`,
    ];
  return [
    first && matchesGivenName(party.first, first),
    // NYC publishes unpadded surnames; folding handles apostrophes, spaces, punctuation, accents, and suffixes.
    last &&
      matchesSurname(
        index.nycVital ? party.last : `trim(${party.last})`,
        last,
        index.id === 'ct_deaths' || index.id === 'ct_marriages' ? party.last : undefined,
      ),
  ];
}

/** VA gravesites also takes a state name for its USPS code, and `city, state`. */
function gravesitePlace(place: string) {
  const parts = usStateCodes.get(place.toUpperCase()) ?? place;
  const places = [matches('city', place), matches('state', parts)];
  const comma = place.lastIndexOf(',');
  const city = place.slice(0, comma).trim();
  const state = place.slice(comma + 1).trim();
  if (comma > 0 && city && state)
    places.push(
      `(${matches('city', city)} AND ${matches('state', usStateCodes.get(state.toUpperCase()) ?? state)})`,
    );
  return places;
}

function placePredicate(index: Index, place: string) {
  const trimmed = place.trim();
  if (index.placeMatch === 'words') {
    return commaParts(trimmed)
      .map((part) => {
        const value = part.trim();
        const variants = (index.placeVariants?.(value) ?? []).filter((v) => foldWords(v));
        return containsWords(index.places, [value, ...variants]);
      })
      .join(' AND ');
  }
  const places =
    index.id === 'va_gravesites'
      ? gravesitePlace(trimmed)
      : index.places.map((column) => matches(column, trimmed));
  return `(${places.join(' OR ')})`;
}

function yearPredicate(index: Index, lower: number | undefined, upper: number | undefined) {
  if (!index.year || (lower === undefined && upper === undefined)) return [];
  const lo = String(lower ?? 1).padStart(4, '0');
  const hi = String(upper ?? 9999).padStart(4, '0');
  if (index.numericYear) return [`${index.year} between ${lo} and ${hi}`];
  return [
    `${index.year} between ${literal(lo)} and ${literal(hi)}`,
    ...[1, 2, 3, 4].map((n) => `substring(${index.year},${n},1) between '0' and '9'`),
  ];
}

/** Names, place and fixed filters, which the portal applies for every source. */
function rowPredicate(index: Index, input: RecordQuery) {
  if (index.id === 'ns_acadian_parish') return parishPredicate(index, input);
  const parts: string[] = [];
  if (index.fixedFilter) parts.push(index.fixedFilter);
  if (input.first_name || input.last_name) {
    const parties = index.parties.map((party) =>
      partyPredicate(index, party, input).filter(Boolean).join(' AND '),
    );
    parts.push(`(${parties.map((p) => `(${p})`).join(' OR ')})`);
  }
  if (input.certificate_number) parts.push(`number = ${literal(input.certificate_number)}`);
  if (input.soundex) parts.push(matches('soundex', input.soundex));
  if (input.place) parts.push(placePredicate(index, input.place));
  if (input.birth_place && index.birthPlaces)
    parts.push(
      ...input.birth_place
        .split(',')
        .filter((part) => foldWords(part))
        .map((part) => containsWords(index.birthPlaces ?? [], [part])),
    );
  return parts;
}

/** Birth-year filters the portal can apply, from a recorded birth date or an age at the event. */
function birthPredicate(index: Index, input: RecordQuery, latest: number | undefined) {
  const { birth_year_from: from, birth_year_to: to } = input;
  const parts: string[] = [];
  if (index.id === 'nyc_deaths' && (from !== undefined || to !== undefined)) {
    /**
     * Narrow common surnames on the portal. Forward every irregular age to the full local
     * reader, including compound values and month counts spanning more than a year.
     */
    const years = "split_part(age,' ',1)";
    const digit = (n: number) => `substring(${years},${n},1) between '0' and '9'`;
    const simple = `age = ${years} || ' y' AND length(${years}) between 1 and 3 AND ${digit(1)} AND (length(${years}) < 2 OR ${digit(2)}) AND (length(${years}) < 3 OR ${digit(3)})`;
    parts.push(
      `age is not null AND case(${simple}, year - ${years}::number between ${from ?? 1} and ${(to ?? 9999) + 1}, true, true)`,
    );
  }
  if (index.birthDate && (from !== undefined || to !== undefined))
    parts.push(
      birthDateYearPredicate(
        index.birthDate,
        String(from ?? 1).padStart(4, '0'),
        String(to ?? 9999).padStart(4, '0'),
      ),
    );
  const sql = index.age?.sql;
  if (sql) {
    const born = `${sql.year} - ${sql.age}`;
    if (from !== undefined) parts.push(`${born} >= ${from}`);
    if (to !== undefined) parts.push(`${born} <= ${to + 1}`);
    if (latest !== undefined) parts.push(`${born} <= ${latest}`);
  }
  return parts;
}

/** Years and names a row must match when the portal cannot apply them. */
interface RowFilter {
  birth: { from: number | undefined; to: number | undefined };
  cutoff: number | undefined;
  from: number | undefined;
  latestBirth: number | undefined;
  to: number | undefined;
}

function matchesNames(index: Index, row: Row, input: RecordQuery) {
  if (index.id === 'ns_acadian_parish') return parishMatches(index, row, input);
  return index.parties.some((party) => {
    if (!('name' in party)) return true;
    const name = cell(row, party.name);
    return name !== undefined && matchesWholeName(name, input);
  });
}

/** Whether a row matches the years asked for, or `undated` when only a missing date rules it out. */
function matchesYears(index: Index, row: Row, filter: RowFilter): boolean | 'undated' {
  const { from, to } = filter.birth;
  if (index.age && (from !== undefined || to !== undefined || filter.latestBirth !== undefined)) {
    const born = birthYears(index, row);
    if (!born) return false;
    if (!overlapsYears(born, from, to)) return false;
    if (born[1] > (filter.latestBirth ?? Infinity)) return false;
  }
  if (filter.from === undefined && filter.to === undefined) return true;
  const years = rowDate(index, row)?.years;
  if (!years) return 'undated';
  return overlapsYears(years, filter.from, filter.to) && years[1] <= (filter.cutoff ?? Infinity);
}

/** Names, place and page size arrive validated against this index's descriptor by the shared record search. */
export async function searchIndex(
  input: RecordQuery,
  signal: AbortSignal,
  cutoff: number | undefined,
): Promise<RecordPage> {
  const index = indexes.find((i) => i.id === input.source);
  if (!index) throw invalidParams('Unknown government record index.');
  const protectedMode = getServerConfig().withholdLiving;
  const latestBirth = protectedMode && index.withholdByBirth ? latestVisibleBirth() : undefined;
  const upper = cutoff === undefined ? input.year_to : Math.min(input.year_to ?? cutoff, cutoff);
  // Raised to the first year of the records, so a year typed as `47` can't pass for one before the cutoff.
  const lower =
    input.year_from === undefined && upper === undefined
      ? undefined
      : Math.max(input.year_from ?? 0, index.firstYear ?? 0) || undefined;
  const byBirth = input.birth_year_from !== undefined || input.birth_year_to !== undefined;
  const limit = input.limit;
  const notices: string[] = [];
  if (cutoff !== undefined) notices.push(cutoffNotice(cutoff));
  if (latestBirth !== undefined)
    notices.push(
      `Historical privacy filtering includes people born by ${latestBirth}, estimated from their age. Entries without an age are withheld.`,
    );
  if (protectedMode && index.withholdRow)
    notices.push('Historical privacy filtering leaves out entries that may name a living person.');
  if (checksKin(index, protectedMode))
    notices.push(
      `Historical privacy filtering leaves out parents and spouses who may have been born after ${latestVisibleBirth()}.`,
    );
  if (byBirth && index.birthDate) notices.push(recordedBirthNotice);
  if (byBirth && index.age) notices.push(estimatedBirthNotice);
  const filtersRows =
    index.parties.some((party) => 'name' in party) ||
    (index.rowYears && (lower !== undefined || upper !== undefined)) ||
    (index.age && !index.age.sql && (byBirth || latestBirth !== undefined)) ||
    (protectedMode && index.withholdRow !== undefined);
  const baseFilters = [...rowPredicate(index, input), ...yearPredicate(index, lower, upper)];
  const where = [...baseFilters, ...birthPredicate(index, input, latestBirth)].join(' AND ');
  const columns = new Set<string>([
    ...[...index.parties, ...(index.relatives ?? [])].flatMap((party) =>
      'name' in party
        ? [party.name]
        : [party.first, party.middle, party.last, party.suffix].filter((c) => c !== undefined),
    ),
    index.date,
    ...(index.dateColumns ?? []),
    ...index.places,
    ...(index.birthPlaces ?? []),
    ...index.detail.map((entry) => detailField(entry).column),
  ]);
  // Read dataset metadata alongside search on its own timeout and outside the search pacer.
  const asOfPromise = datasetAsOf(index, signal).catch(() => undefined);
  // A failed read ends the search, so it also stops the concurrent read instead of leaving it retrying.
  const abandon = new AbortController();
  const reads = AbortSignal.any([signal, abandon.signal]);
  const page = (offset: number, take: number, projection = [...columns].join(',')) =>
    read(
      index,
      {
        $select: projection,
        $where: where,
        $order: ':id',
        $limit: String(take),
        $offset: String(offset),
      },
      reads,
    ).then((x) => rowSchema.parse(x));
  let total = 0;
  let rows: Row[] = [];
  if (filtersRows) {
    const filter: RowFilter = {
      from: lower,
      to: upper,
      cutoff,
      latestBirth,
      birth: { from: input.birth_year_from, to: input.birth_year_to },
    };
    let undated = 0;
    for (let at = 0; ; ) {
      // Only year and age affect the NYC count. Keep the same row order across projections.
      const skip = input.offset - total;
      const countOnly = index.id === 'nyc_deaths' && skip >= scanPage;
      const take = countOnly ? Math.min(projectionPage, skip) : scanPage;
      const batch = await page(at, take, countOnly ? 'year,age' : undefined);
      for (const row of batch) {
        if (!matchesNames(index, row, input)) continue;
        if (protectedMode && index.withholdRow?.(row, latestVisibleBirth())) continue;
        const outcome = matchesYears(index, row, filter);
        if (outcome === 'undated') undated++;
        if (outcome !== true) continue;
        if (total >= input.offset && rows.length < limit) rows.push(row);
        total++;
      }
      if (batch.length < take) break;
      if (index.id === 'nyc_deaths' && rows.length === limit) {
        // Count the whole selection by age and year instead of reading the remaining names.
        let count = 0;
        for (let offset = 0; ; offset += projectionPage) {
          const groups = ageGroups.parse(
            await read(
              index,
              {
                $select: 'year,age,count(*) as matches',
                $where: [...baseFilters, 'age is not null', 'year is not null'].join(' AND '),
                $group: 'year,age',
                $order: 'year,age',
                $limit: String(projectionPage),
                $offset: String(offset),
              },
              reads,
            ),
          );
          for (const group of groups)
            if (matchesYears(index, group, filter) === true) count += Number(group.matches);
          if (groups.length < projectionPage) break;
        }
        if (!Number.isSafeInteger(count) || count < total)
          throw serializationError('The NYC age counts disagree with the death index page.');
        total = count;
        break;
      }
      at += take;
    }
    if (undated && !index.protectedEvent) notices.push(undatedNotice(undated));
  } else {
    const [counts, results] = await Promise.all([
      read(index, { $select: 'count(*) as matches', $where: where }, reads),
      page(input.offset, limit),
    ]).finally(() => abandon.abort());
    total = Number(countSchema.parse(counts)[0].matches);
    if (!Number.isSafeInteger(total))
      throw serializationError('Index count exceeds the supported integer range.');
    rows = results;
  }
  const vaVeterans =
    index.id === 'va_gravesites' && protectedMode && rows.length > 0
      ? await lookupVaDeceasedVeterans(index, rows, signal)
      : undefined;
  if (vaVeterans?.degraded) notices.push(vaVeteranDegradedNotice);
  else if (vaVeterans?.omitted) notices.push(vaVeteranOmittedNotice);
  const records = rows.map((row) => normalize(index, row, protectedMode, vaVeterans?.verified));
  if (index.id === 'nyc_marriages' && rows.length) {
    const notice = await addMarriageParties(rows, records, cutoff, signal, (params, active) =>
      read(index, params, active),
    );
    if (notice) notices.push(notice);
  }
  return toRecordPage(input, {
    total,
    records,
    asOf: await asOfPromise,
    notices,
  });
}
