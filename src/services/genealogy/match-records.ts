/**
 * @fileoverview Match documentary archival and index records against a WikiTree profile or structured person.
 * @module services/genealogy/match-records
 */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../config/server-config.js';
import { archiveAliases } from '../mirror/archives/aliases.js';
import { panopticon } from '../mirror/archives/manifest.js';
import { splitArmyName } from '../mirror/nara/army.js';
import { archiveEventGroup } from '../open-archives/archive-event-group.js';
import { archiveLinkKey } from '../open-archives/archive-link-key.js';
import { birthYearRecords } from '../open-archives/birth-year-records.js';
import { type ArchiveRecord, readArchiveRecord } from '../open-archives/read-record.js';
import { getProfiles } from '../wikitree/get-profiles.js';
import { profileKeySchema } from '../wikitree/profile.js';
import { readFamily } from '../wikitree/read-family.js';
import { requireProfileKey } from '../wikitree/read-people.js';
import { missingRootGuidance } from '../wikitree/walk-pedigree.js';
import { withWikiTreeDeadline } from '../wikitree/wiki-request.js';
import {
  type AddedFact,
  addedFactSchema,
  archiveRole,
  type CanonicalEventKind,
  type CanonicalRole,
  type ComparableDate,
  classifyEventKind,
  classifyRole,
  compareRecordMatches,
  compareSubjectWithRecord,
  dateSortKey,
  deriveBirthDateFromAge,
  exactIsoDate,
  extractArchivePlace,
  type FieldComparison,
  fieldComparisonSchema,
  normalizePlaceKey,
  parseAgeYears,
  parseComparableDate,
  type RecordOrder,
  type RecordPersonFacts,
  recordMatchesOrdering,
  type SubjectFacts,
} from './match-compare.js';
import {
  archiveName,
  buildStructuredName,
  type ComparableName,
  compareNames,
  distinctNames,
  firstGivenAndSurname,
  parseFlatName,
} from './match-name.js';
import { foldWords, requireSearchTerms } from './name-folding.js';
import {
  type GenealogyDate,
  type GenealogyRecord,
  type RecordPage,
  type RecordQuery,
  recordGroups,
  type SourceDescriptor,
} from './records.js';
import {
  historicalYearTo,
  recordLimit,
  recordSource,
  recordSources,
  recordYearExclusion,
  searchRecords,
} from './search-records.js';
import { selectRecordSources } from './select-record-sources.js';
import { blankAsUnset, optionalText, pageLimit } from './tool-fields.js';
import { unavailableHint, withCallDeadline } from './upstream.js';

export const matchRecordsDefaultLimit = 25;
export const matchRecordsMaxLimit = 100;
export const matchRecordsMaxSurnames = 3;
export const matchRecordsMaxPairedQueries = 3;
export const matchRecordsMaxDetailReads = 10;
export const matchRecordsMaxBirthYearReads = 20;

const matchRecordsDeadlineMs = 55_000;
/** Optional lookups stop here, which leaves time to return what the ordinary searches found. */
const optionalLookupsDeadlineMs = 40_000;
const yearTolerance = 2;
const earliestMarriageAge = 12;

const recordSourceIds = recordSources.map((s) => s.id) as [string, ...string[]];

const personDate = blankAsUnset(
  z
    .string()
    .trim()
    .regex(/^[1-9]\d{3}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/u)
    .optional(),
);

const cleanTextArray = z.preprocess((value) => {
  if (!Array.isArray(value)) return value;
  const cleaned = value
    .map((entry) => (typeof entry === 'string' ? entry.trim() : entry))
    .filter((entry) => entry !== '');
  return cleaned.length ? cleaned : undefined;
}, z.array(z.string().min(1)).optional());

export const matchPersonInputSchema = z
  .strictObject({
    first_name: optionalText.describe('Given name or given names.'),
    middle_name: optionalText.describe('Middle name when separate from first_name.'),
    last_name: optionalText.describe('Current or primary surname.'),
    birth_surname: optionalText.describe('Surname at birth when different from last_name.'),
    other_surnames: cleanTextArray.describe('Other surnames, such as married or variant names.'),
    birth_date: personDate.describe('Birth year or date (YYYY, YYYY-MM, or YYYY-MM-DD).'),
    death_date: personDate.describe('Death year or date (YYYY, YYYY-MM, or YYYY-MM-DD).'),
    birth_place: optionalText.describe('Place of birth.'),
    death_place: optionalText.describe('Place of death.'),
    father: optionalText.describe("Father's full name."),
    mother: optionalText.describe("Mother's full name."),
    spouses: cleanTextArray.describe('Full names of spouses.'),
    children: cleanTextArray.describe('Full names of children.'),
  })
  .describe(
    'Structured person facts when not reading from a WikiTree ID. Provide at least a given name or surname.',
  );

/** Flat input root: id XOR person is enforced in the handler and service. */
export const matchRecordsInput = z.object({
  id: blankAsUnset(profileKeySchema.optional()).describe(
    'WikiTree numeric ID, page name (such as Van_Gogh-33), or canonical profile URL. Mutually exclusive with person.',
  ),
  person: matchPersonInputSchema
    .optional()
    .describe(
      'Structured person facts to match without reading WikiTree. Mutually exclusive with id.',
    ),
  country: blankAsUnset(
    z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/u)
      .optional(),
  ).describe('Two-letter ISO country code to scope record sources, such as NL, SE, or US.'),
  kinds: z
    .array(z.enum(recordGroups))
    .min(1)
    .optional()
    .describe(
      'Filter Open Archives by event and other sources by group (including census for population schedules). Birth includes baptisms, marriage includes divorces, death includes burials, and court includes prison records. For Open Archives, other selects remaining registrations and unclassified events.',
    ),
  sources: z
    .array(z.enum(recordSourceIds))
    .min(1)
    .optional()
    .describe(
      'Restrict search to these record source IDs from genealogy_list_reference topic=sources (record sources only; excludes wikitree).',
    ),
  limit: pageLimit(matchRecordsDefaultLimit).describe(
    `Maximum grouped matches to return. Defaults to ${matchRecordsDefaultLimit}; capped at ${matchRecordsMaxLimit}.`,
  ),
});

export type MatchRecordsInput = z.infer<typeof matchRecordsInput>;

const duplicateRecordSchema = z
  .object({
    source: z.string().describe('Record source identifier.'),
    document_number: z.string().optional().describe('Document or file number of this copy.'),
    record_id: z.string().optional().describe('Archival record identifier, when retrievable.'),
    institution: z.string().optional().describe('Holding archive or publisher.'),
    url: z.string().optional().describe('Public record URL.'),
    scan_url: z.string().optional().describe('Direct digitized scan URL when available.'),
  })
  .describe('One cross-archive copy of the same documented event.');

const matchEntrySchema = z
  .object({
    source: z.string().describe('Primary record source identifier.'),
    record_id: z
      .string()
      .optional()
      .describe('Record identifier accepted by genealogy_get_record, when retrievable.'),
    record_type: z.string().describe('Recorded document or event type.'),
    role: z.string().optional().describe('Matched person role in the record.'),
    person_name: z.string().optional().describe('Matched person name as recorded.'),
    event_date: z.string().optional().describe('Recorded event date.'),
    event_place: z
      .string()
      .optional()
      .describe('Recorded event place, falling back to SourcePlace when EventPlace is absent.'),
    institution: z.string().optional().describe('Holding archive or publisher.'),
    document_number: z
      .string()
      .optional()
      .describe('Archival deed, certificate, registration or state file number when recorded.'),
    url: z.string().optional().describe('Public record or index URL.'),
    scan_url: z.string().optional().describe('Digitized scan URL when available.'),
    already_cited: z
      .boolean()
      .optional()
      .describe(
        'Whether the WikiTree biography already cites this record, a duplicate copy, or its scan URL. Present in id mode only.',
      ),
    agrees_count: z.int().nonnegative().describe('Count of compared fields that agree.'),
    conflicts_count: z.int().nonnegative().describe('Count of compared fields that conflict.'),
    comparison: z
      .array(fieldComparisonSchema)
      .describe('Field-by-field comparison between subject and record.'),
    adds: z
      .array(addedFactSchema)
      .optional()
      .describe('Facts present in the record that are absent from the subject.'),
    duplicate_records: z
      .array(duplicateRecordSchema)
      .optional()
      .describe('All cross-archive copies grouped into this match.'),
  })
  .describe('One documentary record match with field comparisons and duplicate copies.');

const sourceAccountingSchema = z
  .object({
    source: z.string().describe('Record source identifier.'),
    status: z
      .enum(['ok', 'unavailable', 'skipped'])
      .describe('Whether the source ran, degraded, or was skipped.'),
    reason: z.string().optional().describe('Reason for an unavailable or skipped source.'),
    compared: z.int().nonnegative().describe('Unique records compared from this source.'),
    matched: z
      .int()
      .nonnegative()
      .describe('Returned matches backed by at least one copy from this source.'),
    total: z
      .int()
      .nonnegative()
      .optional()
      .describe(
        'Largest reported name-query count or number of distinct records compared, whichever is greater. Overlapping searches have no exact combined total.',
      ),
    notices: z
      .array(z.string())
      .optional()
      .describe('Source-specific notices, cutoffs, or degradation details.'),
  })
  .describe('Per-source search status and accounting.');

