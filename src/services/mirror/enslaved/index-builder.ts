/**
 * @fileoverview Low-RAM Pass 1 Wikibase index builder, schema/license validator, and privacy resolver.
 * @module services/mirror/enslaved/index-builder
 */
import type { GenealogyDate } from '../../genealogy/records.js';
import { SourceIdentityError } from '../download.js';
import {
  activeStatements,
  entityLabel,
  formatQid,
  parseQid,
  qualifierItemIds,
  snakDate,
  snakItemId,
  snakQuantity,
  snakString,
  statementReferenceIds,
  type WikibaseEntity,
} from './wikibase-stream.js';

/** Core Wikibase property identities verified on every build (fail closed on drift). */
const expectedProperties: ReadonlyArray<readonly [id: string, datatype: string, label: string]> = [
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

/** Core Wikibase item identities verified on every build (fail closed on drift). */
const expectedItems: ReadonlyArray<readonly [id: string, label: string]> = [
  ['Q410', 'Person'],
  ['Q238', 'Event'],
  ['Q301', 'Place'],
  ['Q67', 'Entity with Provenance'],
  ['Q78', 'CC BY 4.0'],
];

export const PERSON_CLASS_ID = 410;
export const EVENT_CLASS_ID = 238;
export const PLACE_CLASS_ID = 301;
export const PROVENANCE_CLASS_ID = 67;
export const PROJECT_CLASS_ID = 172;
export const AGE_RECORD_CLASS_ID = 424;
export const LICENSE_CLASS_ID = 433;
export const CC_BY_4_LICENSE_ID = 78;
export const BIRTH_EVENT_TYPE_ID = 147;
export const DEATH_EVENT_TYPE_ID = 148;
export const SLAVEVOYAGES_PROJECT_ID = 9866;

const permissiveLicensePattern =
  /^(?:cc\s*by(?:\s*4\.0)?|creative\s+commons\s+attribution\s+4\.0(?:\s+international)?|cc0(?:\s*1\.0)?|public\s*domain(?:\s*mark)?(?:\s*1\.0)?)$/iu;

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

/** Chunked UTF-8 byte arena + sorted `Int32Array` lookup (~20–30 MB for 731k strings, zero temp disk). */
class CompactQidStringTable {
  private readonly chunks: Buffer[] = [];
  private active = Buffer.allocUnsafe(1024 * 1024);
  private activeOffset = 0;

  private ids: number[] = [];
  private chunkIndices: number[] = [];
  private byteOffsets: number[] = [];
  private byteLengths: number[] = [];

  private sortedIds = new Int32Array(0);
  private sortedChunk = new Int32Array(0);
  private sortedOffset = new Int32Array(0);
  private sortedLength = new Int32Array(0);
  private finalized = false;

  add(qid: number, value: string): void {
    const byteLen = Buffer.byteLength(value, 'utf8');
    if (byteLen === 0) return;
    if (byteLen > this.active.length - this.activeOffset) {
      if (this.activeOffset > 0) {
        this.chunks.push(this.active.subarray(0, this.activeOffset));
      }
      const nextCap = Math.max(1024 * 1024, byteLen);
      this.active = Buffer.allocUnsafe(nextCap);
      this.activeOffset = 0;
    }
    const chunkIndex = this.chunks.length;
    const offset = this.activeOffset;
    this.active.write(value, offset, byteLen, 'utf8');
    this.activeOffset += byteLen;

    this.ids.push(qid);
    this.chunkIndices.push(chunkIndex);
    this.byteOffsets.push(offset);
    this.byteLengths.push(byteLen);
  }

  finalize(): void {
    if (this.activeOffset > 0) {
      this.chunks.push(this.active.subarray(0, this.activeOffset));
      this.active = Buffer.alloc(0);
      this.activeOffset = 0;
    }
    const count = this.ids.length;
    const order = new Int32Array(count);
    for (let i = 0; i < count; i++) order[i] = i;
    const ids = this.ids;
    order.sort((a, b) => (ids[a] ?? 0) - (ids[b] ?? 0));

    this.sortedIds = new Int32Array(count);
    this.sortedChunk = new Int32Array(count);
    this.sortedOffset = new Int32Array(count);
    this.sortedLength = new Int32Array(count);
    for (let i = 0; i < count; i++) {
      const idx = order[i] ?? 0;
      this.sortedIds[i] = ids[idx] ?? 0;
      this.sortedChunk[i] = this.chunkIndices[idx] ?? 0;
      this.sortedOffset[i] = this.byteOffsets[idx] ?? 0;
      this.sortedLength[i] = this.byteLengths[idx] ?? 0;
    }
    this.ids = [];
    this.chunkIndices = [];
    this.byteOffsets = [];
    this.byteLengths = [];
    this.finalized = true;
  }

  get(qid: number): string | undefined {
    if (!this.finalized) this.finalize();
    let lo = 0;
    let hi = this.sortedIds.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const cur = this.sortedIds[mid] ?? 0;
      if (cur === qid) {
        const chunk = this.chunks[this.sortedChunk[mid] ?? 0];
        if (!chunk) return undefined;
        const offset = this.sortedOffset[mid] ?? 0;
        const length = this.sortedLength[mid] ?? 0;
        return chunk.toString('utf8', offset, offset + length);
      }
      if (cur < qid) lo = mid + 1;
      else hi = mid - 1;
    }
    return undefined;
  }
}

