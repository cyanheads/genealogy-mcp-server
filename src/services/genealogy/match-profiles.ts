/**
 * @fileoverview Match the people named in an archival record against WikiTree profiles with
 * field-by-field comparison and family-link corroboration.
 * @module services/genealogy/match-profiles
 */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, McpError } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../config/server-config.js';
import { parseMirrorRecordId } from '../mirror/mirror-service.js';
import { mirrorSources } from '../mirror/mirror-sources.js';
import { readArchiveRecord } from '../open-archives/read-record.js';
import { readRegisterRecord, registerId } from '../riksarkivet/read-register-entry.js';
import { seBirths, seMarriages } from '../riksarkivet/registers.js';
import {
  isVisible,
  parseWikiTree,
  profileFields,
  publicTreePrivacy,
  type RawProfile,
  rawProfileSchema,
  summarize,
} from '../wikitree/profile.js';
import { wikiRequest, withWikiTreeDeadline } from '../wikitree/wiki-request.js';
import {
  buildStructuredName,
  type CanonicalEventKind,
  type CanonicalRole,
  type ComparableDate,
  type ComparableName,
  classifyEventKind,
  classifyRole,
  compareProfileCandidates,
  compareSubjectWithRecord,
  deriveBirthDateFromAge,
  extractArchivePlace,
  fieldComparisonSchema,
  isBaptismWitnessProseRole,
  isWitnessOrOfficialRole,
  parseAgeYears,
  parseComparableDate,
  parseFlatName,
  profileCandidatesOrdering,
  type RecordPersonFacts,
  type SubjectFacts,
} from './match-compare.js';
import { historicalYearTo } from './search-records.js';
import { blankAsUnset, pageLimit } from './tool-fields.js';
import { unavailableHint, withCallDeadline } from './upstream.js';

export const matchProfilesDefaultLimit = 5;
export const matchProfilesMaxLimit = 10;
export const matchProfilesMaxPersons = 12;

const wikiTreeBirthYearRestriction = 1940;
const searchDateSpread = '2';
const mirrorSourceIds = new Set(mirrorSources.map((s) => s.id));

export const matchProfilesInput = z.object({
  record_id: z
    .string()
    .trim()
    .min(1)
    .describe(
      'Open Archives archive_code:identifier or HTTP(S) record URL including older openarch.nl links, or Swedish riksarkivet:ID or https://data.riksarkivet.se/register/ URL.',
    ),
  include_witnesses: blankAsUnset(z.boolean().default(false)).describe(
    'Include witness and official roles (such as Getuige, Ambtenaar, Notaris, Predikant, Bode, Aangever) in WikiTree searches. Swedish witnessOfBaptism prose stays skipped. Defaults to false.',
  ),
  limit: pageLimit(matchProfilesDefaultLimit).describe(
    `Maximum WikiTree candidates per person. Defaults to ${matchProfilesDefaultLimit}; capped at ${matchProfilesMaxLimit}.`,
  ),
});
export type MatchProfilesInput = z.infer<typeof matchProfilesInput>;

/** Flat candidate schema (no nested profile object) to stay inside format-parity-depth-limit. */
const candidateProfileSchema = z
  .object({
    id: z.int().positive().describe('Stable numeric WikiTree person ID.'),
    wikitree_id: z.string().optional().describe('WikiTree page name, when shared.'),
    name: z.string().optional().describe('Display name assembled from disclosed WikiTree fields.'),
    birth_surname: z
      .string()
      .optional()
      .describe('Surname at birth when different from the shown surname.'),
    birth_date: z.string().optional().describe('Birth date or decade as shared by WikiTree.'),
    death_date: z.string().optional().describe('Death date or decade as shared by WikiTree.'),
    birth_location: z.string().optional().describe('Birth location recorded on WikiTree.'),
    death_location: z.string().optional().describe('Death location recorded on WikiTree.'),
    privacy_limited: z
      .boolean()
      .describe('Whether WikiTree restricts ordinary public profile fields.'),
    url: z.string().optional().describe('Canonical HTTPS WikiTree profile link.'),
    corroborated: z
      .boolean()
      .describe(
        'Whether verified WikiTree links connect this candidate to another matched person in the record.',
      ),
    corroborated_links: z
      .array(z.string())
      .optional()
      .describe(
        'Verified parent-child or spousal links to other matched candidates in this record.',
      ),
    agrees_count: z.int().nonnegative().describe('Number of compared fields that agree.'),
    conflicts_count: z.int().nonnegative().describe('Number of compared fields that conflict.'),
    comparison: z
      .array(fieldComparisonSchema)
      .describe('Field-by-field comparison between the record person and this WikiTree profile.'),
  })
  .describe('Flat WikiTree candidate profile with field comparisons and corroboration status.');

const matchedPersonSchema = z
  .object({
    name: z.string().describe('Person name as recorded in the document.'),
    role: z.string().describe('Primary role in the record.'),
    relationship: z
      .string()
      .optional()
      .describe('Inferred relationship to other people in the record.'),
    birth_date: z
      .string()
      .optional()
      .describe('Recorded or age-estimated birth date from the record.'),
    age: z.string().optional().describe('Recorded age at the event, when supplied.'),
    candidates: z
      .array(candidateProfileSchema)
      .describe('Ranked visible WikiTree candidates for this person.'),
  })
  .describe('One person from the record with visible WikiTree candidate matches.');

const unmatchedPersonSchema = z
  .object({
    name: z.string().describe('Person name as recorded in the document.'),
    role: z.string().describe('Primary role in the record.'),
    relationship: z.string().optional().describe('Relationship to other people in the record.'),
    note: z
      .string()
      .optional()
      .describe('Additional search detail, such as retry without parents.'),
  })
  .describe('One searched person with no visible WikiTree match.');

const skippedPersonSchema = z
  .object({
    name: z.string().optional().describe('Recorded name or text for the skipped entry.'),
    role: z.string().describe('Recorded role.'),
    reason: z
      .enum(['witness_or_official_role', 'unsearchable_witness_prose', 'missing_name'])
      .describe('Why this entry was not searched on WikiTree.'),
  })
  .describe('One person or prose entry excluded from WikiTree search.');

const deferredPersonSchema = z
  .object({
    name: z.string().describe('Person name as recorded in the document.'),
    role: z.string().describe('Primary role in the record.'),
    relationship: z.string().optional().describe('Relationship to other people in the record.'),
    reason: z.literal('person_limit_exceeded').describe('Deferred past the 12-person search cap.'),
  })
  .describe('One searchable person deferred past the per-call person cap.');

const corroboratedLinkSchema = z
  .object({
    relation: z.enum(['parent_child', 'spouse']).describe('Verified WikiTree relationship type.'),
    from_id: z.int().positive().describe('Numeric WikiTree ID of the child or first spouse.'),
    from_wikitree_id: z.string().optional().describe('WikiTree page name of the first profile.'),
    from_role: z.string().describe('Record role of the first person.'),
    to_id: z.int().positive().describe('Numeric WikiTree ID of the parent or second spouse.'),
    to_wikitree_id: z.string().optional().describe('WikiTree page name of the second profile.'),
    to_role: z.string().describe('Record role of the second person.'),
    marriage_date: z
      .string()
      .optional()
      .describe('WikiTree marriage date when verifying a spouse link.'),
    marriage_location: z
      .string()
      .optional()
      .describe('WikiTree marriage location when verifying a spouse link.'),
  })
  .describe('One verified WikiTree link between two matched candidates.');