export const matchRecordsOutput = z.object({
  found: z
    .boolean()
    .describe('False only when id refers to a missing or withheld WikiTree profile.'),
  guidance: z
    .string()
    .optional()
    .describe('Recovery guidance when a WikiTree id is missing or withheld.'),
  subject: z
    .object({
      id: z.int().positive().optional().describe('WikiTree numeric person ID in id mode.'),
      wikitree_id: z.string().optional().describe('WikiTree page name in id mode.'),
      name: z.string().optional().describe('Subject display name.'),
      surnames_searched: z
        .array(z.string())
        .describe('Distinct surnames searched (up to 3; birth indexes use birth_surname only).'),
      birth_surname: z.string().optional().describe('Birth surname used on birth indexes.'),
      birth_date: z.string().optional().describe('Subject birth date.'),
      death_date: z.string().optional().describe('Subject death date.'),
      birth_place: z.string().optional().describe('Subject birthplace.'),
      death_place: z.string().optional().describe('Subject place of death.'),
      url: z.string().optional().describe('Canonical WikiTree URL in id mode.'),
    })
    .optional()
    .describe('Subject facts used for searching and comparison.'),
  ordering: z
    .string()
    .optional()
    .describe('Deterministic ordering rule applied to matches (no scores or percentages).'),
  truncated: z
    .boolean()
    .optional()
    .describe('Whether any query left rows unread or limit omitted grouped matches.'),
  matches: z
    .array(matchEntrySchema)
    .optional()
    .describe('Matched documentary records ordered by fewest conflicts and most agrees.'),
  sources: z
    .array(sourceAccountingSchema)
    .optional()
    .describe('Per-source status and match counts.'),
  notices: z
    .array(z.string())
    .optional()
    .describe('Request-level notices such as capped limits or excluded filters.'),
});

export type MatchRecordsOutput = z.infer<typeof matchRecordsOutput>;

/** Whether a caller-supplied person object carries at least one populated field. */
export function hasPersonInput(person: MatchRecordsInput['person']): boolean {
  if (!person) return false;
  return Boolean(
    person.first_name ||
      person.middle_name ||
      person.last_name ||
      person.birth_surname ||
      person.other_surnames?.length ||
      person.birth_date ||
      person.death_date ||
      person.birth_place ||
      person.death_place ||
      person.father ||
      person.mother ||
      person.spouses?.length ||
      person.children?.length,
  );
}

interface BiographyCitations {
  oaIds: Set<string>;
  raIds: Set<string>;
  urls: Set<string>;
}

function normalizeCitationUrl(url: string): string {
  return url.trim().toLowerCase().replace(/\/+$/u, '');
}