export interface PlaceInfo {
  countryCodes: string[];
  label: string;
  parentIds: number[];
}

export interface ProvenanceInfo {
  archiveLocation?: string | undefined;
  externalUrl?: string | undefined;
  label: string;
  licenseIds: number[];
  projectIds: number[];
}

export interface ProjectInfo {
  dois: string[];
  endYear?: number | undefined;
  label: string;
  startYear?: number | undefined;
}

export interface AgeRecordInfo {
  categoryId?: number | undefined;
  label: string;
  years?: number | undefined;
}

export interface EventRecord {
  date?: GenealogyDate | undefined;
  description?: string | undefined;
  endsAt?: GenealogyDate | undefined;
  label?: string | undefined;
  occursAfter?: GenealogyDate | undefined;
  occursBefore?: GenealogyDate | undefined;
  placeIds: number[];
  qid: number;
  typeIds: number[];
}

interface PersonPrivacyRecord {
  ageLinks: Array<{ ageQid: number; eventQid?: number | undefined }>;
  eventQids: number[];
  qid: number;
  sourceQids: number[];
}

/** Compact JSON payload packed into `CompactQidStringTable` for Events (drops `P29` completely). */
interface PackedEventPayload {
  d?: GenealogyDate | undefined;
  desc?: string | undefined;
  e?: GenealogyDate | undefined;
  l?: string | undefined;
  oa?: GenealogyDate | undefined;
  ob?: GenealogyDate | undefined;
  p?: number[] | undefined;
  t?: number[] | undefined;
}

/** Resolved place hierarchy string and searchable tokens for one Place QID. */
export interface ResolvedPlace {
  countryCodes: string[];
  display: string;
  searchTerms: string[];
}

/** Finalized Pass 1 lookup index ready for Pass 2 Person projection. */
export interface EnslavedPass1Index {
  readonly entityCount: number;
  getAgeRecord(qid: number): AgeRecordInfo | undefined;
  getEvent(qid: number): EventRecord | undefined;
  getLabel(qid: number): string | undefined;
  getPersonName(qid: number): string | undefined;
  getPlace(qid: number): PlaceInfo | undefined;
  getProject(qid: number): ProjectInfo | undefined;
  getProvenance(qid: number): ProvenanceInfo | undefined;
  isKeptPerson(qid: number): boolean;
  isSlaveVoyagesProject(qid: number): boolean;
  isWithheldPerson(qid: number): boolean;
  readonly personCount: number;
  resolvePlace(qid: number): ResolvedPlace | undefined;
  readonly withheldCount: number;
}

function classIds(entity: WikibaseEntity): number[] {
  const out: number[] = [];
  for (const stmt of activeStatements(entity, 'P1')) {
    const id = snakItemId(stmt.mainsnak);
    if (id !== undefined) out.push(id);
  }
  return out;
}

