/** @fileoverview Normalize A2A singleton/array nodes without inventing person-event links. */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { archiveLinkKey } from './archive-link-key.js';
import { archiveReply, publicUrl } from './client.js';
import { displayText } from './display-text.js';
import { recordDate } from './record-date.js';
import { detailSourceLabel, eventLabels, relationLabels } from './reference.js';

const obj = z.record(z.string(), z.json());
const nodes = z
  .union([obj, z.array(obj)])
  .nullish()
  .transform((v) => (Array.isArray(v) ? v : v ? [v] : []));
const record = z.object({
  Person: nodes,
  Event: nodes,
  RelationEP: nodes,
  RelationPP: nodes,
  Source: obj,
});
type Obj = z.infer<typeof obj>;
type Json = Obj[string];
function text(v: unknown) {
  return typeof v === 'string' && v.trim() ? v : undefined;
}
function displayOptional(v: unknown) {
  const raw = text(v);
  return raw && displayText(raw);
}
function displayMultiline(v: unknown) {
  const raw = text(v);
  if (!raw) return;
  const lines = raw
    .split(/<br\s*\/?>/giu)
    .map((line) => displayText(line).trim())
    .filter(Boolean);
  return lines.length ? lines.join('\n') : undefined;
}
function personRemarks(value: unknown) {
  const items = nodes.parse(value);
  const result: Array<{ key?: string | undefined; value: string }> = [];
  for (const item of items) {
    const rendered = displayMultiline(item.Value ?? item.value);
    if (!rendered) continue;
    const key = displayOptional(item['@Key'] ?? item['@key'] ?? item.Key ?? item.key);
    result.push({ ...(key !== undefined && { key }), value: rendered });
  }
  return result.length ? result : undefined;
}
function displayValue(value: Json | undefined): unknown {
  if (typeof value === 'string') return publicUrl(value) ?? displayText(value);
  if (Array.isArray(value)) return value.map(displayValue);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, displayValue(entry)]),
    );
  return value;
}
function dict(v: unknown): Obj {
  const r = obj.safeParse(v);
  return r.success ? r.data : {};
}
/**
 * An age as the archive words it. Without a literal, years alone stay a bare number and any other
 * unit is named, so an infant's age can't be read as years.
 */
function personAge(value: unknown) {
  const age = dict(value);
  const literal = displayOptional(typeof value === 'string' ? value : age.PersonAgeLiteral);
  if (literal) return literal;
  const parts = Object.entries(age).flatMap(([field, amount]) => {
    const unit = /^PersonAge([A-Z][a-z]+)s$/u.exec(field)?.[1]?.toLowerCase();
    const count = displayOptional(amount);
    return unit && count ? [{ unit, count }] : [];
  });
  const [only] = parts;
  if (parts.length === 1 && only?.unit === 'year') return only.count;
  const worded = parts.map(({ unit, count }) => `${count} ${unit}${count === '1' ? '' : 's'}`);
  return worded.join(', ') || undefined;
}
function a2aDate(value: unknown) {
  const date = dict(value);
  return recordDate(date.Year, date.Month, date.Day, displayOptional(date.LiteralDate ?? value));
}
function label(value: unknown, vocabulary: ReadonlyMap<string, string>) {
  const term = displayOptional(value);
  if (!term) return;
  const translated = vocabulary.get(term.replace(/^other:/u, ''));
  return translated ? { value: term, label_en: translated } : { value: term };
}
export function recordKey(input: string) {
  const key = input.trim();
  const url = URL.parse(key);
  const id = (url && archiveLinkKey(url)) ?? key;
  const m = /^([a-z0-9_-]+):([A-Za-z0-9._~-]+)$/iu.exec(id);
  if (!m?.[1] || !m[2])
    throw invalidParams(
      'Use archive_code:identifier or the canonical URL from genealogy_search_records.',
      { reason: 'invalid_identifier' },
    );
  const archive = m[1].toLowerCase();
  return { id: `${archive}:${m[2]}`, archive, identifier: m[2] };
}
/** Complete, unpaged evidence available after a successful lookup. */
export type ArchiveRecord = Extract<Awaited<ReturnType<typeof readArchiveRecord>>, { found: true }>;