/** Parse WikiTree biography text for Open Archives (modern & legacy), Riksarkivet, and scan URLs. */
export function extractBiographyCitations(biography: string): BiographyCitations {
  const oaIds = new Set<string>();
  const raIds = new Set<string>();
  const urls = new Set<string>();
  const decoded = biography.replaceAll('&amp;', '&');

  for (const match of decoded.matchAll(/https?:\/\/[^\s\]|<>"')]+/giu)) {
    const cleaned = match[0].replace(/[.,;!?:]+$/u, '');
    urls.add(normalizeCitationUrl(cleaned));
    const parsed = URL.parse(cleaned);
    if (!parsed) continue;
    const key = archiveLinkKey(parsed);
    if (key) oaIds.add(key.toLowerCase());
    else if (
      parsed.hostname === 'data.riksarkivet.se' &&
      parsed.pathname.startsWith('/register/')
    ) {
      const id = parsed.pathname.slice('/register/'.length).replace(/\/+$/u, '');
      if (/^[A-Za-z0-9]+$/u.test(id)) raIds.add(id);
    }
  }

  // Capture bare `riksarkivet:<ID>` tokens mentioned outside URLs.
  for (const match of decoded.matchAll(/\briksarkivet:([A-Za-z0-9]+)\b/giu)) {
    if (match[1]) raIds.add(match[1]);
  }

  // Capture bare boundary-delimited `archive:identifier` tokens outside URLs.
  for (const match of decoded.matchAll(
    /(?<![A-Za-z0-9._~:/-])([a-z0-9_-]+):([A-Za-z0-9._~-]+)(?![A-Za-z0-9._~:-])/giu,
  )) {
    const archive = match[1]?.toLowerCase();
    const rawIdent = match[2];
    if (!archive || !rawIdent) continue;
    if (archive === 'http' || archive === 'https' || archive === 'riksarkivet') continue;
    const identifier = rawIdent.replace(/[.,;!?]+$/u, '');
    if (identifier) oaIds.add(`${archive}:${identifier}`.toLowerCase());
  }

  return { oaIds, raIds, urls };
}

function isRecordCited(
  citations: BiographyCitations,
  candidate: {
    record_id?: string | undefined;
    url?: string | undefined;
    scan_url?: string | undefined;
    links?: readonly string[] | undefined;
  },
): boolean {
  if (candidate.record_id) {
    const id = candidate.record_id.trim();
    if (id.toLowerCase().startsWith('riksarkivet:')) {
      const raId = id.slice('riksarkivet:'.length);
      if (citations.raIds.has(raId)) return true;
    } else {
      const lower = id.toLowerCase();
      if (citations.oaIds.has(lower)) return true;
    }
  }
  const checkUrl = (value: string | undefined) => {
    if (!value) return false;
    return citations.urls.has(normalizeCitationUrl(value));
  };
  if (checkUrl(candidate.url) || checkUrl(candidate.scan_url)) return true;
  if (candidate.links?.some((link) => checkUrl(link))) return true;
  return false;
}

interface ResolvedSubject {
  alternateGiven?: string[] | undefined;
  biographyCitations?: BiographyCitations | undefined;
  birthDate?: ComparableDate | undefined;
  birthPlace?: string | undefined;
  birthSurname?: string | undefined;
  deathDate?: ComparableDate | undefined;
  deathPlace?: string | undefined;
  facts: SubjectFacts;
  id?: number | undefined;
  isIdMode: boolean;
  name?: string | undefined;
  searchGiven?: string | undefined;
  surnames: string[];
  url?: string | undefined;
  wikitreeId?: string | undefined;
}

function splitNameList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(/[,;/]/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

function normalizeQualifier(value: string | undefined): ComparableDate['qualifier'] | undefined {
  if (value === 'before' || value === 'after' || value === 'guess' || value === 'certain')
    return value;
  return undefined;
}

function buildPersonSubject(person: NonNullable<MatchRecordsInput['person']>): ResolvedSubject {
  requireSearchTerms(person, 'first_name', 'last_name', 'birth_surname');
  const usable = (value: string | undefined) => (value && foldWords(value) ? value : undefined);
  const middle = usable(person.middle_name);
  const given = [person.first_name, middle].filter(Boolean).join(' ').trim() || undefined;
  const surnames = distinctNames(
    [person.birth_surname, person.last_name, ...(person.other_surnames ?? []).map(usable)],
    matchRecordsMaxSurnames,
  );
  if (!given && !surnames.length) {
    throw invalidParams('Provide at least a given name or surname in person.', {
      reason: 'name_required',
    });
  }
  const birthDate = parseComparableDate(person.birth_date);
  const deathDate = parseComparableDate(person.death_date);
  if (birthDate?.year && deathDate?.year && birthDate.year > deathDate.year) {
    throw invalidParams('birth_date must be no later than death_date.', {
      reason: 'reversed_years',
    });
  }
  const name = buildStructuredName({
    first: person.first_name,
    middle,
    surnames,
  });
  const father = parseFlatName(usable(person.father));
  const mother = parseFlatName(usable(person.mother));
  const birthPlace = usable(person.birth_place);
  const deathPlace = usable(person.death_place);
  const spouses = (person.spouses ?? [])
    .map((s) => parseFlatName(usable(s)))
    .filter((s): s is ComparableName => Boolean(s));
  return {
    isIdMode: false,
    name: name?.raw,
    searchGiven: given,
    surnames,
    birthSurname: person.birth_surname?.trim() || surnames[0],
    birthDate,
    deathDate,
    birthPlace,
    deathPlace,
    facts: {
      name,
      birthDate,
      deathDate,
      birthPlace,
      deathPlace,
      father,
      mother,
      children: person.children?.flatMap((child) => parseFlatName(usable(child)) ?? []),
      spouses: spouses.length ? spouses : undefined,
    },
  };
}

async function loadWikiTreeSubject(
  rawId: string | number,
  signal: AbortSignal,
): Promise<ResolvedSubject | undefined> {
  const key = requireProfileKey(rawId);
  const withholdLiving = getServerConfig().withholdLiving;
  const [profilePage, family] = await withWikiTreeDeadline(signal, (deadline) =>
    Promise.all([
      getProfiles({ ids: [key], include: ['biography'] }, deadline),
      readFamily(key, withholdLiving, deadline),
    ]),
  );
  const profile = profilePage.profiles[0];
  if (!profile || !family) return undefined;

  const otherSurnames = splitNameList(profile.names.other_surnames);
  const surnames = distinctNames(
    [profile.names.birth_surname, profile.names.current_surname, ...otherSurnames],
    matchRecordsMaxSurnames,
  );
  const given =
    [profile.names.given || profile.names.preferred, profile.names.middle]
      .filter(Boolean)
      .join(' ')
      .trim() || undefined;
  const alternateGiven = [
    profile.names.preferred,
    ...splitNameList(profile.names.nicknames),
  ].filter((n): n is string => Boolean(n));
  const name = buildStructuredName({
    first: profile.names.given || profile.names.preferred,
    middle: profile.names.middle,
    surnames,
    preferred: alternateGiven,
    raw: profile.name,
  });
  const birthDate = parseComparableDate(
    profile.birth_date,
    normalizeQualifier(profile.data_status?.birth_date),
  );
  const deathDate = parseComparableDate(
    profile.death_date,
    normalizeQualifier(profile.data_status?.death_date),
  );

  const fatherRow = profile.father_id
    ? family.people.find((p) => p.id === profile.father_id)
    : undefined;
  const motherRow = profile.mother_id
    ? family.people.find((p) => p.id === profile.mother_id)
    : undefined;
  const spouseRows = family.people.filter((p) => p.roles.includes('spouse'));
  function summaryToComparableName(row: (typeof spouseRows)[number]) {
    const parts = family?.nameParts(row.id);
    return buildStructuredName({
      ...parts,
      preferred: [parts?.preferred, ...splitNameList(parts?.nicknames)],
      raw: row.name,
    });
  }

  return {
    isIdMode: true,
    alternateGiven,
    id: profile.id,
    wikitreeId: profile.wikitree_id,
    url: profile.url,
    name: profile.name ?? name?.raw,
    searchGiven: given,
    surnames,
    birthSurname: profile.names.birth_surname?.trim() || surnames[0],
    birthDate,
    deathDate,
    birthPlace: profile.birth_location,
    deathPlace: profile.death_location,
    biographyCitations: extractBiographyCitations(profile.biography ?? ''),
    facts: {
      name,
      birthDate,
      deathDate,
      birthPlace: profile.birth_location,
      deathPlace: profile.death_location,
      father: fatherRow ? summaryToComparableName(fatherRow) : undefined,
      mother: motherRow ? summaryToComparableName(motherRow) : undefined,
      children: family.people.flatMap((p) =>
        p.roles.includes('child') ? (summaryToComparableName(p) ?? []) : [],
      ),
      spouses: spouseRows
        .map((s) => summaryToComparableName(s))
        .filter((s): s is ComparableName => Boolean(s)),
    },
  };
}

interface InternalMatch extends RecordOrder {
  adds: AddedFact[];
  alreadyCited?: boolean | undefined;
  archiveKey: string;
  comparison: FieldComparison[];
  documentNumber?: string | undefined;
  eventDate?: ComparableDate | undefined;
  eventKind: CanonicalEventKind;
  eventPlace?: string | undefined;
  hasFullDetail: boolean;
  institution?: string | undefined;
  personName?: string | undefined;
  recordId?: string | undefined;
  recordType: string;
  role?: string | undefined;
  scanUrl?: string | undefined;
  url?: string | undefined;
}

type EvidenceCounts = Pick<InternalMatch, 'conflictsCount' | 'agreesCount'>;

function compareEvidence(a: EvidenceCounts, b: EvidenceCounts) {
  return a.conflictsCount - b.conflictsCount || b.agreesCount - a.agreesCount;
}

/** Whether one person on a record fits better than another. A witness loses a tie to a family member. */
function closerPerson(
  a: EvidenceCounts & { role: CanonicalRole },
  b: EvidenceCounts & { role: CanonicalRole },
) {
  const evidence = compareEvidence(a, b);
  return evidence < 0 || (evidence === 0 && b.role === 'witness' && a.role !== 'witness');
}

interface SourceRunResult {
  matches: InternalMatch[];
  notices?: string[] | undefined;
  reason?: string | undefined;
  source: string;
  status: 'ok' | 'unavailable' | 'skipped';
  total?: number | undefined;
  truncated?: boolean;
}

function classifySourceFailure(
  error: unknown,
  signal: AbortSignal,
): {
  status: 'unavailable' | 'skipped';
  reason: string;
  notices?: string[];
} {
  signal.throwIfAborted();
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return { status: 'unavailable', reason: 'upstream_timeout' };
  }
  if (error instanceof z.ZodError) {
    return { status: 'unavailable', reason: 'invalid_response' };
  }
  if (error instanceof McpError) {
    const reason = typeof error.data?.reason === 'string' ? error.data.reason : undefined;
    if (error.code === JsonRpcErrorCode.InvalidParams) {
      if (reason === 'years_outside_coverage' || reason === 'unsupported_place') {
        return { status: 'skipped', reason, notices: [error.message] };
      }
      if (reason === 'empty_term') {
        return {
          status: 'skipped',
          reason,
          notices: [
            'This source needs at least one letter or digit in each name, so it was not searched.',
          ],
        };
      }
      if (reason === 'upstream_rejected') return { status: 'unavailable', reason };
      throw error;
    }
    return { status: 'unavailable', reason: reason ?? 'upstream_unavailable' };
  }
  throw error;
}

function relatedChild<T extends { role: CanonicalRole }>(role: CanonicalRole, people: T[]) {
  switch (role) {
    case 'father_of_bride':
    case 'mother_of_bride':
      return people.find((p) => p.role === 'bride');
    case 'father_of_groom':
    case 'mother_of_groom':
      return people.find((p) => p.role === 'groom');
    case 'father':
    case 'mother':
      return people.find((p) => p.role === 'child' || p.role === 'deceased');
    default:
      return;
  }
}

interface ArchivePersonInfo {
  age?: string | undefined;
  birthDate?: ComparableDate | undefined;
  birthPlace?: string | undefined;
  id?: string | undefined;
  name?: ComparableName | undefined;
  occupation?: string | undefined;
  residence?: string | undefined;
  role: CanonicalRole;
  roleRaw?: string | undefined;
}

function extractArchiveFamilyContext(
  persons: ArchivePersonInfo[],
  byId: ReadonlyMap<string, ArchivePersonInfo>,
  relations: ArchiveRecord['relations'],
  target: ArchivePersonInfo,
  eventKind: CanonicalEventKind,
): {
  child?: ArchivePersonInfo | undefined;
  father?: ComparableName | undefined;
  mother?: ComparableName | undefined;
  spouse?: ComparableName | undefined;
} {
  let child = relatedChild(target.role, persons);
  let father: ComparableName | undefined;
  let mother: ComparableName | undefined;
  let spouse: ComparableName | undefined;

  if (target.role === 'child' || target.role === 'deceased') {
    father = persons.find((p) => p.role === 'father')?.name;
    mother = persons.find((p) => p.role === 'mother')?.name;
    if (target.role === 'deceased') spouse = persons.find((p) => p.role === 'spouse')?.name;
  } else if (target.role === 'groom') {
    father = persons.find((p) => p.role === 'father_of_groom')?.name;
    mother = persons.find((p) => p.role === 'mother_of_groom')?.name;
    spouse = persons.find((p) => p.role === 'bride')?.name;
  } else if (target.role === 'bride') {
    father = persons.find((p) => p.role === 'father_of_bride')?.name;
    mother = persons.find((p) => p.role === 'mother_of_bride')?.name;
    spouse = persons.find((p) => p.role === 'groom')?.name;
  } else if (target.role === 'father' && (eventKind === 'birth' || eventKind === 'baptism')) {
    spouse = persons.find((p) => p.role === 'mother')?.name;
  } else if (target.role === 'mother' && (eventKind === 'birth' || eventKind === 'baptism')) {
    spouse = persons.find((p) => p.role === 'father')?.name;
  } else if (target.role === 'father_of_groom') {
    spouse = persons.find((p) => p.role === 'mother_of_groom')?.name;
  } else if (target.role === 'mother_of_groom') {
    spouse = persons.find((p) => p.role === 'father_of_groom')?.name;
  } else if (target.role === 'father_of_bride') {
    spouse = persons.find((p) => p.role === 'mother_of_bride')?.name;
  } else if (target.role === 'mother_of_bride') {
    spouse = persons.find((p) => p.role === 'father_of_bride')?.name;
  }

  // Augment from RelationPP entries when present.
  if (target.id) {
    for (const rel of relations) {
      const refs = rel.PersonKeyRef;
      const relType = typeof rel.RelationType === 'string' ? rel.RelationType : undefined;
      if (!Array.isArray(refs) || refs.length < 2 || !relType) continue;
      const [firstRef, secondRef] = refs.map(String);
      if (firstRef !== target.id && secondRef !== target.id) continue;
      const other = byId.get(firstRef === target.id ? (secondRef ?? '') : (firstRef ?? ''));
      if (!other?.name) continue;
      const roleKind = classifyRole(relType);
      if ((roleKind === 'father' || roleKind === 'mother') && firstRef === target.id) child = other;
      if (roleKind === 'spouse' && !spouse) spouse = other.name;
      else if (roleKind === 'father' && secondRef === target.id && !father) father = other.name;
      else if (roleKind === 'mother' && secondRef === target.id && !mother) mother = other.name;
    }
  }

  return { father, mother, spouse, child };
}

function compareOpenArchivesFullRecord(
  subject: ResolvedSubject,
  full: ArchiveRecord,
  evidence: { hit: GenealogyRecord; roles: Map<string, string> } | { surnames: Set<string> },
): InternalMatch | undefined {
  const hit = 'hit' in evidence ? evidence.hit : undefined;
  const { citation, event } = full;
  const recordType =
    event?.type?.value ?? citation.type?.value ?? hit?.record_type ?? 'archival record';
  const eventKind = classifyEventKind(recordType);
  const eventDate = parseComparableDate(event?.date) ?? parseComparableDate(hit?.event_date);
  const directEventPlace = extractArchivePlace(event?.place);
  const sourcePlace = extractArchivePlace(citation.source_metadata.SourcePlace);
  const eventPlace = directEventPlace ?? sourcePlace ?? hit?.event_place;
  const eventPlaceNote =
    !directEventPlace && sourcePlace
      ? 'Place read from SourcePlace because EventPlace was omitted.'
      : undefined;

  const parsedPersons: ArchivePersonInfo[] = full.persons.map((p) => {
    const roleValues = p.roles.flatMap((r) => (r?.value ? [r.value] : []));
    const hitRole = p.id && 'roles' in evidence ? evidence.roles.get(p.id) : undefined;
    if (hitRole) roleValues.push(hitRole);
    const roleRaw = archiveRole(roleValues);
    const directBirth = parseComparableDate(p.birth_date);
    const ageYears = parseAgeYears(p.age);
    const derivedBirth =
      directBirth ??
      (ageYears !== undefined ? deriveBirthDateFromAge(ageYears, eventDate) : undefined);
    return {
      id: p.id,
      name: archiveName(p.name_parts, p.name),
      role: classifyRole(roleRaw),
      roleRaw,
      birthDate: derivedBirth,
      birthPlace: extractArchivePlace(p.birth_place),
      age: p.age,
      occupation: p.profession,
      residence: p.residence,
    };
  });

  let candidates = parsedPersons;
  if ('roles' in evidence) {
    const identified = parsedPersons.filter((p) => p.id && evidence.roles.has(p.id));
    if (identified.length) {
      // The archive matches name words in any position, so a row for Addo Jan de Boer can lead to a
      // record that also names Jan de Boer.
      const namesakes = parsedPersons.filter(
        (p) =>
          p.name?.given.length &&
          p.name.surnames.length &&
          compareNames('name', subject.facts.name, p.name)?.status === 'agrees',
      );
      candidates =
        namesakes.length && !identified.some((p) => namesakes.includes(p)) ? namesakes : identified;
    }
  } else {
    // A birth-year link identifies a document only. Neither a date nor a relative alone identifies its subject.
    const searched = buildStructuredName({
      first: subject.searchGiven,
      surnames: [...evidence.surnames],
    });
    candidates = parsedPersons.filter(
      (p) =>
        p.name?.given.length &&
        p.name.surnames.length &&
        compareNames('name', searched, p.name)?.status === 'agrees',
    );
    if (!candidates.length) return;
    const sameYear = candidates.filter(
      (p) =>
        (p.birthDate?.year ??
          (eventKind === 'birth' && p.role === 'child' ? eventDate?.year : undefined)) ===
        subject.birthDate?.year,
    );
    if (sameYear.length) candidates = sameYear;
  }
  let best:
    | {
        person: ArchivePersonInfo;
        outcome: ReturnType<typeof compareSubjectWithRecord>;
      }
    | undefined;
  const byId = new Map<string, ArchivePersonInfo>();
  for (const p of parsedPersons) if (p.id) byId.set(p.id, p);
  const source = recordSource('openarchieven').descriptor;
  for (const person of candidates) {
    const familyCtx = extractArchiveFamilyContext(
      parsedPersons,
      byId,
      full.relations,
      person,
      eventKind,
    );
    const facts: RecordPersonFacts = {
      source,
      child: familyCtx.child?.name,
      childBirthDate: familyCtx.child?.birthDate,
      name: person.name,
      role: person.role,
      roleRaw: person.roleRaw,
      eventKind,
      eventDate,
      eventPlace,
      eventPlaceNote,
      birthDate: person.birthDate,
      birthPlace: person.birthPlace,
      father: familyCtx.father,
      mother: familyCtx.mother,
      spouse: familyCtx.spouse,
      age: person.age,
      occupation: person.occupation,
      residence: person.residence,
    };
    const outcome = compareSubjectWithRecord(subject.facts, facts);
    if (
      !best ||
      closerPerson({ ...outcome, role: person.role }, { ...best.outcome, role: best.person.role })
    ) {
      best = { person, outcome };
    }
  }

  const institution =
    (typeof citation.institution === 'string' && citation.institution) ||
    (typeof hit?.details.institution === 'string' ? hit.details.institution : undefined) ||
    (typeof hit?.details.archive === 'string' ? hit.details.archive : undefined);
  const archiveCode =
    full.record_id.split(':')[0]?.toLowerCase() ??
    (typeof hit?.details.archive_code === 'string' ? hit.details.archive_code.toLowerCase() : '');
  const outcome = best?.outcome ?? { comparison: [], adds: [], agreesCount: 0, conflictsCount: 0 };

  return {
    source: 'openarchieven',
    archiveKey: `openarchieven:${archiveCode}`,
    idKey: full.record_id,
    recordId: full.record_id,
    recordType,
    role: best?.person.roleRaw,
    personName: best?.person.name?.raw ?? hit?.persons[0]?.name,
    eventDate,
    eventKind,
    eventPlace,
    institution,
    documentNumber: citation.document_number,
    url: full.url,
    scanUrl: citation.scan_url,
    alreadyCited: subject.biographyCitations
      ? isRecordCited(subject.biographyCitations, {
          record_id: full.record_id,
          url: full.url,
          scan_url: citation.scan_url,
          links: citation.links,
        })
      : undefined,
    exactVital: best?.outcome.exactVital ?? false,
    agreesCount: outcome.agreesCount,
    conflictsCount: outcome.conflictsCount,
    comparison: outcome.comparison,
    adds: outcome.adds,
    dateSort: dateSortKey(eventDate),
    hasFullDetail: true,
  };
}

function isGenealogyDate(value: unknown): value is GenealogyDate {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).raw === 'string'
  );
}