function firstDate(
  entity: WikibaseEntity,
  property: string,
  status?: string,
): GenealogyDate | undefined {
  for (const stmt of activeStatements(entity, property)) {
    const parsed = snakDate(stmt.mainsnak, status);
    if (parsed) return parsed;
  }
  return undefined;
}

function maxClaimYear(entity: WikibaseEntity, property: string): number | undefined {
  let max: number | undefined;
  for (const stmt of activeStatements(entity, property)) {
    const year = snakDate(stmt.mainsnak)?.year;
    if (year !== undefined && (max === undefined || year > max)) max = year;
  }
  return max;
}

function minClaimYear(entity: WikibaseEntity, property: string): number | undefined {
  let min: number | undefined;
  for (const stmt of activeStatements(entity, property)) {
    const year = snakDate(stmt.mainsnak)?.year;
    if (year !== undefined && (min === undefined || year < min)) min = year;
  }
  return min;
}

function personDisplayName(entity: WikibaseEntity): string {
  for (const stmt of activeStatements(entity, 'P20')) {
    const name = snakString(stmt.mainsnak);
    if (name) return name;
  }
  const label = entityLabel(entity);
  if (label) return label;
  const first = activeStatements(entity, 'P73')
    .map((s) => snakString(s.mainsnak))
    .find(Boolean);
  const last = activeStatements(entity, 'P72')
    .map((s) => snakString(s.mainsnak))
    .find(Boolean);
  return [first, last].filter(Boolean).join(' ');
}

/** Collect all event QIDs, provenance QIDs, and age links from a Person entity during Pass 1. */
function collectPersonLinks(entity: WikibaseEntity, qid: number): PersonPrivacyRecord {
  const eventSet = new Set<number>();
  const sourceSet = new Set<number>();
  const ageLinks: Array<{ ageQid: number; eventQid?: number | undefined }> = [];
  const claims = entity.claims;
  if (claims) {
    for (const [prop, stmts] of Object.entries(claims)) {
      if (!stmts) continue;
      for (const stmt of stmts) {
        if (stmt.rank === 'deprecated') continue;
        for (const srcId of statementReferenceIds(stmt)) sourceSet.add(srcId);
        for (const evProp of ['P18', 'P19', 'P34'] as const) {
          for (const evId of qualifierItemIds(stmt, evProp)) eventSet.add(evId);
        }
        if (prop === 'P42') {
          const ageQid = snakItemId(stmt.mainsnak);
          if (ageQid !== undefined) {
            const evIds = qualifierItemIds(stmt, 'P18');
            if (evIds.length === 0) {
              ageLinks.push({ ageQid });
            } else {
              for (const eventQid of evIds) ageLinks.push({ ageQid, eventQid });
            }
          }
        }
      }
    }
  }
  return {
    qid,
    eventQids: [...eventSet],
    sourceQids: [...sourceSet],
    ageLinks,
  };
}

/** Stateful Pass 1 accumulator for an Enslaved.org Wikibase dump. */
export class EnslavedPass1Builder {
  private readonly cutoff: number | undefined;
  private readonly seenProperties = new Map<string, { datatype: string; label: string }>();
  private readonly seenItems = new Map<string, string>();

  private readonly labels = new Map<number, string>();
  private readonly places = new Map<number, PlaceInfo>();
  private readonly provenances = new Map<number, ProvenanceInfo>();
  private readonly projects = new Map<number, ProjectInfo>();
  private readonly ageRecords = new Map<number, AgeRecordInfo>();
  private readonly licenses = new Map<number, string>();

  private readonly personNames = new CompactQidStringTable();
  private readonly events = new CompactQidStringTable();
  private readonly personIds = new Set<number>();
  private readonly personReferencedProvenances = new Set<number>();
  private readonly personPrivacy: PersonPrivacyRecord[] = [];

  private entityCount = 0;

  constructor(cutoff: number | undefined) {
    this.cutoff = cutoff;
  }