const familyCorroborationSchema = z
  .object({
    summary: z.string().describe('Concise summary of the connected WikiTree family group.'),
    member_ids: z
      .array(z.int().positive())
      .describe('Numeric WikiTree IDs connected in this group.'),
    links: z
      .array(corroboratedLinkSchema)
      .describe('Verified parent-child and spousal links in this group.'),
  })
  .describe('Connected WikiTree family corroborated across people in the record.');

export const matchProfilesOutput = z.object({
  source: z.string().describe('Record provider (openarchieven or riksarkivet).'),
  record_id: z.string().describe('Canonical archival record identifier.'),
  found: z
    .boolean()
    .describe('Whether the archival record was found and visible under the active privacy policy.'),
  guidance: z
    .string()
    .optional()
    .describe('Recovery guidance when the record is missing or withheld.'),
  record: z
    .object({
      type: z.string().optional().describe('Recorded document or event type.'),
      date: z.string().optional().describe('Recorded event date.'),
      place: z
        .string()
        .optional()
        .describe('Recorded event place, falling back to SourcePlace when EventPlace is absent.'),
      institution: z.string().optional().describe('Holding archive or institution.'),
      url: z.string().optional().describe('Public archival record URL.'),
      scan_url: z.string().optional().describe('Digitized scan URL when available.'),
    })
    .optional()
    .describe('Summary of the archival record read.'),
  ordering: z
    .string()
    .optional()
    .describe('Deterministic ordering rule applied to candidates (no scores or percentages).'),
  truncated: z
    .boolean()
    .optional()
    .describe(
      'Whether any searched person had more visible candidates than limit, or searchable people were deferred past the 12-person cap.',
    ),
  persons: z
    .array(matchedPersonSchema)
    .optional()
    .describe('Searched people with at least one visible WikiTree candidate.'),
  unmatched: z
    .array(unmatchedPersonSchema)
    .optional()
    .describe('Searched people with no visible WikiTree match.'),
  skipped_persons: z
    .array(skippedPersonSchema)
    .optional()
    .describe('Witnesses, officials, unsearchable prose entries, or unnamed entries not searched.'),
  deferred_persons: z
    .array(deferredPersonSchema)
    .optional()
    .describe('Searchable people deferred past the 12-person limit.'),
  family_corroboration: z
    .array(familyCorroborationSchema)
    .optional()
    .describe('Connected WikiTree family groups corroborated across candidates in this record.'),
  notices: z.array(z.string()).optional().describe('Search notices, privacy notes, and caps.'),
});
export type MatchProfilesOutput = z.infer<typeof matchProfilesOutput>;

const searchPageSchema = z.tuple([
  z.object({
    status: z.literal(0),
    matches: z.array(rawProfileSchema),
    total: z.int().nonnegative(),
    start: z.int().nonnegative(),
    limit: z.int().positive(),
  }),
]);

const restrictedBirthDateSchema = z.tuple([
  z.object({
    status: z.literal(
      'Birth dates after 1940 can only be searched within the Watchlists of logged-in members.',
    ),
  }),
]);

const missingSearchTermsSchema = z.tuple([
  z.object({ status: z.literal('You must provide something to search with.') }),
]);

const spouseFragmentSchema = rawProfileSchema.extend({
  marriage_date: z.string().nullish(),
  marriage_end_date: z.string().nullish(),
  marriage_location: z.string().nullish(),
  do_not_display: z.union([z.string(), z.int(), z.boolean()]).nullish(),
});

const spousesCollectionSchema = z.union([
  z.record(z.string(), spouseFragmentSchema),
  z.array(spouseFragmentSchema),
]);

const batchSpousesEnvelopeSchema = z.tuple([
  z.object({
    status: z.literal(0),
    items: z.array(
      z.object({
        key: z.string().optional(),
        person: rawProfileSchema
          .extend({
            Spouses: spousesCollectionSchema.optional(),
          })
          .nullish(),
      }),
    ),
  }),
]);

interface ExtractedPerson {
  age?: string | undefined;
  birthDate?: ComparableDate | undefined;
  birthPlace?: string | undefined;
  birthPlaceNote?: string | undefined;
  childBirthDate?: ComparableDate | undefined;
  deathDate?: ComparableDate | undefined;
  deathPlace?: string | undefined;
  fatherIdx?: number | undefined;
  firstName?: string | undefined;
  id?: string | undefined;
  index: number;
  isBaptismWitnessProse: boolean;
  isWitnessOnly: boolean;
  lastName?: string | undefined;
  motherIdx?: number | undefined;
  name?: ComparableName | undefined;
  occupation?: string | undefined;
  rawName?: string | undefined;
  relationship?: string | undefined;
  residence?: string | undefined;
  role: CanonicalRole;
  rolePriority: number;
  roleRaw: string;
  searchSurnames?: string[] | undefined;
  spouseIdxs: number[];
}

interface ParsedRecord {
  eventDate?: ComparableDate | undefined;
  eventKind: CanonicalEventKind;
  eventPlace?: string | undefined;
  eventPlaceNote?: string | undefined;
  eventType?: string | undefined;
  institution?: string | undefined;
  persons: ExtractedPerson[];
  recordId: string;
  scanUrl?: string | undefined;
  source: 'openarchieven' | 'riksarkivet';
  url?: string | undefined;
}

function rolePriority(role: CanonicalRole): number {
  if (role === 'child' || role === 'groom' || role === 'bride' || role === 'deceased') return 1;
  if (
    role === 'father' ||
    role === 'mother' ||
    role === 'spouse' ||
    role === 'father_of_groom' ||
    role === 'mother_of_groom' ||
    role === 'father_of_bride' ||
    role === 'mother_of_bride'
  )
    return 2;
  if (role === 'witness' || role === 'baptism_witnesses') return 4;
  return 3;
}

function addSpouseLink(
  persons: ExtractedPerson[],
  aIdx: number | undefined,
  bIdx: number | undefined,
) {
  if (aIdx === undefined || bIdx === undefined || aIdx === bIdx) return;
  const a = persons[aIdx];
  const b = persons[bIdx];
  if (!a || !b) return;
  if (!a.spouseIdxs.includes(bIdx)) a.spouseIdxs.push(bIdx);
  if (!b.spouseIdxs.includes(aIdx)) b.spouseIdxs.push(aIdx);
}