/** Parse a structured GenealogyDate, numeric year, ISO date string, or (when allowed) US slash date. */
function parseDetailDate(value: unknown, allowUsSlash = false): ComparableDate | undefined {
  if (value === undefined || value === null) return undefined;
  if (isGenealogyDate(value)) {
    return value.year !== undefined ? parseComparableDate(value) : undefined;
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 1 && value <= 9999
      ? parseComparableDate(String(value))
      : undefined;
  }
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const iso = parseComparableDate(trimmed);
  if (iso) return iso;
  if (!allowUsSlash) return undefined;
  const usFull = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(trimmed);
  if (usFull?.[1] && usFull[2] && usFull[3]) {
    const month = Number(usFull[1]);
    const day = Number(usFull[2]);
    const year = Number(usFull[3]);
    if (year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return parseComparableDate({ raw: trimmed, year, month, day });
    }
  }
  const usMonthYear = /^(\d{1,2})\/(\d{4})$/u.exec(trimmed);
  if (usMonthYear?.[1] && usMonthYear[2]) {
    const month = Number(usMonthYear[1]);
    const year = Number(usMonthYear[2]);
    if (year >= 1 && month >= 1 && month <= 12) {
      return parseComparableDate({ raw: trimmed, year, month });
    }
  }
  return undefined;
}

function parseBirthDateParts(details: GenealogyRecord['details']): ComparableDate | undefined {
  const yearVal = details.birth_year;
  const year =
    typeof yearVal === 'number'
      ? yearVal
      : typeof yearVal === 'string' && /^\d{4}$/u.test(yearVal.trim())
        ? Number(yearVal.trim())
        : undefined;
  if (!year || year < 1 || year > 9999) return undefined;
  const readPart = (v: unknown, max: number) => {
    const num =
      typeof v === 'number'
        ? v
        : typeof v === 'string' && /^\d{1,2}$/u.test(v.trim())
          ? Number(v.trim())
          : undefined;
    return num && num >= 1 && num <= max ? num : undefined;
  };
  const month = readPart(details.birth_month, 12);
  const day = month ? readPart(details.birth_day, 31) : undefined;
  return parseComparableDate({ raw: String(year), year, month, day });
}

const vaSpouseRelationship = /^(?:wife|husband|spouse)$/iu;

function indexName(source: string, role: string | undefined, name: string) {
  if (source === 'us_army_enlistments' || source === 'us_ww2_pows') {
    const { first, last } = splitArmyName(name);
    return buildStructuredName({ first, surnames: [last], raw: name });
  }
  if (source === 'se_births' && role === 'child' && !name.includes(',')) {
    return buildStructuredName({ first: name });
  }
  if (source === 'openarchieven') return parseFlatName(name, 'unstructured');
  return parseFlatName(name, 'index');
}