  /** Ingest one Wikibase entity during Pass 1, immediately discarding `P29` and `P25`. */
  ingest(entity: WikibaseEntity): void {
    this.entityCount++;
    const label = entityLabel(entity);

    if (entity.type === 'property') {
      this.seenProperties.set(entity.id, {
        datatype: entity.datatype ?? '',
        label,
      });
      return;
    }

    const qid = parseQid(entity.id);
    if (qid === undefined) return;

    if (
      qid === PERSON_CLASS_ID ||
      qid === EVENT_CLASS_ID ||
      qid === PLACE_CLASS_ID ||
      qid === PROVENANCE_CLASS_ID ||
      qid === CC_BY_4_LICENSE_ID
    ) {
      this.seenItems.set(entity.id, label);
    }

    const classes = classIds(entity);
    const isPerson = classes.includes(PERSON_CLASS_ID);
    const isEvent = classes.includes(EVENT_CLASS_ID);

    if (isPerson) {
      this.personIds.add(qid);
      const name = personDisplayName(entity);
      if (name) this.personNames.add(qid, name);

      const links = collectPersonLinks(entity, qid);
      for (const srcId of links.sourceQids) this.personReferencedProvenances.add(srcId);
      if (this.cutoff !== undefined) {
        this.personPrivacy.push(links);
      }
      return;
    }

    if (isEvent) {
      // Discard P29 (providesParticipantRole) immediately; Q1322/Q10152 hold >180 KB in P29.
      const typeIds: number[] = [];
      for (const stmt of activeStatements(entity, 'P30')) {
        const id = snakItemId(stmt.mainsnak);
        if (id !== undefined) typeIds.push(id);
      }
      const placeIds: number[] = [];
      for (const stmt of activeStatements(entity, 'P27')) {
        const id = snakItemId(stmt.mainsnak);
        if (id !== undefined && !placeIds.includes(id)) placeIds.push(id);
      }
      const eventLabel =
        activeStatements(entity, 'P20')
          .map((s) => snakString(s.mainsnak))
          .find(Boolean) ??
        (label || undefined);
      const description = activeStatements(entity, 'P66')
        .map((s) => snakString(s.mainsnak))
        .find(Boolean);
      const date = firstDate(entity, 'P28');
      const occursAfter = firstDate(entity, 'P52', 'after');
      const endsAt = firstDate(entity, 'P63', 'end');
      const occursBefore = firstDate(entity, 'P69', 'before');
      const payload: PackedEventPayload = {
        ...(eventLabel && { l: eventLabel }),
        ...(typeIds.length > 0 && { t: typeIds }),
        ...(placeIds.length > 0 && { p: placeIds }),
        ...(date && { d: date }),
        ...(occursAfter && { oa: occursAfter }),
        ...(endsAt && { e: endsAt }),
        ...(occursBefore && { ob: occursBefore }),
        ...(description && { desc: description }),
      };
      this.events.add(qid, JSON.stringify(payload));
      return;
    }

    if (label) this.labels.set(qid, label);

    if (classes.includes(PLACE_CLASS_ID)) {
      const parentIds: number[] = [];
      for (const stmt of activeStatements(entity, 'P7')) {
        const id = snakItemId(stmt.mainsnak);
        if (id !== undefined && id !== qid && !parentIds.includes(id)) parentIds.push(id);
      }
      const countryCodes: string[] = [];
      for (const stmt of activeStatements(entity, 'P9')) {
        const code = snakString(stmt.mainsnak)?.toUpperCase();
        if (code && !countryCodes.includes(code)) countryCodes.push(code);
      }
      const placeLabel =
        activeStatements(entity, 'P20')
          .map((s) => snakString(s.mainsnak))
          .find(Boolean) ?? label;
      if (placeLabel || parentIds.length > 0 || countryCodes.length > 0) {
        this.places.set(qid, { label: placeLabel, parentIds, countryCodes });
      }
    }

    if (classes.includes(PROVENANCE_CLASS_ID)) {
      // Discard P25 (reportsOn) immediately; provenance items hold thousands of back-references.
      const licenseIds: number[] = [];
      for (const stmt of activeStatements(entity, 'P15')) {
        const id = snakItemId(stmt.mainsnak);
        if (id !== undefined && !licenseIds.includes(id)) licenseIds.push(id);
      }
      const projectIds: number[] = [];
      for (const stmt of activeStatements(entity, 'P16')) {
        const id = snakItemId(stmt.mainsnak);
        if (id !== undefined && !projectIds.includes(id)) projectIds.push(id);
      }
      const externalUrl = activeStatements(entity, 'P21')
        .map((s) => snakString(s.mainsnak))
        .find(Boolean);
      const archiveLocation = activeStatements(entity, 'P26')
        .map((s) => snakString(s.mainsnak))
        .find(Boolean);
      const provLabel =
        activeStatements(entity, 'P20')
          .map((s) => snakString(s.mainsnak))
          .find(Boolean) ?? label;
      this.provenances.set(qid, {
        label: provLabel,
        licenseIds,
        projectIds,
        ...(externalUrl && { externalUrl }),
        ...(archiveLocation && { archiveLocation }),
      });
    }

    if (classes.includes(PROJECT_CLASS_ID)) {
      const dois: string[] = [];
      for (const stmt of activeStatements(entity, 'P83')) {
        const urls = stmt.qualifiers?.P12;
        if (!urls) continue;
        for (const snak of urls) {
          const url = snakString(snak);
          if (url && !dois.includes(url)) dois.push(url);
        }
      }
      for (const stmt of activeStatements(entity, 'P12')) {
        const url = snakString(stmt.mainsnak);
        if (url && !dois.includes(url)) dois.push(url);
      }
      const projectLabel =
        activeStatements(entity, 'P20')
          .map((s) => snakString(s.mainsnak))
          .find(Boolean) ?? label;
      this.projects.set(qid, {
        label: projectLabel,
        startYear: minClaimYear(entity, 'P82'),
        endYear: maxClaimYear(entity, 'P63'),
        dois,
      });
    }

    if (classes.includes(AGE_RECORD_CLASS_ID)) {
      const years = activeStatements(entity, 'P3')
        .map((s) => snakQuantity(s.mainsnak))
        .find((n) => n !== undefined);
      const categoryId = activeStatements(entity, 'P4')
        .map((s) => snakItemId(s.mainsnak))
        .find((id) => id !== undefined);
      this.ageRecords.set(qid, {
        label,
        ...(years !== undefined && { years }),
        ...(categoryId !== undefined && { categoryId }),
      });
    }

    if (classes.includes(LICENSE_CLASS_ID) || qid === CC_BY_4_LICENSE_ID) {
      this.licenses.set(qid, label);
    }
  }