function splitNameForSearch(
  nameParts: unknown,
  rawName: string | undefined,
): {
  comparable?: ComparableName | undefined;
  firstName?: string | undefined;
  lastName?: string | undefined;
} {
  if (nameParts && typeof nameParts === 'object' && !Array.isArray(nameParts)) {
    const n = nameParts as Record<string, unknown>;
    const str = (key: string) =>
      typeof n[key] === 'string' && n[key].trim() ? n[key].trim() : undefined;
    const firstName =
      [str('PersonNameFirstName'), str('PersonNamePatronym')].filter(Boolean).join(' ') ||
      undefined;
    const lastName =
      [str('PersonNamePrefixLastName'), str('PersonNameLastName')].filter(Boolean).join(' ') ||
      undefined;
    if (firstName || lastName) {
      return {
        firstName,
        lastName,
        comparable: buildStructuredName({
          first: firstName,
          surnames: lastName ? [lastName] : undefined,
          raw: rawName,
        }),
      };
    }
  }
  const trimmed = rawName?.trim();
  if (!trimmed) return {};
  const comma = trimmed.indexOf(',');
  if (comma > 0) {
    const lastName = trimmed.slice(0, comma).trim() || undefined;
    const firstName = trimmed.slice(comma + 1).trim() || undefined;
    return {
      firstName,
      lastName,
      comparable: buildStructuredName({
        first: firstName,
        surnames: lastName ? [lastName] : undefined,
        raw: trimmed,
      }),
    };
  }
  const parsed = parseFlatName(trimmed);
  if (!parsed) return {};
  const lastName = parsed.surnames[0];
  let firstName: string | undefined;
  if (parsed.given.length > 0) {
    if (lastName && trimmed.toLowerCase().endsWith(lastName.toLowerCase())) {
      firstName = trimmed.slice(0, trimmed.length - lastName.length).trim() || undefined;
    } else if (!lastName) {
      firstName = trimmed;
    } else {
      firstName = parsed.given.join(' ');
    }
  }
  return { firstName, lastName, comparable: parsed };
}

function wireStandardRelationships(
  persons: ExtractedPerson[],
  eventKind: CanonicalEventKind,
  relations: Record<string, unknown>[] = [],
) {
  const byRole = (role: CanonicalRole) => persons.find((p) => p.role === role);
  const byId = new Map<string, ExtractedPerson>();
  for (const p of persons) if (p.id) byId.set(p.id, p);

  const father = byRole('father');
  const mother = byRole('mother');
  for (const p of persons) {
    if (p.role === 'child' || p.role === 'deceased') {
      if (father) p.fatherIdx = father.index;
      if (mother) p.motherIdx = mother.index;
    }
  }
  if (
    (eventKind === 'birth' || eventKind === 'baptism' || eventKind === 'death') &&
    father &&
    mother
  ) {
    addSpouseLink(persons, father.index, mother.index);
  }

  const groom = byRole('groom');
  const bride = byRole('bride');
  const fatherOfGroom = byRole('father_of_groom');
  const motherOfGroom = byRole('mother_of_groom');
  const fatherOfBride = byRole('father_of_bride');
  const motherOfBride = byRole('mother_of_bride');

  if (groom) {
    if (fatherOfGroom) groom.fatherIdx = fatherOfGroom.index;
    if (motherOfGroom) groom.motherIdx = motherOfGroom.index;
  }
  if (bride) {
    if (fatherOfBride) bride.fatherIdx = fatherOfBride.index;
    if (motherOfBride) bride.motherIdx = motherOfBride.index;
  }
  addSpouseLink(persons, groom?.index, bride?.index);
  addSpouseLink(persons, fatherOfGroom?.index, motherOfGroom?.index);
  addSpouseLink(persons, fatherOfBride?.index, motherOfBride?.index);

  const deceased = byRole('deceased');
  for (const sp of persons.filter((p) => p.role === 'spouse')) {
    if (deceased) addSpouseLink(persons, deceased.index, sp.index);
  }

  // Wire Open Archives RelationPP person-to-person links.
  for (const rel of relations) {
    const refs = rel.PersonKeyRef;
    const relType = typeof rel.RelationType === 'string' ? rel.RelationType : undefined;
    if (!Array.isArray(refs) || refs.length < 2 || !relType) continue;
    const first = byId.get(String(refs[0]));
    const second = byId.get(String(refs[1]));
    if (!first || !second) continue;
    const kind = classifyRole(relType);
    if (kind === 'father') second.fatherIdx ??= first.index;
    else if (kind === 'mother') second.motherIdx ??= first.index;
    else if (kind === 'spouse') addSpouseLink(persons, first.index, second.index);
  }

  // Build readable relationship strings for every person.
  for (const p of persons) {
    const fatherName = p.fatherIdx !== undefined ? persons[p.fatherIdx]?.rawName : undefined;
    const motherName = p.motherIdx !== undefined ? persons[p.motherIdx]?.rawName : undefined;
    const parentsLabel = [fatherName, motherName].filter(Boolean).join(' & ');
    const child = persons.find((c) => c.fatherIdx === p.index || c.motherIdx === p.index);
    p.childBirthDate = child?.birthDate;
    const firstSpouseIdx = p.spouseIdxs[0];
    const spouseName = firstSpouseIdx !== undefined ? persons[firstSpouseIdx]?.rawName : undefined;

    if (p.role === 'child') {
      p.relationship = parentsLabel ? `child of ${parentsLabel}` : p.roleRaw;
    } else if (p.role === 'father') {
      p.relationship = child?.rawName ? `father of ${child.rawName}` : p.roleRaw;
    } else if (p.role === 'mother') {
      p.relationship = child?.rawName ? `mother of ${child.rawName}` : p.roleRaw;
    } else if (p.role === 'groom') {
      const parts = [
        spouseName ? `groom of ${spouseName}` : p.roleRaw,
        parentsLabel ? `child of ${parentsLabel}` : '',
      ].filter(Boolean);
      p.relationship = parts.join('; ');
    } else if (p.role === 'bride') {
      const parts = [
        spouseName ? `bride of ${spouseName}` : p.roleRaw,
        parentsLabel ? `child of ${parentsLabel}` : '',
      ].filter(Boolean);
      p.relationship = parts.join('; ');
    } else if (p.role === 'father_of_groom') {
      p.relationship = groom?.rawName ? `father of groom ${groom.rawName}` : p.roleRaw;
    } else if (p.role === 'mother_of_groom') {
      p.relationship = groom?.rawName ? `mother of groom ${groom.rawName}` : p.roleRaw;
    } else if (p.role === 'father_of_bride') {
      p.relationship = bride?.rawName ? `father of bride ${bride.rawName}` : p.roleRaw;
    } else if (p.role === 'mother_of_bride') {
      p.relationship = bride?.rawName ? `mother of bride ${bride.rawName}` : p.roleRaw;
    } else if (p.role === 'deceased') {
      const parts = [
        'deceased',
        parentsLabel ? `child of ${parentsLabel}` : '',
        spouseName ? `spouse of ${spouseName}` : '',
      ].filter(Boolean);
      p.relationship = parts.join('; ');
    } else {
      p.relationship = p.roleRaw;
    }
  }
}