function compareIndexRow(
  subject: ResolvedSubject,
  sourceDesc: SourceDescriptor,
  row: GenealogyRecord,
): InternalMatch {
  const detailString = (key: string) => {
    const val = row.details[key];
    return typeof val === 'string' && val.trim() ? val.trim() : undefined;
  };
  // A biographical entry can be dated by a birth, baptism or death. A graveyard is not a death place.
  const eventKind = classifyEventKind(
    row.record_type === 'biographical index' ||
      row.record_type === 'biographical dictionary' ||
      row.record_type === 'honour dossier'
      ? detailString('event_type')
      : row.record_type,
  );
  const eventDate = parseComparableDate(row.event_date);
  const matchId = sourceDesc.id === 'fr_insee_deaths';
  const given = row.details.given_names;
  const first = matchId && Array.isArray(given) ? given.join(' ') : detailString('first_name');
  const last = detailString(matchId ? 'surname' : 'last_name');
  const parsedPersons = row.persons.map((p, index) => ({
    index,
    name:
      row.persons.length === 1 && (matchId || sourceDesc.access === 'mirror') && (first || last)
        ? buildStructuredName({
            first,
            middle: detailString('middle_name'),
            surnames: [last],
            raw: p.name,
          })
        : indexName(sourceDesc.id, p.role, p.name),
    role: classifyRole(p.role),
    roleRaw: p.role,
  }));
  const isUsSource = sourceDesc.country.includes('US');
  const rowBirthDate =
    parseDetailDate(row.details.birth_date, isUsSource) ??
    parseDetailDate(row.details.d_birth_date, true) ??
    parseBirthDateParts(row.details);
  const stateDeaths = sourceDesc.id === 'ny_deaths' || sourceDesc.id === 'ny_deaths_post1972';
  const stateAge = stateDeaths ? detailString('decedent_age') : undefined;
  const ageStr = stateAge
    ? [stateAge, detailString('age_units')].filter(Boolean).join(' ')
    : (detailString('age') ?? detailString('age_years'));
  // Use the same completed years as the source filter. A rejected NYC age must stay unknown.
  const estimate = detailString('estimated_birth_year');
  const upperYear = estimate && /^\d{4}–(\d{4})$/u.exec(estimate)?.[1];
  const ageYears =
    upperYear && eventDate?.year
      ? eventDate.year - Number(upperYear)
      : sourceDesc.id === 'nyc_deaths' || stateDeaths || sourceDesc.id === 'santa_clara_inquests'
        ? undefined
        : parseAgeYears(ageStr);
  const estimatedBirth =
    ageYears !== undefined ? deriveBirthDateFromAge(ageYears, eventDate) : undefined;
  const derivedBirth =
    rowBirthDate ??
    (estimatedBirth && estimate ? { ...estimatedBirth, raw: estimate } : estimatedBirth);
  const rowBirthPlace =
    detailString('birth_place') ??
    detailString('birthplace') ??
    ([detailString('birth_city'), detailString('birth_state'), detailString('birth_country')]
      .filter(Boolean)
      .join(', ') ||
      undefined);
  const explicitDeathDate = parseDetailDate(
    row.details.death_date ?? row.details.date_of_death,
    isUsSource,
  );
  const rowDeathPlace = detailString('death_place');
  const vaSpouseRelation =
    sourceDesc.id === 'va_gravesites' &&
    vaSpouseRelationship.test(detailString('relationship') ?? '');
  const hasExplicitDeceased = parsedPersons.some((p) => p.role === 'deceased');

  let best:
    | {
        person?: {
          name?: ComparableName | undefined;
          role: CanonicalRole;
          roleRaw?: string | undefined;
        };
        outcome: ReturnType<typeof compareSubjectWithRecord>;
      }
    | undefined;

  // The Swedish birth query always targets the child. The father is a surname search hint only.
  const searched =
    sourceDesc.id === 'se_births'
      ? parsedPersons.filter((p) => p.role === 'child')
      : sourceDesc.id === 'nyc_marriages'
        ? parsedPersons.filter((p) => p.role === 'registered')
        : parsedPersons;
  const candidates = searched.length
    ? searched
    : [{ index: 0, name: undefined, role: 'other' as CanonicalRole, roleRaw: undefined }];

  for (const person of candidates) {
    const rawLower = person.roleRaw?.trim().toLowerCase();
    // Promote sole `veteran` on death indexes (va_birls) to `deceased` without affecting va_gravesites family rows.
    const effectiveRole: CanonicalRole =
      eventKind === 'death' && rawLower === 'veteran' && !hasExplicitDeceased
        ? 'deceased'
        : person.role;
    const isVaFamilyVeteran = sourceDesc.id === 'va_gravesites' && rawLower === 'veteran';
    const isVoortrekkerSpouse =
      sourceDesc.id === 'za_cape_voortrekker_marriages' && effectiveRole === 'spouse';
    const isRowPrincipal =
      (candidates.length === 1 && sourceDesc.id !== 'se_deaths') ||
      (!isVaFamilyVeteran &&
        !isVoortrekkerSpouse &&
        (effectiveRole === 'deceased' ||
          effectiveRole === 'child' ||
          (effectiveRole === 'registered' && person.index === 0)));

    let father: ComparableName | undefined;
    let mother: ComparableName | undefined;
    let spouse: ComparableName | undefined;
    if (
      effectiveRole === 'child' ||
      effectiveRole === 'deceased' ||
      (effectiveRole === 'registered' &&
        (eventKind === 'birth' || eventKind === 'death' || person.index === 0))
    ) {
      father = parsedPersons.find((p) => p.role === 'father')?.name;
      mother = parsedPersons.find((p) => p.role === 'mother')?.name;
      if (effectiveRole === 'deceased' || eventKind === 'death' || eventKind === 'marriage') {
        spouse =
          (sourceDesc.id === 'nyc_marriages'
            ? parsedPersons.find((p) => p.roleRaw === 'other party on certificate')?.name
            : undefined) ??
          parsedPersons.find((p) => p.index !== person.index && p.role === 'spouse')?.name ??
          (vaSpouseRelation
            ? parsedPersons.find((p) => p.roleRaw?.trim().toLowerCase() === 'veteran')?.name
            : undefined) ??
          parseFlatName(detailString('spouse'), 'index');
      }
    } else if (effectiveRole === 'groom') {
      father = parsedPersons.find((p) => p.role === 'father_of_groom')?.name;
      mother = parsedPersons.find((p) => p.role === 'mother_of_groom')?.name;
      spouse = parsedPersons.find((p) => p.role === 'bride')?.name;
    } else if (effectiveRole === 'bride') {
      father = parsedPersons.find((p) => p.role === 'father_of_bride')?.name;
      mother = parsedPersons.find((p) => p.role === 'mother_of_bride')?.name;
      spouse = parsedPersons.find((p) => p.role === 'groom')?.name;
    } else if (effectiveRole === 'spouse') {
      if (eventKind === 'marriage') {
        if (rawLower === 'husband') {
          spouse = parsedPersons.find(
            (p) => p.index !== person.index && p.roleRaw?.trim().toLowerCase() === 'wife',
          )?.name;
        } else if (rawLower === 'wife') {
          spouse = parsedPersons.find(
            (p) => p.index !== person.index && p.roleRaw?.trim().toLowerCase() === 'husband',
          )?.name;
        }
        spouse ??= parsedPersons.find(
          (p) =>
            p.index !== person.index &&
            (p.role === 'spouse' || p.roleRaw?.trim().toLowerCase() === 'trekker'),
        )?.name;
      } else if (eventKind === 'death') {
        spouse = parsedPersons.find((p) => p.role === 'deceased')?.name;
      }
    } else if (effectiveRole === 'father' && (eventKind === 'birth' || eventKind === 'baptism')) {
      spouse = parsedPersons.find((p) => p.role === 'mother')?.name;
    } else if (effectiveRole === 'mother' && (eventKind === 'birth' || eventKind === 'baptism')) {
      spouse = parsedPersons.find((p) => p.role === 'father')?.name;
    } else if (effectiveRole === 'father_of_groom') {
      spouse = parsedPersons.find((p) => p.role === 'mother_of_groom')?.name;
    } else if (effectiveRole === 'mother_of_groom') {
      spouse = parsedPersons.find((p) => p.role === 'father_of_groom')?.name;
    } else if (effectiveRole === 'father_of_bride') {
      spouse = parsedPersons.find((p) => p.role === 'mother_of_bride')?.name;
    } else if (effectiveRole === 'mother_of_bride') {
      spouse = parsedPersons.find((p) => p.role === 'father_of_bride')?.name;
    } else if (isVaFamilyVeteran && vaSpouseRelation) {
      spouse = parsedPersons.find((p) => p.role === 'deceased')?.name;
    }

    const personBirthDate = isVoortrekkerSpouse
      ? parseDetailDate(row.details.spouse_birth_date)
      : isRowPrincipal
        ? derivedBirth
        : undefined;
    const personBirthPlace = isVoortrekkerSpouse
      ? detailString('spouse_birth_place')
      : isRowPrincipal
        ? rowBirthPlace
        : undefined;
    const personDeathDate = isVaFamilyVeteran
      ? parseDetailDate(row.details.veteran_death_date, true)
      : isVoortrekkerSpouse
        ? parseDetailDate(row.details.spouse_death_date)
        : isRowPrincipal
          ? (explicitDeathDate ??
            ((sourceDesc.id === 'va_gravesites' ||
              sourceDesc.id === 'nsw_estates' ||
              sourceDesc.id === 'ie_galway_burials') &&
            effectiveRole === 'deceased'
              ? eventDate
              : undefined))
          : undefined;
    const personDeathPlace = isVoortrekkerSpouse
      ? detailString('spouse_death_place')
      : isRowPrincipal
        ? rowDeathPlace
        : undefined;

    const child = relatedChild(effectiveRole, parsedPersons);
    const facts: RecordPersonFacts = {
      source: sourceDesc,
      child: child?.name,
      childBirthDate: child?.role === 'deceased' ? derivedBirth : undefined,
      name: person.name,
      role: effectiveRole,
      roleRaw: person.roleRaw,
      eventKind,
      eventDate,
      eventPlace: row.event_place,
      birthDate: personBirthDate,
      birthPlace: personBirthPlace,
      deathDate: personDeathDate,
      deathPlace: personDeathPlace,
      father,
      mother,
      spouse,
      age: isRowPrincipal ? ageStr : undefined,
      occupation: isRowPrincipal
        ? (detailString('occupation') ?? detailString('profession'))
        : undefined,
      residence: isRowPrincipal ? detailString('residence') : undefined,
    };
    let outcome = compareSubjectWithRecord(subject.facts, facts);
    const aliases = detailString('aliases');
    if (
      aliases &&
      (sourceDesc.id === 'fr_leonore' || Object.hasOwn(panopticon, sourceDesc.id)) &&
      outcome.comparison.some((field) => field.field === 'name' && field.status === 'conflicts')
    ) {
      for (const alias of archiveAliases(sourceDesc.id, aliases, detailString('TNA_reference'))) {
        const name = buildStructuredName({
          first: alias.first || first,
          surnames: [alias.last || last],
        });
        if ((!name?.surnames.length && !name?.alternateSurnames?.length) || !name.given.length)
          continue;
        const alternative = compareSubjectWithRecord(subject.facts, { ...facts, name });
        const comparison = alternative.comparison.find((field) => field.field === 'name');
        if (comparison?.status !== 'agrees') continue;
        comparison.note = `Matched on a recorded alias.${comparison.note ? ` ${comparison.note}` : ''}`;
        outcome = alternative;
        break;
      }
    }
    if (!best || compareEvidence(outcome, best.outcome) < 0) {
      best = { person, outcome };
    }
  }

  const scanUrl = detailString('digitized_volume') ?? detailString('scan_url');
  const institution =
    detailString('institution') ??
    (sourceDesc.id === 'se_sbl' ? undefined : detailString('archive')) ??
    detailString('publisher') ??
    sourceDesc.publisher;
  const archiveCode =
    sourceDesc.id === 'openarchieven'
      ? (detailString('archive_code')?.toLowerCase() ??
        row.record_id?.split(':')[0]?.toLowerCase() ??
        '')
      : '';
  const documentNumber =
    detailString('document_number') ??
    detailString('certificate_number') ??
    (sourceDesc.id.startsWith('nyc_') ? detailString('number') : undefined) ??
    detailString('stfileno') ??
    detailString('state_file_number') ??
    detailString('registration_number');
  const outcome = best?.outcome ?? { comparison: [], adds: [], agreesCount: 0, conflictsCount: 0 };

  return {
    source: sourceDesc.id,
    archiveKey: `${sourceDesc.id}:${archiveCode}`,
    idKey: row.record_id ?? row.url ?? '',
    recordId: row.record_id,
    recordType: row.record_type,
    role: best?.person?.roleRaw,
    personName: best?.person?.name?.raw ?? row.persons[0]?.name,
    eventDate,
    eventKind,
    eventPlace: row.event_place,
    institution,
    documentNumber,
    url: row.url,
    scanUrl,
    alreadyCited: subject.biographyCitations
      ? isRecordCited(subject.biographyCitations, {
          record_id: row.record_id,
          url: row.url,
          scan_url: scanUrl,
        })
      : undefined,
    exactVital: best?.outcome.exactVital ?? false,
    agreesCount: outcome.agreesCount,
    conflictsCount: outcome.conflictsCount,
    comparison: outcome.comparison,
    adds: outcome.adds,
    dateSort: dateSortKey(eventDate),
    hasFullDetail: false,
  };
}