  /** Validate core schema IDs, enforce `P15` licensing, and compute privacy withholding before Pass 2. */
  finalize(fileName: string): EnslavedPass1Index {
    this.validateCoreSchema(fileName);
    this.validateLicenses(fileName);

    this.personNames.finalize();
    this.events.finalize();

    const getEvent = (qid: number): EventRecord | undefined => {
      const raw = this.events.get(qid);
      if (!raw) return undefined;
      const parsed = JSON.parse(raw) as PackedEventPayload;
      return {
        qid,
        ...(parsed.l && { label: parsed.l }),
        typeIds: parsed.t ?? [],
        placeIds: parsed.p ?? [],
        ...(parsed.d && { date: parsed.d }),
        ...(parsed.oa && { occursAfter: parsed.oa }),
        ...(parsed.e && { endsAt: parsed.e }),
        ...(parsed.ob && { occursBefore: parsed.ob }),
        ...(parsed.desc && { description: parsed.desc }),
      };
    };

    const withheld = this.computeWithheldPersons(getEvent);
    const placeCache = new Map<number, ResolvedPlace>();

    const resolvePlace = (qid: number): ResolvedPlace | undefined => {
      const cached = placeCache.get(qid);
      if (cached) return cached;
      const visited = new Set<number>();
      const names: string[] = [];
      const codes: string[] = [];
      const walk = (id: number) => {
        if (visited.has(id)) return;
        visited.add(id);
        const info = this.places.get(id);
        const name = info?.label || this.labels.get(id) || '';
        if (name && !names.includes(name)) names.push(name);
        if (info) {
          for (const code of info.countryCodes) {
            if (!codes.includes(code)) codes.push(code);
          }
          for (const parentId of info.parentIds) walk(parentId);
        }
      };
      walk(qid);
      if (names.length === 0 && codes.length === 0) return undefined;
      const searchTerms = [...names];
      for (const code of codes) {
        searchTerms.push(code);
        try {
          const regionName = regionNames.of(code);
          if (regionName && !searchTerms.includes(regionName)) searchTerms.push(regionName);
        } catch {
          // Ignore non-ISO codes recorded in P9.
        }
      }
      const resolved: ResolvedPlace = {
        display: names.join(', '),
        countryCodes: codes,
        searchTerms,
      };
      placeCache.set(qid, resolved);
      return resolved;
    };

    const isSlaveVoyagesProject = (qid: number): boolean => {
      if (qid === SLAVEVOYAGES_PROJECT_ID) return true;
      const label = this.projects.get(qid)?.label ?? this.labels.get(qid);
      return label !== undefined && /^slave\s*voyages$/iu.test(label.trim());
    };

    const personNames = this.personNames;
    const personIds = this.personIds;
    const labels = this.labels;
    const places = this.places;
    const provenances = this.provenances;
    const projects = this.projects;
    const ageRecords = this.ageRecords;
    const entityCount = this.entityCount;

    return {
      entityCount,
      personCount: personIds.size,
      withheldCount: withheld.size,
      isWithheldPerson: (qid) => withheld.has(qid),
      isKeptPerson: (qid) => personIds.has(qid) && !withheld.has(qid),
      // Scrubbed at lookup time so withheld names can never leak into a relative's link list.
      getPersonName: (qid) => (withheld.has(qid) ? undefined : personNames.get(qid)),
      getEvent,
      getPlace: (qid) => places.get(qid),
      getProvenance: (qid) => provenances.get(qid),
      getProject: (qid) => projects.get(qid),
      getAgeRecord: (qid) => ageRecords.get(qid),
      getLabel: (qid) => labels.get(qid),
      resolvePlace,
      isSlaveVoyagesProject,
    };
  }