function parseOpenArchivesRecord(
  record: Awaited<ReturnType<typeof readArchiveRecord>>,
): ParsedRecord {
  const citation = record.citation as
    | {
        type?: { value?: string };
        institution?: unknown;
        scan_url?: string;
        source_metadata?: Record<string, unknown>;
      }
    | undefined;
  const eventObj = record.event as
    | {
        type?: { value?: string };
        date?: { raw: string; year?: number; month?: number; day?: number; status?: string };
        place?: unknown;
      }
    | undefined;
  const eventType = eventObj?.type?.value ?? citation?.type?.value;
  const eventKind = classifyEventKind(eventType);
  const eventDate = parseComparableDate(eventObj?.date);
  const directEventPlace = extractArchivePlace(eventObj?.place);
  const sourcePlace = extractArchivePlace(citation?.source_metadata?.SourcePlace);
  const eventPlace = directEventPlace ?? sourcePlace;
  const eventPlaceNote =
    !directEventPlace && sourcePlace
      ? 'Place read from SourcePlace because EventPlace was omitted.'
      : undefined;

  const rawPersons = (record.persons ?? []) as Array<{
    id?: string;
    name?: string;
    name_parts?: unknown;
    roles?: Array<{ value: string; label_en?: string }>;
    age?: string;
    profession?: string;
    residence?: string;
    birth_date?: { raw: string; year?: number; month?: number; day?: number; status?: string };
    birth_place?: unknown;
  }>;

  const persons: ExtractedPerson[] = rawPersons.map((p, index) => {
    const roleValues = (p.roles ?? []).map((r) => r.value).filter(Boolean);
    const nonWitnessRole = roleValues.find((r) => !isWitnessOrOfficialRole(r));
    const roleRaw = nonWitnessRole ?? roleValues[0] ?? 'Registered';
    const isWitnessOnly =
      roleValues.length > 0 && roleValues.every((r) => isWitnessOrOfficialRole(r));
    const role = classifyRole(roleRaw);
    const { firstName, lastName, comparable } = splitNameForSearch(p.name_parts, p.name);
    const directBirth = parseComparableDate(p.birth_date);
    const ageYears = parseAgeYears(p.age);
    const birthDate =
      directBirth ??
      (eventKind === 'birth' && role === 'child'
        ? eventDate
        : ageYears !== undefined
          ? deriveBirthDateFromAge(ageYears, eventDate)
          : undefined);
    const directBirthPlace = extractArchivePlace(p.birth_place);
    const birthPlace =
      directBirthPlace ??
      ((eventKind === 'birth' || eventKind === 'baptism') && role === 'child'
        ? eventPlace
        : undefined);
    const birthPlaceNote = !directBirthPlace && birthPlace ? eventPlaceNote : undefined;

    return {
      index,
      id: p.id,
      rawName: p.name?.trim() || undefined,
      firstName,
      lastName,
      name: comparable,
      role,
      roleRaw,
      rolePriority: rolePriority(role),
      isWitnessOnly,
      isBaptismWitnessProse: false,
      birthDate,
      birthPlace,
      birthPlaceNote,
      deathDate: eventKind === 'death' && role === 'deceased' ? eventDate : undefined,
      deathPlace: eventKind === 'death' && role === 'deceased' ? eventPlace : undefined,
      age: p.age,
      occupation: p.profession,
      residence: p.residence,
      spouseIdxs: [],
    };
  });

  const relations = ((record.relations ?? []) as Record<string, unknown>[]).filter(Boolean);
  wireStandardRelationships(persons, eventKind, relations);

  return {
    source: 'openarchieven',
    recordId: record.record_id,
    eventType,
    eventKind,
    eventDate,
    eventPlace,
    eventPlaceNote,
    institution: typeof citation?.institution === 'string' ? citation.institution : undefined,
    url: record.url,
    scanUrl: typeof citation?.scan_url === 'string' ? citation.scan_url : undefined,
    persons,
  };
}

/** These surnames are search hints only. The document still names the child by given names. */
function childSurnames(father: ExtractedPerson, gender: string | undefined) {
  const names = new Set<string>();
  if (father.lastName) names.add(father.lastName);
  const first = father.firstName?.split(/\s+/u, 1)[0];
  if (first && (gender === 'Man' || gender === 'Kvinna')) {
    const stem =
      new Map([
        ['ola', 'Ol'],
        ['swen', 'Sven'],
        ['pehr', 'Per'],
      ]).get(first.toLowerCase()) ?? first;
    names.add(
      `${stem}${stem.toLowerCase().endsWith('s') ? '' : 's'}${gender === 'Man' ? 'son' : 'dotter'}`,
    );
  }
  return [...names];
}

function parseRiksarkivetRecord(
  record: Extract<Awaited<ReturnType<typeof readRegisterRecord>>, { found: true }>,
): ParsedRecord {
  const citation = record.citation as { institution?: string; scan_url?: string } | undefined;
  const eventObj = record.event as
    | {
        type?: { value?: string };
        date?: { raw: string; year?: number; month?: number; day?: number; status?: string };
        place?: string;
      }
    | undefined;
  const eventType = eventObj?.type?.value;
  const eventKind = classifyEventKind(eventType);
  const eventDate = parseComparableDate(eventObj?.date);
  const eventPlace = typeof eventObj?.place === 'string' ? eventObj.place : undefined;

  const rawPersons = (record.persons ?? []) as Array<{
    roles?: Array<{ value: string }>;
    name?: string;
    occupation?: string;
    residence?: string;
    birth_place?: string;
    birth_date_or_age?: string;
    gender?: { value?: string };
  }>;

  const persons: ExtractedPerson[] = rawPersons.map((p, index) => {
    const roleRaw = p.roles?.[0]?.value ?? 'other';
    const isProse = isBaptismWitnessProseRole(roleRaw);
    const isWitnessOnly = isProse || isWitnessOrOfficialRole(roleRaw);
    const role = classifyRole(roleRaw);
    const givenOnly =
      role === 'child' &&
      p.name &&
      !p.name.includes(',') &&
      !/\s\p{L}+(?:son|sen|dotter|datter)$/iu.test(p.name.trim());
    const { firstName, lastName, comparable } = isProse
      ? {}
      : givenOnly
        ? {
            firstName: p.name?.trim(),
            lastName: undefined,
            comparable: buildStructuredName({ first: p.name }),
          }
        : splitNameForSearch(undefined, p.name);

    let birthDate: ComparableDate | undefined;
    let age: string | undefined;
    if (p.birth_date_or_age) {
      const asDate = parseComparableDate(p.birth_date_or_age);
      if (asDate?.year) {
        birthDate = asDate;
      } else {
        const ageYears = parseAgeYears(p.birth_date_or_age);
        if (ageYears !== undefined) {
          age = p.birth_date_or_age;
          birthDate = deriveBirthDateFromAge(ageYears, eventDate);
        }
      }
    }
    if (!birthDate && eventKind === 'birth' && role === 'child') birthDate = eventDate;

    return {
      index,
      rawName: p.name?.trim() || undefined,
      firstName,
      lastName,
      name: comparable,
      role,
      roleRaw,
      rolePriority: rolePriority(role),
      isWitnessOnly,
      isBaptismWitnessProse: isProse,
      birthDate,
      birthPlace: p.birth_place,
      age,
      occupation: p.occupation,
      residence: p.residence,
      spouseIdxs: [],
    };
  });

  wireStandardRelationships(persons, eventKind);

  for (const child of persons) {
    if (child.role !== 'child' || child.lastName || child.fatherIdx === undefined) continue;
    const father = persons[child.fatherIdx];
    if (!father) continue;
    const surname = father.lastName?.replace(/\bd\.\s*[yäg]\.$/iu, '').trim() || undefined;
    if (surname !== father.lastName) {
      father.lastName = surname;
      father.name = buildStructuredName({
        first: father.firstName,
        surnames: [surname],
        raw: father.rawName,
      });
    }
    child.searchSurnames = childSurnames(father, rawPersons[child.index]?.gender?.value);
  }

  return {
    source: 'riksarkivet',
    recordId: record.record_id,
    eventType,
    eventKind,
    eventDate,
    eventPlace,
    institution: citation?.institution ?? 'Riksarkivet',
    url: record.url,
    scanUrl: citation?.scan_url,
    persons,
  };
}

interface RawCandidate {
  id: number;
  raw: RawProfile & { Id: number };
  summary: ReturnType<typeof summarize>;
}