function buildSourceYearWindow(
  subject: ResolvedSubject,
  s: SourceDescriptor,
): { year_from?: number; year_to?: number; birth_year_from?: number; birth_year_to?: number } {
  const { window, sparseBirthYears } = recordSource(s.id);
  const birthYear = subject.birthDate?.year;
  const deathYear = subject.deathDate?.year;
  const out: {
    year_from?: number;
    year_to?: number;
    birth_year_from?: number;
    birth_year_to?: number;
  } = {};

  if (birthYear !== undefined && s.filters.includes('birth_year_from') && !sparseBirthYears) {
    out.birth_year_from = Math.max(1, birthYear - yearTolerance);
    out.birth_year_to = Math.min(9999, birthYear + yearTolerance);
  }
  if (window === 'lifetime') {
    if (birthYear !== undefined) out.year_from = Math.max(1, birthYear - yearTolerance);
    if (deathYear !== undefined) out.year_to = Math.min(9999, deathYear + yearTolerance);
  } else if (window === 'birth') {
    if (birthYear !== undefined) {
      out.year_from = Math.max(1, birthYear - yearTolerance);
      out.year_to = Math.min(9999, birthYear + yearTolerance);
    } else if (deathYear !== undefined) {
      out.year_to = Math.min(9999, deathYear + yearTolerance);
    }
  } else if (window === 'estate') {
    if (deathYear !== undefined) out.year_from = Math.max(1, deathYear - yearTolerance);
    else if (birthYear !== undefined) out.year_from = Math.max(1, birthYear - yearTolerance);
  } else if (window === 'death') {
    if (deathYear !== undefined) {
      out.year_from = Math.max(1, deathYear - yearTolerance);
      out.year_to = Math.min(9999, deathYear + yearTolerance);
    } else if (birthYear !== undefined) {
      out.year_from = Math.max(1, birthYear - yearTolerance);
    }
  } else {
    if (birthYear !== undefined) {
      const coverageStart = s.id === 'hi_marriages' ? s.year_from : s.searchable_year_from;
      out.year_from = Math.max(birthYear - yearTolerance + earliestMarriageAge, coverageStart ?? 1);
    }
    if (deathYear !== undefined) out.year_to = deathYear;
  }
  return out;
}

/** Page omissions occur before grouping and may be hidden by overlapping queries. */
function pageCutoff(page: RecordPage, query: RecordQuery, undated = false) {
  if (!page.has_more && page.records.length >= page.total) return;
  if (undated && page.records.some((row) => row.event_date?.year !== undefined)) return;
  const next = JSON.stringify({ ...query, offset: page.next_offset ?? page.records.length });
  return `Read ${page.records.length} of ${page.total} rows.${undated ? ' More undated records may follow.' : ''} Continue with genealogy_search_records: ${next}`;
}

/**
 * Lets optional name searches start once every index of one provider has answered the full name.
 * Requests are paced within a provider, so a slow one never holds back the others.
 */
function alternateNamesTurn(indexes: number, optional: AbortSignal) {
  const { promise, resolve } = Promise.withResolvers<void>();
  let waiting = indexes;
  return {
    ready: promise,
    arrive() {
      waiting -= 1;
      if (waiting === 0) resolve();
    },
    signal: optional,
  };
}

