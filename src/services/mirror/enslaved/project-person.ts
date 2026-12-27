/**
 * @fileoverview Project Enslaved.org Wikibase Person items into searchable genealogy records.
 * @module services/mirror/enslaved/project-person
 */
import type { GenealogyDate, GenealogyRecord } from '../../genealogy/records.js';
import { nameTokens, surnameIndex } from '../name-tokens.js';
import type { ProjectedRow } from '../project-row.js';
import { dated, present, wordsIndex } from '../row-reader.js';
import {
  BIRTH_EVENT_TYPE_ID,
  type EnslavedPass1Index,
  type EventRecord,
  PERSON_CLASS_ID,
} from './index-builder.js';
import {
  activeStatements,
  entityLabel,
  formatQid,
  parseQid,
  qualifierItemIds,
  snakItemId,
  snakString,
  statementReferenceIds,
  type WikibaseEntity,
} from './wikibase-stream.js';

export const ENSLAVED_PERSON_URL_BASE = 'https://enslaved.org/record/person/';

/** Known Enslaved.org Q463 inter-agent relationship vocabulary labels. */
const knownRelationLabels = new Map<number, string>([
  [109, 'enslaved person'],
  [112, 'enslaver or owner'],
  [218, 'employer'],
  [220, 'employee'],
  [253, 'spouse'],
  [421, 'godparent'],
  [456, 'child'],
  [458, 'parent'],
  [466, 'sibling'],
  [469, 'grandparent'],
  [470, 'grandchild'],
  [474, 'godchild'],
]);

/** Direct inter-agent relationship properties defined in the Enslaved.org schema. */
const directRelationProperties: ReadonlyArray<readonly [property: string, relation: string]> = [
  ['P43', 'parent'],
  ['P38', 'child'],
  ['P37', 'spouse'],
  ['P44', 'sibling'],
  ['P48', 'enslaver or owner'],
  ['P41', 'enslaved person'],
  ['P67', 'godparent'],
  ['P68', 'godchild'],
];

const surnameParticles = new Set([
  'da',
  'de',
  'del',
  'della',
  'des',
  'di',
  'dos',
  'du',
  'la',
  'le',
  'les',
  'mac',
  'mc',
  'o',
  'st',
  'van',
  'von',
]);

function addUnique(target: string[], value: string | undefined): void {
  if (!value) return;
  const trimmed = value.trim();
  if (trimmed && !target.includes(trimmed)) target.push(trimmed);
}

/**
 * Split a full name into searchable given-name and surname tokens. Single-word names are indexed
 * in BOTH `first_name` and `last_name` so either name filter finds mononymous individuals.
 */
function indexFullName(name: string, firstTokens: Set<string>, lastTokens: Set<string>): void {
  const comma = name.indexOf(',');
  if (comma > 0 && name.indexOf(',', comma + 1) === -1) {
    const surnamePart = name.slice(0, comma).trim();
    const givenPart = name.slice(comma + 1).trim();
    if (surnamePart && givenPart) {
      for (const t of nameTokens(givenPart)) firstTokens.add(t);
      for (const t of surnameIndex(surnamePart).split(' ')) if (t) lastTokens.add(t);
      return;
    }
  }
  const rawWords = name.trim().split(/\s+/u).filter(Boolean);
  if (rawWords.length === 0) return;
  if (rawWords.length === 1) {
    const [only] = rawWords;
    if (only) {
      for (const t of surnameIndex(only).split(' ')) {
        if (t) {
          firstTokens.add(t);
          lastTokens.add(t);
        }
      }
    }
    return;
  }
  const givenPart = rawWords.slice(0, -1).join(' ');
  for (const t of nameTokens(givenPart)) firstTokens.add(t);
  const lastWord = rawWords[rawWords.length - 1] ?? '';
  for (const t of surnameIndex(lastWord).split(' ')) if (t) lastTokens.add(t);
  // If the preceding word is a surname particle (e.g. "de la Croix", "Van Buren"), index joined too.
  let particleStart = rawWords.length - 1;
  while (
    particleStart > 1 &&
    surnameParticles.has((rawWords[particleStart - 1] ?? '').toLowerCase().replace(/[^a-z]/gu, ''))
  ) {
    particleStart--;
  }
  if (particleStart < rawWords.length - 1) {
    const compound = rawWords.slice(particleStart).join(' ');
    for (const t of surnameIndex(compound).split(' ')) if (t) lastTokens.add(t);
  }
}

