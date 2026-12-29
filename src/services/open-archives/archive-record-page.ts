/** @fileoverview Project Open Archives evidence for a single page without changing the full record used by matchers. */
import { isDeepStrictEqual } from 'node:util';
import type { ArchiveRecord } from './read-record.js';

type Fields = Record<string, unknown>;

function object(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Compare only the source field's own counterpart. Equal values in unrelated fields are independent evidence. */
function remainder(raw: Fields, projected: Fields) {
  const extra = Object.entries(raw).filter(
    ([key, value]) => !Object.hasOwn(projected, key) || !isDeepStrictEqual(value, projected[key]),
  );
  return extra.length ? Object.fromEntries(extra) : undefined;
}

function compactPerson({ attributes: raw, ...person }: ArchiveRecord['persons'][number]) {
  const remarks = person.remarks?.map(({ key, value }) => ({
    ...(key !== undefined && { '@Key': key }),
    Value: value,
  }));
  const attributes = remainder(raw, {
    '@pid': person.id,
    PersonName: person.name_parts,
    BirthPlace: person.birth_place,
    BirthDate: person.birth_date?.raw,
    Age: object(raw.Age) ? { PersonAgeLiteral: person.age } : person.age,
    Profession: person.profession,
    Residence: object(raw.Residence) ? { Place: person.residence } : person.residence,
    PersonRemark: Array.isArray(raw.PersonRemark) ? remarks : remarks?.[0],
  });
  return { ...person, ...(attributes && { attributes }) };
}

function compactEvent({ attributes: raw, ...event }: ArchiveRecord['additional_events'][number]) {
  const attributes = remainder(raw, {
    '@eid': event.id,
    EventType: event.type?.value,
    EventPlace: event.place,
    EventDate: event.date?.raw,
    EventRemark: event.remarks,
  });
  return { ...event, ...(attributes && { attributes }) };
}

/** Scan positions and link indexes stay global so duplicates and cross-page references survive. */
function compactCitation(
  { source_metadata: raw, links, ...citation }: ArchiveRecord['citation'],
  offset: number,
  end: number,
) {
  const metadata: Fields = { ...raw };
  if (raw.SourceType === citation.type?.value) delete metadata.SourceType;
  if (object(raw.SourceReference)) {
    const ref = remainder(raw.SourceReference, {
      InstitutionName: citation.institution,
      Archive: citation.archive_number,
      Collection: citation.collection,
      Book: citation.book,
      RegistryNumber: citation.registry_number,
      DocumentNumber: citation.document_number,
      Folio: citation.folio,
    });
    if (ref) metadata.SourceReference = ref;
    else delete metadata.SourceReference;
  }
  const indexes = new Map(links.map((link, i) => [link, i]));
  const index = (value: unknown) => (typeof value === 'string' ? indexes.get(value) : undefined);
  const original = index(raw.SourceDigitalOriginal);
  if (original !== undefined) delete metadata.SourceDigitalOriginal;
  const scans = [];
  const available = raw.SourceAvailableScans;
  if (object(available) && available.Scan != null) {
    const { Scan, ...other } = available;
    if (Object.keys(other).length) metadata.SourceAvailableScans = other;
    else delete metadata.SourceAvailableScans;
    for (const [position, scan] of (Array.isArray(Scan) ? Scan : [Scan]).entries()) {
      if (!object(scan)) continue;
      const uri = index(scan.Uri);
      const viewer = index(scan.UriViewer);
      const anchor = uri ?? viewer ?? 0;
      if (anchor < offset || anchor >= end) continue;
      const attributes = remainder(scan, {
        ...(uri !== undefined && { Uri: scan.Uri }),
        ...(viewer !== undefined && { UriViewer: scan.UriViewer }),
      });
      scans.push({
        position,
        ...(uri !== undefined && { uri_index: uri }),
        ...(viewer !== undefined && { viewer_index: viewer }),
        ...(attributes && { attributes }),
      });
    }
  }
  return {
    ...citation,
    links: links.slice(offset, end),
    ...(original !== undefined && { original_index: original }),
    ...(scans.length && { scans }),
    ...(Object.keys(metadata).length && { source_metadata: metadata }),
  };
}

/** Keep relations with either visible endpoint. Unresolved relations belong to the first page. */
export function archiveRecordPage(record: ArchiveRecord, offset: number, end: number) {
  const people = record.persons.slice(offset, end);
  const ids = new Set(people.map((p) => p.id));
  const allIds = new Set(record.persons.map((p) => p.id));
  const relations = record.relations.filter((rel) => {
    const refs = [rel.PersonKeyRef, rel.PersonKeyRef1, rel.PersonKeyRef2]
      .flat()
      .filter((v): v is string => typeof v === 'string');
    return refs.some((id) => ids.has(id)) || (offset === 0 && !refs.some((id) => allIds.has(id)));
  });
  return {
    ...record,
    persons: people.map(compactPerson),
    relations,
    citation: compactCitation(record.citation, offset, end),
    event: record.event && compactEvent(record.event),
    additional_events: record.additional_events.map(compactEvent),
  };
}