async function runOpenArchivesSearch(
  subject: ResolvedSubject,
  sourceDesc: SourceDescriptor,
  country: string | undefined,
  kinds: MatchRecordsInput['kinds'],
  signal: AbortSignal,
  optional: AbortSignal,
): Promise<SourceRunResult> {
  const years = buildSourceYearWindow(subject, sourceDesc);
  const queries: Array<{ query: RecordQuery; isPaired: boolean }> = [];
  const undatedQueries: typeof queries = [];
  const cap = recordLimit(sourceDesc);
  const surnamesToSearch = subject.surnames.length ? subject.surnames : [undefined];

  for (const surname of surnamesToSearch) {
    const plain = {
      source: 'openarchieven',
      first_name: subject.searchGiven,
      last_name: surname,
      country,
      limit: cap,
      offset: 0,
    };
    queries.push({ isPaired: false, query: { ...plain, ...years } });
    // Event years exclude undated entries. The oldest-first sort puts these before dated rows.
    if (years.year_from !== undefined || years.year_to !== undefined)
      undatedQueries.push({ isPaired: false, query: { ...plain, sort: 4 } });
  }
  // Up to 3 relative-paired (`A & B`) queries for father, mother, and first spouse.
  const subjectPairParts = firstGivenAndSurname(subject.facts.name);
  const subjectPairName = [
    subjectPairParts.firstGiven,
    subject.birthSurname ?? subjectPairParts.surname,
  ]
    .filter(Boolean)
    .join(' ');

  if (subjectPairParts.firstGiven && (subject.birthSurname || subjectPairParts.surname)) {
    const relatives: ComparableName[] = [
      ...(subject.facts.father ? [subject.facts.father] : []),
      ...(subject.facts.mother ? [subject.facts.mother] : []),
      ...(subject.facts.spouses?.[0] ? [subject.facts.spouses[0]] : []),
    ].slice(0, matchRecordsMaxPairedQueries);

    const seenPairs = new Set<string>();
    for (const rel of relatives) {
      const relParts = firstGivenAndSurname(rel);
      const relName = [relParts.firstGiven, relParts.surname].filter(Boolean).join(' ');
      if (!relName) continue;
      const pairKey = foldWords(relName);
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      queries.push({
        isPaired: true,
        query: {
          source: 'openarchieven',
          query: `${subjectPairName} & ${relName}`,
          year_from: years.year_from,
          year_to: years.year_to,
          country,
          limit: cap,
          offset: 0,
        },
      });
    }
  }

  const searchAll = (planned: typeof queries, active: AbortSignal) =>
    Promise.all(
      planned.map(async ({ query, isPaired }) => {
        try {
          const page = await searchRecords(query, active);
          return { ok: true as const, page, query, isPaired, undated: query.sort === 4 };
        } catch (error) {
          return { ok: false as const, failure: classifySourceFailure(error, signal) };
        }
      }),
    );
  const results = await searchAll(queries, signal);

  const successes = results.filter((r) => r.ok);
  if (successes.length === 0) {
    const firstFail = results.find((r) => !r.ok);
    return {
      source: 'openarchieven',
      status: firstFail?.failure.status ?? 'unavailable',
      reason: firstFail?.failure.reason ?? 'upstream_unavailable',
      notices: firstFail?.failure.notices,
      matches: [],
    };
  }

  // Deduplicate hits by record_id before detail fetching; keep best-matching person row per record_id.
  const excluded = new Set<string>();
  const include = (key: string, event: string | undefined) => {
    if (!kinds) return true;
    if (kinds.includes(archiveEventGroup(event))) {
      excluded.delete(key);
      return true;
    }
    excluded.add(key);
    return false;
  };
  const deduped = new Map<
    string,
    { hit: GenealogyRecord; prelim: InternalMatch; fromPaired: boolean; roles: Map<string, string> }
  >();
  let totalReported = 0;
  const notices: string[] = [];

  let truncated = false;
  const addPage = (s: (typeof successes)[number]) => {
    const cutoff = pageCutoff(s.page, s.query, s.undated);
    if (cutoff) {
      truncated = true;
      notices.push(cutoff);
    }
    if (!s.undated) totalReported = Math.max(totalReported, s.page.total);
    for (const row of s.page.records) {
      if (s.undated && row.event_date?.year !== undefined) continue;
      const key =
        row.record_id?.toLowerCase() ??
        row.url ??
        `${row.record_type}|${row.event_date?.raw ?? ''}|${row.persons[0]?.name ?? ''}`;
      if (!include(key, row.record_type)) continue;
      const prelim = compareIndexRow(subject, sourceDesc, row);
      const existing = deduped.get(key);
      const roles = existing?.roles ?? new Map<string, string>();
      if (typeof row.details.pid === 'string' && row.persons[0]) {
        const previous = roles.get(row.details.pid);
        const role = row.persons[0].role;
        roles.set(row.details.pid, previous ? (archiveRole([previous, role]) ?? role) : role);
      }
      if (
        !existing ||
        closerPerson(
          { ...prelim, role: classifyRole(prelim.role) },
          { ...existing.prelim, role: classifyRole(existing.prelim.role) },
        )
      ) {
        deduped.set(key, {
          hit: row,
          prelim,
          fromPaired: existing?.fromPaired || s.isPaired,
          roles,
        });
      } else if (s.isPaired) existing.fromPaired = true;
    }
  };
  for (const s of successes) addPage(s);

  const rankHits = () =>
    [...deduped.values()].sort((a, b) => {
      if (a.prelim.conflictsCount !== b.prelim.conflictsCount)
        return a.prelim.conflictsCount - b.prelim.conflictsCount;
      if (a.fromPaired !== b.fromPaired) return a.fromPaired ? -1 : 1;
      return compareRecordMatches(a.prelim, b.prelim);
    });

  const detailResults = new Map<string, InternalMatch>();
  const requested = new Set<string>();
  let degradedDetails = 0;
  /** Read the best hits in full, up to ten across both calls. Dated hits choose first. */
  const readBestHits = (hits: ReturnType<typeof rankHits>, active: AbortSignal) =>
    Promise.all(
      hits
        .filter((entry) => entry.hit.record_id)
        .slice(0, matchRecordsMaxDetailReads)
        .map(async (entry) => {
          const recordId = entry.hit.record_id;
          if (!recordId || requested.has(recordId) || requested.size >= matchRecordsMaxDetailReads)
            return;
          requested.add(recordId);
          let full: Awaited<ReturnType<typeof readArchiveRecord>> | undefined;
          try {
            full = await readArchiveRecord(recordId, active);
          } catch {
            signal.throwIfAborted();
          }
          if (full?.found) {
            const detail = compareOpenArchivesFullRecord(subject, full, entry);
            if (detail) detailResults.set(recordId.toLowerCase(), detail);
          } else {
            degradedDetails += 1;
          }
        }),
    );
  // Undated entries and birth-year links queue behind the ordinary reads and stop before the deadline.
  const [, { extra, rankedHits }] = await Promise.all([
    readBestHits(rankHits(), signal),
    (async () => {
      const undated = await searchAll(undatedQueries, optional);
      results.push(...undated);
      for (const s of undated) if (s.ok) addPage(s);
      const rankedHits = rankHits();
      const [links] = await Promise.all([
        birthYearRecords(
          subject,
          country,
          deduped,
          include,
          matchRecordsMaxBirthYearReads,
          signal,
          optional,
        ),
        readBestHits(rankedHits, optional),
      ]);
      return { extra: links, rankedHits };
    })(),
  ]);
  notices.push(...extra.notices);
  if (degradedDetails > 0) {
    notices.push(
      `${degradedDetails} Open Archives detail read${degradedDetails === 1 ? '' : 's'} fell back to search-row data.`,
    );
  }
  const failedQueryCount = results.filter((r) => !r.ok).length;
  if (failedQueryCount > 0) {
    notices.push(
      `${failedQueryCount} of ${results.length} Open Archives search queries ${failedQueryCount === 1 ? 'was' : 'were'} unavailable.`,
    );
  }

  const matches = rankedHits
    .map((entry) => {
      const key = entry.hit.record_id?.toLowerCase();
      return (key ? detailResults.get(key) : undefined) ?? entry.prelim;
    })
    .filter((match) =>
      include(match.recordId?.toLowerCase() ?? match.url ?? match.recordType, match.recordType),
    );
  const seen = new Set(matches.map((m) => m.recordId?.toLowerCase()));
  for (const entry of extra.records) {
    const key = entry.full.record_id.toLowerCase();
    if (seen.has(key)) continue;
    const match = compareOpenArchivesFullRecord(subject, entry.full, entry);
    if (match) {
      matches.push(match);
      seen.add(key);
    } else if (!notices.includes('Omitted birth-year links without a matching person name.'))
      notices.push('Omitted birth-year links without a matching person name.');
  }

  if (excluded.size)
    notices.push(
      `${excluded.size} Open Archives record${excluded.size === 1 ? '' : 's'} excluded by kinds.`,
    );
  return {
    source: 'openarchieven',
    status: 'ok',
    total: Math.max(totalReported, matches.length),
    truncated: truncated || extra.truncated,
    matches,
    ...(notices.length && { notices }),
  };
}

async function runStandardSourceSearch(
  subject: ResolvedSubject,
  s: SourceDescriptor,
  country: string | undefined,
  signal: AbortSignal,
  alternates: ReturnType<typeof alternateNamesTurn>,
): Promise<SourceRunResult> {
  const registered = recordSource(s.id);
  const years = buildSourceYearWindow(subject, s);
  const exclusion = recordYearExclusion(s, {
    year_from: years.year_from ?? subject.birthDate?.year,
    year_to: years.year_to ?? subject.deathDate?.year,
  });
  if (exclusion) {
    alternates.arrive();
    return { source: s.id, status: 'skipped', reason: exclusion.reason, matches: [] };
  }

  const clampsToCoverage = registered.window !== 'marriage';
  let yearFrom = years.year_from;
  let yearTo = years.year_to;
  if (clampsToCoverage && yearFrom !== undefined && s.searchable_year_from !== undefined) {
    yearFrom = Math.max(yearFrom, s.searchable_year_from);
  }
  if (clampsToCoverage && yearTo !== undefined && s.searchable_year_to !== undefined) {
    yearTo = Math.min(yearTo, s.searchable_year_to);
  }
  const cutoff = historicalYearTo(s);
  if (cutoff !== undefined) yearTo = Math.min(yearTo ?? cutoff, cutoff);
  if (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo) {
    alternates.arrive();
    return { source: s.id, status: 'skipped', reason: 'empty_event_window', matches: [] };
  }

  // Birth indexes search birth_surname only; other indexes search up to 3 distinct surnames.
  const isBirthIndex = registered.window === 'birth' || registered.group === 'birth';
  const surnamesToSearch = isBirthIndex
    ? [subject.birthSurname]
    : subject.surnames.length
      ? subject.surnames
      : [undefined];

  const cap = recordLimit(s);
  const givenNames = new Map<string, string | undefined>();
  const first = subject.searchGiven?.split(/\s+/u, 1)[0];
  for (const name of [subject.searchGiven, first, ...(subject.alternateGiven ?? [])]) {
    if (!name && givenNames.size) continue;
    const key = foldWords(name ?? '');
    if (!givenNames.has(key)) givenNames.set(key, name);
  }
  const searchGiven = (given: string | undefined, active: AbortSignal) =>
    Promise.all(
      surnamesToSearch.map(async (surname) => {
        const query: RecordQuery = {
          source: s.id,
          first_name: given,
          last_name: surname,
          year_from: yearFrom,
          year_to: yearTo,
          ...(years.birth_year_from !== undefined && { birth_year_from: years.birth_year_from }),
          ...(years.birth_year_to !== undefined && { birth_year_to: years.birth_year_to }),
          ...(s.filters.includes('country') && country ? { country } : {}),
          limit: cap,
          offset: 0,
        };
        try {
          const page = await searchRecords(query, active);
          return { ok: true as const, page, query };
        } catch (error) {
          return { ok: false as const, failure: classifySourceFailure(error, signal) };
        }
      }),
    );
  const [fullName, ...otherNames] = givenNames.values();
  const results = await searchGiven(fullName, signal).finally(alternates.arrive);
  const unsearched: string[] = [];
  if (otherNames.length && !results.every((r) => !r.ok && r.failure.reason === 'mirror_disabled')) {
    await alternates.ready;
    for (const given of otherNames) {
      if (!alternates.signal.aborted) {
        const batch = await searchGiven(given, alternates.signal);
        const cutShort = alternates.signal.aborted && batch.some((r) => !r.ok);
        results.push(...(cutShort ? batch.filter((r) => r.ok) : batch));
        if (!cutShort) continue;
      }
      if (given) unsearched.push(given);
    }
  }
  const successes = results.filter((r) => r.ok);
  if (successes.length === 0) {
    const firstFail = results.find((r) => !r.ok);
    return {
      source: s.id,
      status: firstFail?.failure.status ?? 'unavailable',
      reason: firstFail?.failure.reason ?? 'upstream_unavailable',
      notices: firstFail?.failure.notices,
      matches: [],
    };
  }

  const deduped = new Map<string, InternalMatch>();
  let totalReported = 0;
  const noticeSet = new Set<string>();
  let truncated = false;
  if (results.length !== successes.length)
    noticeSet.add(
      `${results.length - successes.length} of ${results.length} name searches failed.`,
    );
  if (unsearched.length)
    noticeSet.add(
      `Time ran out before searching ${unsearched.map((name) => `"${name}"`).join(', ')} as a given name. Set sources to ${s.id} alone to include ${unsearched.length === 1 ? 'it' : 'them'}.`,
    );
  for (const ok of successes) {
    const cutoff = pageCutoff(ok.page, ok.query);
    if (cutoff) {
      truncated = true;
      noticeSet.add(cutoff);
    }
    totalReported = Math.max(totalReported, ok.page.total);
    for (const notice of ok.page.notices ?? []) {
      if (
        !notice.startsWith('No records matched') &&
        !notice.startsWith('Try first_name') &&
        !notice.startsWith('No matching entries')
      )
        noticeSet.add(notice);
    }
    for (const row of ok.page.records) {
      const key =
        row.record_id ??
        JSON.stringify([
          row.url,
          row.record_type,
          row.event_date?.raw,
          row.event_place,
          s.id === 'nyc_marriages' ? row.persons.slice(0, 1) : row.persons,
          row.details,
        ]);
      const existing = deduped.get(key);
      if (
        existing &&
        (s.id !== 'nyc_marriages' ||
          !row.persons.some((p) => p.role === 'other party on certificate') ||
          existing.comparison.some((c) => c.field === 'spouse' && c.record))
      )
        continue;
      deduped.set(key, compareIndexRow(subject, s, row));
    }
  }
  return {
    source: s.id,
    status: 'ok',
    total: Math.max(totalReported, deduped.size),
    truncated,
    matches: [...deduped.values()],
    ...(noticeSet.size && { notices: [...noticeSet] }),
  };
}