function primaryEventDate(ev: EventRecord): GenealogyDate | undefined {
  return ev.date ?? ev.occursAfter ?? ev.occursBefore ?? ev.endsAt;
}

function isBirthEvent(ev: EventRecord, index: EnslavedPass1Index): boolean {
  return ev.typeIds.some((id) => {
    if (id === BIRTH_EVENT_TYPE_ID) return true;
    const label = index.getLabel(id);
    return label !== undefined && /^(?:birth|baptism)$/iu.test(label.trim());
  });
}

function resolveRelationLabel(relTypeId: number, index: EnslavedPass1Index): string {
  const known = knownRelationLabels.get(relTypeId);
  if (known) return known;
  const label = index.getLabel(relTypeId)?.trim();
  return label ? label.toLowerCase() : 'related person';
}

/** Check whether a Wikibase entity is an instance of `Q410` (`Person`). */
export function isPersonEntity(entity: WikibaseEntity): boolean {
  if (entity.type !== 'item') return false;
  return activeStatements(entity, 'P1').some(
    (stmt) => snakItemId(stmt.mainsnak) === PERSON_CLASS_ID,
  );
}

/**
 * Project one Enslaved.org Person entity into a `ProjectedRow` using the finalized Pass 1 index.
 * Returns `undefined` when the person is withheld under privacy rules or carries no searchable name.
 */