  private validateCoreSchema(fileName: string): void {
    for (const [id, datatype, expectedLabel] of expectedProperties) {
      const actual = this.seenProperties.get(id);
      if (
        !actual ||
        actual.datatype !== datatype ||
        actual.label.toLowerCase() !== expectedLabel.toLowerCase()
      ) {
        throw new SourceIdentityError(
          `Enslaved.org core property ${id} drifted or is missing in ${fileName}.`,
        );
      }
    }
    for (const [id, expectedLabel] of expectedItems) {
      const actualLabel = this.seenItems.get(id);
      if (!actualLabel || actualLabel.toLowerCase() !== expectedLabel.toLowerCase()) {
        throw new SourceIdentityError(
          `Enslaved.org core item ${id} drifted or is missing in ${fileName}.`,
        );
      }
    }
  }

  private isAdmissibleLicense(licenseQid: number): boolean {
    if (licenseQid === CC_BY_4_LICENSE_ID) return true;
    const label = this.licenses.get(licenseQid) ?? this.labels.get(licenseQid);
    return label !== undefined && permissiveLicensePattern.test(label.trim());
  }

  private validateLicenses(fileName: string): void {
    for (const [qid, prov] of this.provenances) {
      for (const licId of prov.licenseIds) {
        if (!this.isAdmissibleLicense(licId)) {
          throw new SourceIdentityError(
            `Enslaved.org provenance ${formatQid(qid)} carries non-permissive license ${formatQid(licId)} in ${fileName}.`,
          );
        }
      }
    }
    for (const srcId of this.personReferencedProvenances) {
      const prov = this.provenances.get(srcId);
      if (!prov) continue;
      if (prov.licenseIds.length === 0) {
        throw new SourceIdentityError(
          `Enslaved.org provenance ${formatQid(srcId)} referenced by a person has no P15 license in ${fileName}.`,
        );
      }
    }
  }

  private isDeathEventType(typeId: number): boolean {
    if (typeId === DEATH_EVENT_TYPE_ID) return true;
    const label = this.labels.get(typeId);
    return label !== undefined && /^(?:death|burial)$/iu.test(label.trim());
  }