/**
 * Group cross-archive copies sharing normalized person, event kind, exact YYYY-MM-DD date, and
 * normalized place, while never merging records from the same archive or with differing document_number.
 */
function groupDuplicateMatches(
  items: InternalMatch[],
  isIdMode: boolean,
): Array<{
  entry: z.infer<typeof matchEntrySchema>;
  sortMeta: RecordOrder;
  sourcesInGroup: Set<string>;
}> {
  type Group = [InternalMatch, ...InternalMatch[]];
  const buckets = new Map<string, Group[]>();
  const ungrouped: Group[] = [];

  for (const item of items) {
    const exactDate = exactIsoDate(item.eventDate);
    const personKey = item.personName ? foldWords(item.personName) : undefined;
    const placeKey = normalizePlaceKey(item.eventPlace);
    if (!exactDate || !personKey || !placeKey) {
      ungrouped.push([item]);
      continue;
    }
    const baseKey = `${personKey}|${item.eventKind}|${exactDate}|${placeKey}`;
    const groups = buckets.get(baseKey) ?? [];
    const docNorm = item.documentNumber ? foldWords(item.documentNumber) : undefined;

    const compatible = groups.find((group) =>
      group.every((existing) => {
        if (existing.archiveKey === item.archiveKey) return false;
        const existingDoc = existing.documentNumber
          ? foldWords(existing.documentNumber)
          : undefined;
        if (docNorm && existingDoc && docNorm !== existingDoc) return false;
        return true;
      }),
    );
    if (compatible) compatible.push(item);
    else groups.push([item]);
    buckets.set(baseKey, groups);
  }

  const allGroups = ungrouped.concat([...buckets.values()].flat());
  return allGroups.map((group) => {
    const ordered = group.sort((a, b) => {
      const evidence = compareEvidence(a, b);
      if (evidence) return evidence;
      if (Boolean(a.scanUrl) !== Boolean(b.scanUrl)) return a.scanUrl ? -1 : 1;
      if (a.hasFullDetail !== b.hasFullDetail) return a.hasFullDetail ? -1 : 1;
      return compareRecordMatches(a, b);
    });

    const primary = ordered[0];
    const bestScanUrl = ordered.find((copy) => copy.scanUrl)?.scanUrl;
    const anyCited = isIdMode ? ordered.some((copy) => copy.alreadyCited === true) : undefined;
    const duplicateRecords =
      ordered.length > 1
        ? ordered.map((copy) => ({
            source: copy.source,
            ...(copy.documentNumber && { document_number: copy.documentNumber }),
            ...(copy.recordId && { record_id: copy.recordId }),
            ...(copy.institution && { institution: copy.institution }),
            ...(copy.url && { url: copy.url }),
            ...(copy.scanUrl && { scan_url: copy.scanUrl }),
          }))
        : undefined;

    const entry: z.infer<typeof matchEntrySchema> = {
      source: primary.source,
      ...(primary.recordId && { record_id: primary.recordId }),
      record_type: primary.recordType,
      ...(primary.role && { role: primary.role }),
      ...(primary.personName && { person_name: primary.personName }),
      ...(primary.eventDate && { event_date: primary.eventDate.raw }),
      ...(primary.eventPlace && { event_place: primary.eventPlace }),
      ...(primary.institution && { institution: primary.institution }),
      ...(primary.documentNumber && { document_number: primary.documentNumber }),
      ...(primary.url && { url: primary.url }),
      ...(bestScanUrl && { scan_url: bestScanUrl }),
      ...(isIdMode && { already_cited: Boolean(anyCited) }),
      agrees_count: primary.agreesCount,
      conflicts_count: primary.conflictsCount,
      comparison: primary.comparison,
      ...(primary.adds.length > 0 && { adds: primary.adds }),
      ...(duplicateRecords && { duplicate_records: duplicateRecords }),
    };

    const { conflictsCount, agreesCount, exactVital, dateSort, source } = primary;
    const idKey =
      primary.recordId ??
      [primary.url, primary.personName, primary.eventDate?.raw, primary.eventPlace]
        .filter(Boolean)
        .join('|');
    return {
      entry,
      sortMeta: { conflictsCount, agreesCount, exactVital, dateSort, source, idKey },
      sourcesInGroup: new Set(ordered.map((copy) => copy.source)),
    };
  });
}

/** Find and compare documentary records for a WikiTree profile or structured person. */
export function matchRecords(
  input: MatchRecordsInput,
  callerSignal: AbortSignal,
): Promise<MatchRecordsOutput> {
  const hasId = input.id !== undefined;
  const hasPerson = hasPersonInput(input.person);
  if (hasId && hasPerson) {
    throw invalidParams('Provide either id or person, not both.', {
      reason: 'conflicting_subject',
    });
  }
  if (!hasId && !hasPerson) {
    throw invalidParams('Provide either a WikiTree id or a structured person object.', {
      reason: 'subject_required',
    });
  }

  const { records: candidateSources, notices } = selectRecordSources(input, 'match');

  return withCallDeadline(
    callerSignal,
    matchRecordsDeadlineMs,
    'The record matching request reached its 55-second deadline before completing.',
    { reason: 'upstream_timeout', recovery: unavailableHint },
    async (deadline) => {
      const optional = AbortSignal.any([deadline, AbortSignal.timeout(optionalLookupsDeadlineMs)]);
      const subject =
        hasId && input.id !== undefined
          ? await loadWikiTreeSubject(input.id, deadline)
          : input.person
            ? buildPersonSubject(input.person)
            : undefined;

      if (!subject) {
        return { found: false, guidance: missingRootGuidance };
      }

      const effectiveLimit = Math.min(input.limit, matchRecordsMaxLimit);
      if (input.limit > matchRecordsMaxLimit) {
        notices.push(`The requested limit was capped at ${matchRecordsMaxLimit} matches.`);
      }

      const subjectSummary = {
        ...(subject.id !== undefined && { id: subject.id }),
        ...(subject.wikitreeId && { wikitree_id: subject.wikitreeId }),
        ...(subject.name && { name: subject.name }),
        surnames_searched: subject.surnames,
        ...(subject.birthSurname && { birth_surname: subject.birthSurname }),
        ...(subject.birthDate && { birth_date: subject.birthDate.raw }),
        ...(subject.deathDate && { death_date: subject.deathDate.raw }),
        ...(subject.birthPlace && { birth_place: subject.birthPlace }),
        ...(subject.deathPlace && { death_place: subject.deathPlace }),
        ...(subject.url && { url: subject.url }),
      };

      const byProvider = Map.groupBy(candidateSources, (s) => recordSource(s.id).provider);
      const runs = await Promise.all(
        [...byProvider.values()].flatMap((indexes) => {
          const alternates = alternateNamesTurn(indexes.length, optional);
          return indexes.map((s) =>
            s.id === 'openarchieven'
              ? runOpenArchivesSearch(subject, s, input.country, input.kinds, deadline, optional)
              : runStandardSourceSearch(subject, s, input.country, deadline, alternates),
          );
        }),
      );

      const allInternal = runs.flatMap((run) => run.matches);
      const grouped = groupDuplicateMatches(allInternal, subject.isIdMode).sort((a, b) =>
        compareRecordMatches(a.sortMeta, b.sortMeta),
      );
      const limited = grouped.slice(0, effectiveLimit);
      const truncated = grouped.length > effectiveLimit || runs.some((run) => run.truncated);
      if (grouped.length > effectiveLimit) {
        notices.push(
          `Returned top ${effectiveLimit} of ${grouped.length} grouped matches. Increase limit (up to ${matchRecordsMaxLimit}) or narrow with country, kinds, or sources.`,
        );
      }

      const matchedCountBySource = new Map<string, number>();
      for (const item of limited) {
        for (const src of item.sourcesInGroup) {
          matchedCountBySource.set(src, (matchedCountBySource.get(src) ?? 0) + 1);
        }
      }

      const sources = runs.map((run) => ({
        source: run.source,
        status: run.status,
        ...(run.reason && { reason: run.reason }),
        compared: run.matches.length,
        matched: matchedCountBySource.get(run.source) ?? 0,
        ...(run.total !== undefined && { total: run.total }),
        ...(run.notices?.length && { notices: run.notices }),
      }));

      return {
        found: true,
        subject: subjectSummary,
        ordering: recordMatchesOrdering,
        truncated,
        matches: limited.map((item) => item.entry),
        sources,
        ...(notices.length && { notices }),
      };
    },
  );
}