function buildSearchParams(
  person: ExtractedPerson,
  allPersons: ExtractedPerson[],
  includeParents: boolean,
  fetchLimit: number,
  notices: Set<string>,
): Record<string, string> {
  const params: Record<string, string> = {
    fields: profileFields,
    start: '0',
    limit: String(fetchLimit),
  };
  if (person.firstName) params.FirstName = person.firstName;
  if (person.lastName) params.LastName = person.lastName;

  if (person.birthDate?.year !== undefined) {
    if (person.birthDate.year >= wikiTreeBirthYearRestriction) {
      notices.add(
        'Omitted birth_date from WikiTree searches for birth years 1940 or later because anonymous WikiTree searches disallow them.',
      );
    } else {
      params.BirthDate = String(person.birthDate.year);
      params.dateSpread = searchDateSpread;
    }
  }
  if (person.deathDate?.year !== undefined) {
    params.DeathDate = String(person.deathDate.year);
    params.dateSpread = searchDateSpread;
  }

  if (includeParents) {
    const father = person.fatherIdx !== undefined ? allPersons[person.fatherIdx] : undefined;
    const mother = person.motherIdx !== undefined ? allPersons[person.motherIdx] : undefined;
    if (father?.firstName) params.fatherFirstName = father.firstName;
    if (father?.lastName) params.fatherLastName = father.lastName;
    if (mother?.firstName) params.motherFirstName = mother.firstName;
    if (mother?.lastName) params.motherLastName = mother.lastName;
  }
  return params;
}

async function runPersonSearch(
  params: Record<string, string>,
  withholdLiving: boolean,
  signal: AbortSignal,
): Promise<{ candidates: RawCandidate[]; hasMore: boolean; restrictedBirth: boolean }> {
  const reply = await wikiRequest('searchPerson', params, signal);
  if (restrictedBirthDateSchema.safeParse(reply).success) {
    return { candidates: [], hasMore: false, restrictedBirth: true };
  }
  if (missingSearchTermsSchema.safeParse(reply).success) {
    return { candidates: [], hasMore: false, restrictedBirth: false };
  }
  const [page] = parseWikiTree(searchPageSchema, reply);
  const candidates: RawCandidate[] = [];
  const seen = new Set<number>();
  for (const row of page.matches) {
    if (!isVisible(row, withholdLiving)) continue;
    if (seen.has(row.Id)) continue;
    seen.add(row.Id);
    candidates.push({ id: row.Id, raw: row, summary: summarize(row) });
  }
  const hasMore = page.matches.length > 0 && page.start + page.matches.length < page.total;
  return { candidates, hasMore, restrictedBirth: false };
}

async function searchWikiTreeForPerson(
  person: ExtractedPerson,
  allPersons: ExtractedPerson[],
  fetchLimit: number,
  withholdLiving: boolean,
  notices: Set<string>,
  signal: AbortSignal,
): Promise<{ candidates: RawCandidate[]; hasMore: boolean; retriedWithoutParents: boolean }> {
  if (person.searchSurnames?.length) {
    const variants = await Promise.all(
      person.searchSurnames.map((lastName) =>
        searchWikiTreeForPerson(
          { ...person, lastName, searchSurnames: undefined },
          allPersons,
          fetchLimit,
          withholdLiving,
          notices,
          signal,
        ),
      ),
    );
    const byId = new Map(variants.flatMap((v) => v.candidates).map((c) => [c.id, c]));
    if (byId.size)
      return {
        candidates: [...byId.values()],
        hasMore: variants.some((v) => v.hasMore),
        retriedWithoutParents: variants.some((v) => v.retriedWithoutParents),
      };
  }
  const hasParents =
    (person.fatherIdx !== undefined &&
      Boolean(allPersons[person.fatherIdx]?.firstName || allPersons[person.fatherIdx]?.lastName)) ||
    (person.motherIdx !== undefined &&
      Boolean(allPersons[person.motherIdx]?.firstName || allPersons[person.motherIdx]?.lastName));

  let params = buildSearchParams(person, allPersons, hasParents, fetchLimit, notices);
  let attempt = await runPersonSearch(params, withholdLiving, signal);

  // If WikiTree unexpectedly refused BirthDate (e.g. edge boundary), retry without BirthDate.
  if (attempt.restrictedBirth && params.BirthDate) {
    const { BirthDate: _dropBirth, ...withoutBirth } = params;
    if (!withoutBirth.DeathDate) delete withoutBirth.dateSpread;
    params = withoutBirth;
    attempt = await runPersonSearch(params, withholdLiving, signal);
  }

  if (attempt.candidates.length === 0 && hasParents) {
    const fallbackParams = buildSearchParams(person, allPersons, false, fetchLimit, notices);
    const retry = await runPersonSearch(fallbackParams, withholdLiving, signal);
    return {
      candidates: retry.candidates,
      hasMore: retry.hasMore,
      retriedWithoutParents: true,
    };
  }

  return {
    candidates: attempt.candidates,
    hasMore: attempt.hasMore,
    retriedWithoutParents: false,
  };
}

function candidateToSubjectFacts(
  raw: RawProfile & { Id: number },
  summary: ReturnType<typeof summarize>,
): SubjectFacts {
  const surnames = [
    raw.LastNameAtBirth ?? undefined,
    raw.LastNameCurrent ?? undefined,
    ...(raw.LastNameOther ? raw.LastNameOther.split(/[,;/]/u) : []),
  ];
  const preferred = [
    raw.RealName ?? undefined,
    ...(raw.Nicknames ? raw.Nicknames.split(/[,;/]/u) : []),
  ];
  const name = buildStructuredName({
    first: raw.FirstName || raw.RealName || undefined,
    middle: raw.MiddleName || undefined,
    surnames,
    preferred,
    raw: summary.name,
  });
  const normQual = (v: string | null | undefined): ComparableDate['qualifier'] | undefined => {
    const t = v?.trim();
    return t === 'before' || t === 'after' || t === 'guess' || t === 'certain' ? t : undefined;
  };
  const birthDate = parseComparableDate(summary.birth_date, normQual(raw.DataStatus?.BirthDate));
  const deathDate = parseComparableDate(summary.death_date, normQual(raw.DataStatus?.DeathDate));
  return {
    name,
    birthDate,
    deathDate,
    birthPlace: summary.birth_location,
    deathPlace: summary.death_location,
  };
}

interface VerifiedLink {
  fromId: number;
  fromRole: string;
  fromWikitreeId?: string | undefined;
  marriageDate?: string | undefined;
  marriageLocation?: string | undefined;
  relation: 'parent_child' | 'spouse';
  toId: number;
  toRole: string;
  toWikitreeId?: string | undefined;
}

function canExposeTreeLinks(raw: RawProfile, withholdLiving: boolean): boolean {
  return !withholdLiving || (raw.Privacy ?? 0) >= publicTreePrivacy;
}

function indexCorroboratedLinkLabels(links: readonly VerifiedLink[]): Map<number, string[]> {
  const byId = new Map<number, string[]>();
  const addLabel = (id: number, label: string) => {
    const existing = byId.get(id) ?? [];
    if (!existing.includes(label)) existing.push(label);
    byId.set(id, existing);
  };
  for (const link of links) {
    const fromLabel = link.fromWikitreeId ?? String(link.fromId);
    const toLabel = link.toWikitreeId ?? String(link.toId);
    if (link.relation === 'parent_child') {
      addLabel(link.fromId, `${link.toRole}: ${toLabel}`);
      addLabel(link.toId, `${link.fromRole}: ${fromLabel}`);
    } else {
      addLabel(link.fromId, `spouse (${link.toRole}): ${toLabel}`);
      addLabel(link.toId, `spouse (${link.fromRole}): ${fromLabel}`);
    }
  }
  return byId;
}