export function projectEnslavedPerson(
  entity: WikibaseEntity,
  index: EnslavedPass1Index,
): ProjectedRow | undefined {
  const qid = parseQid(entity.id);
  if (qid === undefined || !index.isKeptPerson(qid)) return undefined;

  const p20Names: string[] = [];
  for (const stmt of activeStatements(entity, 'P20'))
    addUnique(p20Names, snakString(stmt.mainsnak));
  const label = entityLabel(entity);
  const firstNames: string[] = [];
  for (const stmt of activeStatements(entity, 'P73'))
    addUnique(firstNames, snakString(stmt.mainsnak));
  const surnames: string[] = [];
  for (const stmt of activeStatements(entity, 'P72'))
    addUnique(surnames, snakString(stmt.mainsnak));
  const alternateNames: string[] = [];
  for (const stmt of activeStatements(entity, 'P71'))
    addUnique(alternateNames, snakString(stmt.mainsnak));

  const primaryName =
    p20Names[0] || label || [firstNames[0], surnames[0]].filter(Boolean).join(' ').trim();
  if (!primaryName) return undefined;

  for (const extra of p20Names.slice(1)) {
    if (extra !== primaryName) addUnique(alternateNames, extra);
  }
  if (label && label !== primaryName) addUnique(alternateNames, label);

  const firstTokens = new Set<string>();
  const lastTokens = new Set<string>();

  if (firstNames.length > 0 || surnames.length > 0) {
    for (const fn of firstNames) {
      for (const t of nameTokens(fn)) firstTokens.add(t);
    }
    for (const sn of surnames) {
      for (const t of surnameIndex(sn).split(' ')) if (t) lastTokens.add(t);
    }
    // Single-word explicit names without the opposite part still answer both filters.
    if (firstNames.length > 0 && surnames.length === 0 && nameTokens(primaryName).length === 1) {
      for (const t of firstTokens) lastTokens.add(t);
    } else if (
      surnames.length > 0 &&
      firstNames.length === 0 &&
      nameTokens(primaryName).length === 1
    ) {
      for (const t of lastTokens) firstTokens.add(t);
    }
  } else {
    indexFullName(primaryName, firstTokens, lastTokens);
  }
  for (const alt of alternateNames) {
    indexFullName(alt, firstTokens, lastTokens);
  }
  if (firstTokens.size === 0 && lastTokens.size === 0) return undefined;

  // Collect referenced events and provenance sources across all active statements.
  const eventIds = new Set<number>();
  const provenanceIds = new Set<number>();
  if (entity.claims) {
    for (const stmts of Object.values(entity.claims)) {
      if (!stmts) continue;
      for (const stmt of stmts) {
        if (stmt.rank === 'deprecated') continue;
        for (const srcId of statementReferenceIds(stmt)) provenanceIds.add(srcId);
        for (const evProp of ['P18', 'P19', 'P34'] as const) {
          for (const evId of qualifierItemIds(stmt, evProp)) eventIds.add(evId);
        }
      }
    }
  }

  // Sex (P31), status (P33), roles (P17 + P24), occupation (P22), race/color (P32).
  const sexes: string[] = [];
  for (const stmt of activeStatements(entity, 'P31')) {
    const id = snakItemId(stmt.mainsnak);
    if (id !== undefined) addUnique(sexes, index.getLabel(id));
  }

  const statuses: string[] = [];
  for (const stmt of activeStatements(entity, 'P33')) {
    const id = snakItemId(stmt.mainsnak);
    if (id !== undefined) addUnique(statuses, index.getLabel(id));
  }

  const roles: string[] = [];
  for (const stmt of activeStatements(entity, 'P17')) {
    const id = snakItemId(stmt.mainsnak);
    if (id !== undefined) addUnique(roles, index.getLabel(id));
  }
  for (const stmt of activeStatements(entity, 'P24')) {
    addUnique(roles, snakString(stmt.mainsnak));
  }

  const occupations: string[] = [];
  for (const stmt of activeStatements(entity, 'P22')) {
    const id = snakItemId(stmt.mainsnak);
    if (id !== undefined) addUnique(occupations, index.getLabel(id));
  }

  const raceOrColor: string[] = [];
  for (const stmt of activeStatements(entity, 'P32')) {
    addUnique(raceOrColor, snakString(stmt.mainsnak));
  }

  // Age (P42 -> Q424 with P3 value and P4 category).
  const ages: Array<Record<string, string | number>> = [];
  const seenAges = new Set<string>();
  for (const stmt of activeStatements(entity, 'P42')) {
    const ageId = snakItemId(stmt.mainsnak);
    if (ageId === undefined) continue;
    const info = index.getAgeRecord(ageId);
    const labelText = info?.label || index.getLabel(ageId) || '';
    const category = info?.categoryId !== undefined ? index.getLabel(info.categoryId) : undefined;
    const key = `${info?.years ?? ''}\0${category ?? ''}\0${labelText}`;
    if (seenAges.has(key)) continue;
    seenAges.add(key);
    const entry: Record<string, string | number> = {};
    if (info?.years !== undefined) entry.years = info.years;
    if (category) entry.category = category;
    if (labelText) entry.label = labelText;
    if (Object.keys(entry).length > 0) ages.push(entry);
  }

  // Origin: P46 ethnolinguistic descriptor + qualifier P47 place of origin.
  const origins: Array<Record<string, string>> = [];
  const seenOrigins = new Set<string>();
  const placeSearchTerms: string[] = [];
  for (const stmt of activeStatements(entity, 'P46')) {
    const ethnoId = snakItemId(stmt.mainsnak);
    const ethnoLabel = ethnoId !== undefined ? index.getLabel(ethnoId) : undefined;
    const originPlaceIds = qualifierItemIds(stmt, 'P47');
    if (ethnoLabel) placeSearchTerms.push(ethnoLabel);
    if (originPlaceIds.length === 0) {
      if (ethnoLabel) {
        const key = `${ethnoLabel}\0`;
        if (!seenOrigins.has(key)) {
          seenOrigins.add(key);
          origins.push({ descriptor: ethnoLabel });
        }
      }
      continue;
    }
    for (const originPlaceId of originPlaceIds) {
      const resolved = index.resolvePlace(originPlaceId);
      const placeDisplay = resolved?.display || index.getLabel(originPlaceId);
      if (resolved) placeSearchTerms.push(...resolved.searchTerms);
      else if (placeDisplay) placeSearchTerms.push(placeDisplay);
      const key = `${ethnoLabel ?? ''}\0${placeDisplay ?? ''}`;
      if (seenOrigins.has(key)) continue;
      seenOrigins.add(key);
      const entry: Record<string, string> = {};
      if (ethnoLabel) entry.descriptor = ethnoLabel;
      if (placeDisplay) entry.place = placeDisplay;
      if (Object.keys(entry).length > 0) origins.push(entry);
    }
  }

  // Linked events (P18/P19/P34).
  const eventEntries: Array<Record<string, GenealogyRecord['details'][string]>> = [];
  let primaryDate: GenealogyDate | undefined;
  let birthDate: GenealogyDate | undefined;
  let primaryPlace: string | undefined;

  for (const evId of eventIds) {
    const ev = index.getEvent(evId);
    if (!ev) continue;
    const types: string[] = [];
    for (const typeId of ev.typeIds) addUnique(types, index.getLabel(typeId));
    const evPlaces: string[] = [];
    for (const placeId of ev.placeIds) {
      const resolved = index.resolvePlace(placeId);
      if (resolved) {
        if (resolved.display) addUnique(evPlaces, resolved.display);
        placeSearchTerms.push(...resolved.searchTerms);
      } else {
        const fallback = index.getLabel(placeId);
        if (fallback) {
          addUnique(evPlaces, fallback);
          placeSearchTerms.push(fallback);
        }
      }
    }
    const evDate = primaryEventDate(ev);
    if (evDate) {
      if (
        !primaryDate ||
        (primaryDate.year === undefined && evDate.year !== undefined) ||
        (evDate.year !== undefined &&
          primaryDate.year !== undefined &&
          evDate.year < primaryDate.year)
      ) {
        primaryDate = evDate;
      }
      if (!birthDate && isBirthEvent(ev, index)) birthDate = evDate;
    }
    if (!primaryPlace && evPlaces[0]) primaryPlace = evPlaces[0];

    const entry = present({
      qid: formatQid(ev.qid),
      type: types.length === 1 ? types[0] : types.length > 1 ? types : undefined,
      label: ev.label,
      date: dated(ev.date),
      occurs_after: dated(ev.occursAfter),
      ends_at: dated(ev.endsAt),
      occurs_before: dated(ev.occursBefore),
      places: evPlaces.length > 0 ? evPlaces : undefined,
      description: ev.description,
    });
    if (Object.keys(entry).length > 1) eventEntries.push(entry);
  }

  // Family and ownership relationships (BOTH P39+P40 AND direct P43/P38/P37/P44/P48/P41/P67/P68).
  const relationships: Array<Record<string, string>> = [];
  const seenRels = new Set<string>();
  const addRelationship = (relation: string, targetId: number) => {
    // Scrub withheld persons completely before SQLite writes.
    if (index.isWithheldPerson(targetId)) return;
    const key = `${relation}\0${targetId}`;
    if (seenRels.has(key)) return;
    seenRels.add(key);
    const targetQid = formatQid(targetId);
    const targetName = index.getPersonName(targetId) ?? index.getLabel(targetId);
    const entry: Record<string, string> = {
      relation,
      ...(targetName && { name: targetName }),
      qid: targetQid,
      url: `${ENSLAVED_PERSON_URL_BASE}${targetQid}`,
    };
    relationships.push(entry);
  };

  for (const stmt of activeStatements(entity, 'P39')) {
    const relTypeId = snakItemId(stmt.mainsnak);
    if (relTypeId === undefined) continue;
    const relation = resolveRelationLabel(relTypeId, index);
    for (const targetId of qualifierItemIds(stmt, 'P40')) {
      addRelationship(relation, targetId);
    }
  }
  for (const [prop, relation] of directRelationProperties) {
    for (const stmt of activeStatements(entity, prop)) {
      const targetId = snakItemId(stmt.mainsnak);
      if (targetId !== undefined) addRelationship(relation, targetId);
    }
  }

  // Provenance (Q67), datasets/projects (Q172), JSDP DOIs (P83/P12), and SlaveVoyages overlap.
  const datasets: string[] = [];
  const datasetDois: string[] = [];
  const sourceEntries: Array<Record<string, string>> = [];
  const seenSources = new Set<number>();
  const licenses: string[] = [];
  let overlapsAfricanNames = false;

  for (const provId of provenanceIds) {
    if (seenSources.has(provId)) continue;
    seenSources.add(provId);
    const prov = index.getProvenance(provId);
    if (!prov) continue;
    for (const licId of prov.licenseIds) addUnique(licenses, index.getLabel(licId) ?? 'CC BY 4.0');
    for (const projId of prov.projectIds) {
      if (index.isSlaveVoyagesProject(projId)) overlapsAfricanNames = true;
      const proj = index.getProject(projId);
      if (proj) {
        addUnique(datasets, proj.label);
        for (const doi of proj.dois) addUnique(datasetDois, doi);
      } else {
        addUnique(datasets, index.getLabel(projId));
      }
    }
    const srcEntry: Record<string, string> = {};
    if (prov.label) srcEntry.title = prov.label;
    if (prov.archiveLocation) srcEntry.archive = prov.archiveLocation;
    if (prov.externalUrl) srcEntry.url = prov.externalUrl;
    if (Object.keys(srcEntry).length > 0) sourceEntries.push(srcEntry);
  }

  const personRole = statuses[0]?.toLowerCase() ?? roles[0]?.toLowerCase() ?? 'recorded person';
  const qidStr = formatQid(qid);

  const details = present({
    qid: qidStr,
    alternate_names: alternateNames.length > 0 ? alternateNames : undefined,
    sex: sexes.length === 1 ? sexes[0] : sexes.length > 1 ? sexes : undefined,
    status: statuses.length === 1 ? statuses[0] : statuses.length > 1 ? statuses : undefined,
    roles: roles.length > 0 ? roles : undefined,
    occupation:
      occupations.length === 1 ? occupations[0] : occupations.length > 1 ? occupations : undefined,
    race_or_color:
      raceOrColor.length === 1 ? raceOrColor[0] : raceOrColor.length > 1 ? raceOrColor : undefined,
    age: ages.length === 1 ? ages[0] : ages.length > 1 ? ages : undefined,
    birth_date: dated(birthDate),
    origin: origins.length === 1 ? origins[0] : origins.length > 1 ? origins : undefined,
    events: eventEntries.length > 0 ? eventEntries : undefined,
    relationships: relationships.length > 0 ? relationships : undefined,
    dataset: datasets.length === 1 ? datasets[0] : datasets.length > 1 ? datasets : undefined,
    dataset_doi:
      datasetDois.length === 1 ? datasetDois[0] : datasetDois.length > 1 ? datasetDois : undefined,
    sources: sourceEntries.length > 0 ? sourceEntries : undefined,
    license: licenses.length === 1 ? licenses[0] : licenses.length > 1 ? licenses : undefined,
    overlaps_source: overlapsAfricanNames ? 'african_names' : undefined,
  });

  return {
    first: [...firstTokens].join(' '),
    last: [...lastTokens].join(' '),
    place: wordsIndex(...placeSearchTerms),
    record: {
      record_type: 'enslaved and archival person',
      persons: [{ name: primaryName, role: personRole }],
      ...(primaryDate && { event_date: primaryDate }),
      ...(primaryPlace && { event_place: primaryPlace }),
      details,
      url: `${ENSLAVED_PERSON_URL_BASE}${qidStr}`,
    },
  };
}