export async function readArchiveRecord(input: string, signal: AbortSignal) {
  const { id, archive, identifier } = recordKey(input);
  const source = 'openarchieven' as const;
  let data: z.infer<typeof record>;
  let canonicalId = id;
  try {
    const reply = await archiveReply('records/show', { archive, identifier, lang: 'nl' }, signal);
    canonicalId = recordKey(
      `${reply.url.searchParams.get('archive')}:${reply.url.searchParams.get('identifier')}`,
    ).id;
    data = record.parse(reply.body);
  } catch (e) {
    if (e instanceof McpError && e.code === JsonRpcErrorCode.NotFound)
      return {
        source,
        record_id: id,
        found: false as const,
        guidance:
          'Search genealogy_search_records with source=openarchieven for another record ID.',
      };
    throw e;
  }
  const ref = dict(data.Source.SourceReference);
  const allScans = nodes.parse(dict(data.Source.SourceAvailableScans).Scan);
  const links = [
    ...new Set(
      [
        publicUrl(data.Source.SourceDigitalOriginal),
        ...allScans.flatMap((s) => [publicUrl(s.Uri), publicUrl(s.UriViewer)]),
      ].filter((v): v is string => !!v),
    ),
  ];
  signal.throwIfAborted();
  const sourceType = displayOptional(data.Source.SourceType);
  const sourceTypeEn = sourceType === undefined ? undefined : detailSourceLabel(sourceType);
  const book = displayOptional(ref.Book);
  const documentNumber = displayOptional(ref.DocumentNumber);
  const folio = displayOptional(ref.Folio);
  const citation = {
    type:
      sourceType === undefined
        ? undefined
        : { value: sourceType, ...(sourceTypeEn && { label_en: sourceTypeEn }) },
    institution: displayValue(ref.InstitutionName),
    archive_number: ref.Archive,
    collection: displayValue(ref.Collection),
    ...(book !== undefined && { book }),
    registry_number: ref.RegistryNumber,
    ...(documentNumber !== undefined && { document_number: documentNumber }),
    ...(folio !== undefined && { folio }),
    scan_url: allScans.map((s) => publicUrl(s.Uri)).find(Boolean),
    links,
    source_metadata: data.Source,
  };
  const events = data.Event.map((e) => ({
    id: e['@eid'],
    type: label(e.EventType, eventLabels),
    date: a2aDate(e.EventDate),
    place: displayValue(e.EventPlace ?? undefined),
    remarks: displayValue(e.EventRemark ?? undefined),
    attributes: e,
  }));
  const persons = data.Person.map((p) => {
    const n = dict(p.PersonName);
    const joined = [
      n.PersonNameFirstName,
      n.PersonNamePatronym,
      n.PersonNamePrefixLastName,
      n.PersonNameLastName,
    ]
      .map(displayOptional)
      .filter(Boolean)
      .join(' ');
    const id = text(p['@pid']);
    const roles = data.RelationEP.filter((r) => id !== undefined && r.PersonKeyRef === id)
      .map((r) => label(r.RelationType, relationLabels))
      .filter(Boolean);
    const age = personAge(p.Age);
    const profession = displayOptional(p.Profession);
    const residenceNode = dict(p.Residence);
    const residence = displayOptional(
      residenceNode.Place ?? (typeof p.Residence === 'string' ? p.Residence : undefined),
    );
    const remarks = personRemarks(p.PersonRemark);
    return {
      id,
      name: joined || displayOptional(p.PersonName),
      name_parts: p.PersonName,
      roles,
      ...(age !== undefined && { age }),
      ...(profession !== undefined && { profession }),
      ...(residence !== undefined && { residence }),
      ...(remarks !== undefined && { remarks }),
      birth_date: a2aDate(p.BirthDate),
      birth_place: displayValue(p.BirthPlace ?? undefined),
      attributes: p,
    };
  });
  return {
    source,
    record_id: canonicalId,
    found: true as const,
    citation,
    event: events[0],
    additional_events: events.slice(1),
    persons,
    relations: [...data.RelationEP, ...data.RelationPP],
    url: `https://www.openarchieven.nl/${canonicalId}`,
  };
}