function buildConnectedFamilies(
  links: VerifiedLink[],
): z.infer<typeof familyCorroborationSchema>[] {
  if (!links.length) return [];
  const adj = new Map<number, Set<number>>();
  const labels = new Map<number, string>();
  const addNode = (id: number, wtId: string | undefined) => {
    if (!adj.has(id)) adj.set(id, new Set());
    if (wtId && !labels.has(id)) labels.set(id, wtId);
  };
  for (const link of links) {
    addNode(link.fromId, link.fromWikitreeId);
    addNode(link.toId, link.toWikitreeId);
    adj.get(link.fromId)?.add(link.toId);
    adj.get(link.toId)?.add(link.fromId);
  }

  const visited = new Set<number>();
  const groups: z.infer<typeof familyCorroborationSchema>[] = [];
  const sortedIds = [...adj.keys()].sort((a, b) => a - b);

  for (const startId of sortedIds) {
    if (visited.has(startId)) continue;
    const memberIds: number[] = [];
    const queue = [startId];
    visited.add(startId);
    for (const current of queue) {
      memberIds.push(current);
      for (const next of adj.get(current) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    memberIds.sort((a, b) => a - b);
    const memberSet = new Set(memberIds);
    const groupLinks = links
      .filter((l) => memberSet.has(l.fromId) && memberSet.has(l.toId))
      .map((l) => ({
        relation: l.relation,
        from_id: l.fromId,
        ...(l.fromWikitreeId && { from_wikitree_id: l.fromWikitreeId }),
        from_role: l.fromRole,
        to_id: l.toId,
        ...(l.toWikitreeId && { to_wikitree_id: l.toWikitreeId }),
        to_role: l.toRole,
        ...(l.marriageDate && { marriage_date: l.marriageDate }),
        ...(l.marriageLocation && { marriage_location: l.marriageLocation }),
      }));
    const memberLabels = memberIds.map((id) => labels.get(id) ?? String(id));
    groups.push({
      summary: `${memberLabels.join(', ')} linked by ${groupLinks.length} verified WikiTree relationship${groupLinks.length === 1 ? '' : 's'}.`,
      member_ids: memberIds,
      links: groupLinks,
    });
  }
  return groups;
}

/** Match the people named in an archival record to visible WikiTree profiles. */
export function matchProfiles(
  input: MatchProfilesInput,
  callerSignal: AbortSignal,
): Promise<MatchProfilesOutput> {
  return withCallDeadline(
    callerSignal,
    55_000,
    'The archive read and profile comparisons reached their shared deadline.',
    { reason: 'upstream_timeout', recovery: unavailableHint },
    (signal) => matchRecordPeople(input, signal),
  );
}

async function matchRecordPeople(
  input: MatchProfilesInput,
  callerSignal: AbortSignal,
): Promise<MatchProfilesOutput> {
  const trimmedId = input.record_id.trim();
  let mirrored: ReturnType<typeof parseMirrorRecordId>;
  try {
    mirrored = parseMirrorRecordId(trimmedId);
  } catch (error) {
    if (error instanceof McpError && error.data?.reason === 'invalid_identifier') {
      throw invalidParams(
        'Mirrored court case IDs are not supported by genealogy_match_profiles. Use genealogy_get_record to read mirrored court cases.',
        { reason: 'invalid_identifier', field: 'record_id' },
      );
    }
    throw error;
  }
  if (mirrored !== undefined) {
    throw invalidParams(
      'Mirrored court case IDs are not supported by genealogy_match_profiles. Use genealogy_get_record to read mirrored court cases.',
      { reason: 'invalid_identifier', field: 'record_id' },
    );
  }
  const colonIdx = trimmedId.indexOf(':');
  if (colonIdx > 0 && mirrorSourceIds.has(trimmedId.slice(0, colonIdx).toLowerCase())) {
    throw invalidParams(
      'Mirrored index IDs are not supported by genealogy_match_profiles. Use an Open Archives or Swedish birth/marriage register record_id.',
      { reason: 'invalid_identifier', field: 'record_id' },
    );
  }

  const register = registerId(trimmedId);
  const rawRecord =
    register === undefined
      ? await readArchiveRecord(trimmedId, callerSignal)
      : await readRegisterRecord(
          register,
          {
            default: historicalYearTo(seBirths.descriptor),
            marriage: historicalYearTo(seMarriages.descriptor),
          },
          callerSignal,
        );

  if (!rawRecord.found) {
    return {
      source: rawRecord.source,
      record_id: rawRecord.record_id,
      found: false,
      guidance: rawRecord.guidance,
    };
  }

  const parsed =
    rawRecord.source === 'openarchieven'
      ? parseOpenArchivesRecord(rawRecord)
      : parseRiksarkivetRecord(rawRecord);

  const withholdLiving = getServerConfig().withholdLiving;
  const notices = new Set<string>();
  const effectiveLimit = Math.min(input.limit, matchProfilesMaxLimit);
  if (input.limit > matchProfilesMaxLimit) {
    notices.add(
      `The requested limit was capped at ${matchProfilesMaxLimit} candidates per person.`,
    );
  }

  const skipped: z.infer<typeof skippedPersonSchema>[] = [];
  const eligible: ExtractedPerson[] = [];

  for (const person of parsed.persons) {
    if (person.isBaptismWitnessProse) {
      skipped.push({
        ...(person.rawName && { name: person.rawName }),
        role: person.roleRaw,
        reason: 'unsearchable_witness_prose',
      });
      continue;
    }
    if (person.isWitnessOnly && !input.include_witnesses) {
      skipped.push({
        ...(person.rawName && { name: person.rawName }),
        role: person.roleRaw,
        reason: 'witness_or_official_role',
      });
      continue;
    }
    if (!person.firstName && !person.lastName) {
      skipped.push({
        ...(person.rawName && { name: person.rawName }),
        role: person.roleRaw,
        reason: 'missing_name',
      });
      continue;
    }
    eligible.push(person);
  }

  // Sort searchable persons by role priority (stable by record order), capping at 12.
  const prioritized = [...eligible].sort((a, b) =>
    a.rolePriority !== b.rolePriority ? a.rolePriority - b.rolePriority : a.index - b.index,
  );
  const toSearch = prioritized.slice(0, matchProfilesMaxPersons);
  const deferred = prioritized.slice(matchProfilesMaxPersons).map((p) => ({
    name: p.rawName ?? [p.firstName, p.lastName].filter(Boolean).join(' '),
    role: p.roleRaw,
    ...(p.relationship && { relationship: p.relationship }),
    reason: 'person_limit_exceeded' as const,
  }));

  const fetchLimit = Math.min(25, Math.max(effectiveLimit * 2, 10));

  const searchMap = new Map<
    number,
    {
      person: ExtractedPerson;
      candidates: Array<
        RawCandidate & {
          agreesCount: number;
          comparison: z.infer<typeof fieldComparisonSchema>[];
          conflictsCount: number;
        }
      >;
      hasMore: boolean;
      retriedWithoutParents: boolean;
    }
  >();
  const verifiedLinks: VerifiedLink[] = [];

  if (toSearch.length > 0) {
    await withWikiTreeDeadline(callerSignal, async (deadline) => {
      const searchResults = await Promise.all(
        toSearch.map(async (person) => {
          const result = await searchWikiTreeForPerson(
            person,
            parsed.persons,
            fetchLimit,
            withholdLiving,
            notices,
            deadline,
          );
          const recordFacts: RecordPersonFacts = {
            source:
              parsed.source === 'riksarkivet'
                ? (parsed.eventKind === 'birth' ? seBirths : seMarriages).descriptor
                : undefined,
            childBirthDate: person.childBirthDate,
            name: person.name,
            role: person.role,
            roleRaw: person.roleRaw,
            eventKind: parsed.eventKind,
            eventDate: parsed.eventDate,
            eventPlace: parsed.eventPlace,
            eventPlaceNote: parsed.eventPlaceNote,
            birthDate: person.birthDate,
            birthPlace: person.birthPlace,
            birthPlaceNote: person.birthPlaceNote,
            deathDate: person.deathDate,
            deathPlace: person.deathPlace,
          };
          const candidates = result.candidates.map((cand) => {
            const subjectFacts = candidateToSubjectFacts(cand.raw, cand.summary);
            const { comparison, agreesCount, conflictsCount } = compareSubjectWithRecord(
              subjectFacts,
              recordFacts,
            );
            return { ...cand, comparison, agreesCount, conflictsCount };
          });
          return {
            person,
            candidates,
            hasMore: result.hasMore,
            retriedWithoutParents: result.retriedWithoutParents,
          };
        }),
      );

      for (const entry of searchResults) {
        searchMap.set(entry.person.index, entry);
      }

      // 1. Parent-child corroboration from returned Father/Mother IDs (0 extra WikiTree calls).
      const linkKeys = new Set<string>();
      const parentCorroboratedIds = new Set<number>();
      for (const entry of searchResults) {
        const child = entry.person;
        const parentSlots: Array<{ idx: number | undefined; field: 'Father' | 'Mother' }> = [
          { idx: child.fatherIdx, field: 'Father' },
          { idx: child.motherIdx, field: 'Mother' },
        ];
        for (const slot of parentSlots) {
          if (slot.idx === undefined) continue;
          const parentEntry = searchMap.get(slot.idx);
          if (!parentEntry || parentEntry.candidates.length === 0) continue;
          const parentById = new Map(parentEntry.candidates.map((c) => [c.id, c]));

          for (const childCand of entry.candidates) {
            if (!canExposeTreeLinks(childCand.raw, withholdLiving)) continue;
            const parentId = childCand.raw[slot.field];
            if (!parentId || parentId <= 0) continue;
            const parentCand = parentById.get(parentId);
            if (!parentCand || !canExposeTreeLinks(parentCand.raw, withholdLiving)) continue;
            const key = `parent_child:${childCand.id}:${parentCand.id}`;
            if (linkKeys.has(key)) continue;
            linkKeys.add(key);
            parentCorroboratedIds.add(childCand.id);
            parentCorroboratedIds.add(parentCand.id);
            verifiedLinks.push({
              relation: 'parent_child',
              fromId: childCand.id,
              fromWikitreeId: childCand.summary.wikitree_id,
              fromRole: child.roleRaw,
              toId: parentCand.id,
              toWikitreeId: parentCand.summary.wikitree_id,
              toRole: parentEntry.person.roleRaw,
            });
          }
        }
      }

      // 2. Spousal corroboration via at most ONE batched `getRelatives` (`getSpouses=1`) call.
      const spousePairs: Array<{ a: ExtractedPerson; b: ExtractedPerson }> = [];
      const seenPairs = new Set<string>();
      for (const entry of searchResults) {
        for (const spouseIdx of entry.person.spouseIdxs) {
          const other = searchMap.get(spouseIdx);
          if (!other || !entry.candidates.length || !other.candidates.length) continue;
          const pairKey =
            entry.person.index < spouseIdx
              ? `${entry.person.index}:${spouseIdx}`
              : `${spouseIdx}:${entry.person.index}`;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);
          spousePairs.push({ a: entry.person, b: other.person });
        }
      }

      const sortPrelim = <T extends { conflictsCount: number; agreesCount: number; id: number }>(
        list: T[],
      ) =>
        [...list].sort((x, y) =>
          compareProfileCandidates(
            {
              conflictsCount: x.conflictsCount,
              corroborated: parentCorroboratedIds.has(x.id),
              agreesCount: x.agreesCount,
              id: x.id,
            },
            {
              conflictsCount: y.conflictsCount,
              corroborated: parentCorroboratedIds.has(y.id),
              agreesCount: y.agreesCount,
              id: y.id,
            },
          ),
        );

      const batchKeySet = new Map<number, string>();
      for (const { a, b } of spousePairs) {
        const candsA = sortPrelim(
          (searchMap.get(a.index)?.candidates ?? []).filter((c) =>
            canExposeTreeLinks(c.raw, withholdLiving),
          ),
        );
        const candsB = sortPrelim(
          (searchMap.get(b.index)?.candidates ?? []).filter((c) =>
            canExposeTreeLinks(c.raw, withholdLiving),
          ),
        );
        if (!candsA.length || !candsB.length) continue;
        // Request the smaller side (top ranked candidates up to 20 keys total) in one batched call.
        const toQuery = candsA.length <= candsB.length ? candsA.slice(0, 5) : candsB.slice(0, 5);
        for (const cand of toQuery) {
          if (batchKeySet.size >= 20) break;
          batchKeySet.set(cand.id, cand.summary.wikitree_id ?? String(cand.id));
        }
      }

      if (batchKeySet.size > 0) {
        try {
          const [batch] = parseWikiTree(
            batchSpousesEnvelopeSchema,
            await wikiRequest(
              'getRelatives',
              {
                keys: [...batchKeySet.values()].join(','),
                fields: profileFields,
                getSpouses: '1',
              },
              deadline,
            ),
          );

          const visibleSpousesByPerson = new Map<
            number,
            Map<number, { marriageDate?: string; marriageLocation?: string }>
          >();

          for (const item of batch.items) {
            const p = item.person;
            if (!p || !isVisible(p, withholdLiving) || !canExposeTreeLinks(p, withholdLiving))
              continue;
            const spouseEntries = Object.entries(p.Spouses ?? {});
            const spouseMap = new Map<
              number,
              { marriageDate?: string; marriageLocation?: string }
            >();
            for (const [rawId, row] of spouseEntries) {
              // Suppress marriages flagged do_not_display.
              if ([1, '1', true].includes(row.do_not_display ?? false)) continue;
              const resolvedId = row.Id ?? (Array.isArray(p.Spouses) ? undefined : Number(rawId));
              const normalizedRow = {
                ...row,
                Id: resolvedId && Number.isSafeInteger(resolvedId) ? resolvedId : undefined,
              };
              if (
                !isVisible(normalizedRow, withholdLiving) ||
                !canExposeTreeLinks(normalizedRow, withholdLiving)
              )
                continue;
              const mDate =
                row.marriage_date && !row.marriage_date.startsWith('0000')
                  ? row.marriage_date
                  : undefined;
              const mPlace = row.marriage_location?.trim() || undefined;
              spouseMap.set(normalizedRow.Id, {
                ...(mDate && { marriageDate: mDate }),
                ...(mPlace && { marriageLocation: mPlace }),
              });
            }
            visibleSpousesByPerson.set(p.Id, spouseMap);
          }

          for (const { a, b } of spousePairs) {
            const candsA = (searchMap.get(a.index)?.candidates ?? []).filter((c) =>
              canExposeTreeLinks(c.raw, withholdLiving),
            );
            const candsB = (searchMap.get(b.index)?.candidates ?? []).filter((c) =>
              canExposeTreeLinks(c.raw, withholdLiving),
            );
            for (const candA of candsA) {
              for (const candB of candsB) {
                const matchAB = visibleSpousesByPerson.get(candA.id)?.get(candB.id);
                const matchBA = visibleSpousesByPerson.get(candB.id)?.get(candA.id);
                const marriage = matchAB ?? matchBA;
                if (!marriage) continue;
                const key =
                  candA.id < candB.id
                    ? `spouse:${candA.id}:${candB.id}`
                    : `spouse:${candB.id}:${candA.id}`;
                if (linkKeys.has(key)) continue;
                linkKeys.add(key);
                verifiedLinks.push({
                  relation: 'spouse',
                  fromId: candA.id,
                  fromWikitreeId: candA.summary.wikitree_id,
                  fromRole: a.roleRaw,
                  toId: candB.id,
                  toWikitreeId: candB.summary.wikitree_id,
                  toRole: b.roleRaw,
                  marriageDate: marriage.marriageDate,
                  marriageLocation: marriage.marriageLocation,
                });
              }
            }
          }
        } catch (error) {
          deadline.throwIfAborted();
          if (error instanceof McpError && error.data?.reason === 'invalid_response') {
            notices.add(
              'Could not verify spousal links on WikiTree due to an unexpected response.',
            );
          } else {
            notices.add('Could not verify spousal links on WikiTree.');
          }
        }
      }
    });
  }

  // Index corroborated link descriptions per numeric WikiTree ID.
  const linksById = indexCorroboratedLinkLabels(verifiedLinks);

  // Build per-person ranked candidates and unmatched entries.
  const matchedPersons: z.infer<typeof matchedPersonSchema>[] = [];
  const unmatchedPersons: z.infer<typeof unmatchedPersonSchema>[] = [];
  const survivingIds = new Set<number>();
  let anyCandidateTruncated = false;

  for (const person of toSearch) {
    const entry = searchMap.get(person.index);
    const displayName =
      person.rawName ?? [person.firstName, person.lastName].filter(Boolean).join(' ');
    if (!entry || entry.candidates.length === 0) {
      unmatchedPersons.push({
        name: displayName,
        role: person.roleRaw,
        ...(person.relationship && { relationship: person.relationship }),
        ...(entry?.retriedWithoutParents && {
          note: 'No visible WikiTree matches with parent filters or after retrying without parents.',
        }),
      });
      continue;
    }

    if (entry.candidates.length > effectiveLimit || entry.hasMore) {
      anyCandidateTruncated = true;
    }

    const evaluated = entry.candidates
      .map((cand) => {
        const corrLinks = linksById.get(cand.id);
        const corroborated = Boolean(corrLinks && corrLinks.length > 0);
        return {
          cand,
          comparison: cand.comparison,
          agreesCount: cand.agreesCount,
          conflictsCount: cand.conflictsCount,
          corroborated,
          corrLinks,
        };
      })
      .sort((a, b) =>
        compareProfileCandidates(
          {
            conflictsCount: a.conflictsCount,
            corroborated: a.corroborated,
            agreesCount: a.agreesCount,
            id: a.cand.id,
          },
          {
            conflictsCount: b.conflictsCount,
            corroborated: b.corroborated,
            agreesCount: b.agreesCount,
            id: b.cand.id,
          },
        ),
      )
      .slice(0, effectiveLimit);

    for (const item of evaluated) survivingIds.add(item.cand.id);

    matchedPersons.push({
      name: displayName,
      role: person.roleRaw,
      ...(person.relationship && { relationship: person.relationship }),
      ...(person.birthDate && { birth_date: person.birthDate.raw }),
      ...(person.age && { age: person.age }),
      candidates: evaluated.map((item) => ({
        id: item.cand.summary.id,
        ...(item.cand.summary.wikitree_id && { wikitree_id: item.cand.summary.wikitree_id }),
        ...(item.cand.summary.name && { name: item.cand.summary.name }),
        ...(item.cand.summary.birth_surname && { birth_surname: item.cand.summary.birth_surname }),
        ...(item.cand.summary.birth_date && { birth_date: item.cand.summary.birth_date }),
        ...(item.cand.summary.death_date && { death_date: item.cand.summary.death_date }),
        ...(item.cand.summary.birth_location && {
          birth_location: item.cand.summary.birth_location,
        }),
        ...(item.cand.summary.death_location && {
          death_location: item.cand.summary.death_location,
        }),
        privacy_limited: item.cand.summary.privacy_limited,
        ...(item.cand.summary.url && { url: item.cand.summary.url }),
        corroborated: item.corroborated,
        ...(item.corrLinks?.length && { corroborated_links: item.corrLinks }),
        agrees_count: item.agreesCount,
        conflicts_count: item.conflictsCount,
        comparison: item.comparison,
      })),
    });
  }

  const visibleVerifiedLinks = verifiedLinks.filter(
    (link) => survivingIds.has(link.fromId) && survivingIds.has(link.toId),
  );
  // Keep per-candidate corroborated_links aligned with surviving family_corroboration links.
  if (visibleVerifiedLinks.length !== verifiedLinks.length) {
    const survivingLinksById = indexCorroboratedLinkLabels(visibleVerifiedLinks);
    for (const person of matchedPersons) {
      for (const cand of person.candidates) {
        const surviving = survivingLinksById.get(cand.id);
        cand.corroborated = Boolean(surviving && surviving.length > 0);
        if (surviving && surviving.length > 0) cand.corroborated_links = surviving;
        else delete cand.corroborated_links;
      }
    }
  }
  const familyCorroboration = buildConnectedFamilies(visibleVerifiedLinks);

  if (withholdLiving) {
    notices.add(
      'Active privacy policy withheld living or unverified WikiTree profiles, private tree links below Privacy 35, and marriages marked do_not_display.',
    );
  }

  return {
    source: parsed.source,
    record_id: parsed.recordId,
    found: true,
    record: {
      ...(parsed.eventType && { type: parsed.eventType }),
      ...(parsed.eventDate && { date: parsed.eventDate.raw }),
      ...(parsed.eventPlace && { place: parsed.eventPlace }),
      ...(parsed.institution && { institution: parsed.institution }),
      ...(parsed.url && { url: parsed.url }),
      ...(parsed.scanUrl && { scan_url: parsed.scanUrl }),
    },
    ordering: profileCandidatesOrdering,
    truncated: anyCandidateTruncated || deferred.length > 0,
    persons: matchedPersons,
    ...(unmatchedPersons.length > 0 && { unmatched: unmatchedPersons }),
    ...(skipped.length > 0 && { skipped_persons: skipped }),
    ...(deferred.length > 0 && { deferred_persons: deferred }),
    ...(familyCorroboration.length > 0 && { family_corroboration: familyCorroboration }),
    ...(notices.size > 0 && { notices: [...notices] }),
  };
}