  private isBirthEventType(typeId: number): boolean {
    if (typeId === BIRTH_EVENT_TYPE_ID) return true;
    const label = this.labels.get(typeId);
    return label !== undefined && /^(?:birth|baptism)$/iu.test(label.trim());
  }

  private projectEndsBeforeCutoff(projectId: number, cutoff: number): boolean {
    const project = this.projects.get(projectId);
    if (!project) return false;
    if (project.endYear !== undefined) return project.endYear < cutoff;
    // Mortality in the South transcribes 1850 US Census mortality schedules (start=1850, end unset).
    if (
      /^mortality in the south$/iu.test(project.label.trim()) &&
      project.startYear !== undefined &&
      project.startYear < cutoff
    ) {
      return true;
    }
    return false;
  }

  private computeWithheldPersons(getEvent: (qid: number) => EventRecord | undefined): Set<number> {
    const withheld = new Set<number>();
    const cutoff = this.cutoff;
    if (cutoff === undefined) return withheld;

    for (const person of this.personPrivacy) {
      let hasDeath = false;
      let hasPreCutoffBirth = false;
      let hasUpperBoundedDate = false;
      let hasUnboundedAfterEvent = false;
      let hasPostCutoffEvent = false;
      let maxUpperEventYear: number | undefined;
      const eventUpperMaxYears = new Map<number, number>();

      for (const evQid of person.eventQids) {
        const ev = getEvent(evQid);
        if (!ev) continue;
        const upperYears = [ev.date?.year, ev.endsAt?.year, ev.occursBefore?.year].filter(
          (y): y is number => y !== undefined,
        );
        const years =
          ev.occursAfter?.year !== undefined ? [...upperYears, ev.occursAfter.year] : upperYears;

        if (ev.typeIds.some((t) => this.isDeathEventType(t))) {
          hasDeath = true;
        }
        // occursAfter (P52) is a lower bound and never proves a birth occurred before cutoff.
        if (
          ev.typeIds.some((t) => this.isBirthEventType(t)) &&
          upperYears.length > 0 &&
          Math.max(...years) < cutoff
        ) {
          hasPreCutoffBirth = true;
        }
        if (years.length > 0) {
          if (upperYears.length > 0) {
            hasUpperBoundedDate = true;
            const evMax = Math.max(...years);
            eventUpperMaxYears.set(evQid, evMax);
            if (maxUpperEventYear === undefined || evMax > maxUpperEventYear) {
              maxUpperEventYear = evMax;
            }
          } else {
            hasUnboundedAfterEvent = true;
          }
          if (years.some((y) => y >= cutoff)) hasPostCutoffEvent = true;
        }
      }

      let provesPreCutoffBirth = false;
      if (!hasDeath && !hasPreCutoffBirth && person.ageLinks.length > 0) {
        for (const { ageQid, eventQid } of person.ageLinks) {
          const age = this.ageRecords.get(ageQid)?.years;
          if (age === undefined || age < 0 || !Number.isFinite(age)) continue;
          const refYear =
            eventQid !== undefined
              ? eventUpperMaxYears.get(eventQid)
              : hasUnboundedAfterEvent
                ? undefined
                : maxUpperEventYear;
          if (refYear !== undefined && refYear - Math.floor(age) < cutoff) {
            provesPreCutoffBirth = true;
            break;
          }
        }
      }

      if (hasDeath || hasPreCutoffBirth || provesPreCutoffBirth) continue;
      if (hasPostCutoffEvent) {
        withheld.add(person.qid);
        continue;
      }
      if (!hasUpperBoundedDate) {
        const projectIds = new Set<number>();
        for (const srcId of person.sourceQids) {
          const prov = this.provenances.get(srcId);
          if (!prov) continue;
          for (const projId of prov.projectIds) projectIds.add(projId);
        }
        if (
          projectIds.size === 0 ||
          ![...projectIds].every((projId) => this.projectEndsBeforeCutoff(projId, cutoff))
        ) {
          withheld.add(person.qid);
        }
      }
    }
    this.personPrivacy.length = 0;
    return withheld;
  }
}
