/**
 * @fileoverview Parse publisher Turtle in subject order, joining labels and captivity records by URI.
 * @module services/mirror/finland/read-finnish
 */
import { EventEmitter } from 'node:events';
import { Parser, type Quad } from 'n3';
import type { SourceDescriptor } from '../../genealogy/records.js';
import { SourceIdentityError } from '../download.js';
import type { MirrorFile } from '../mirror-sources.js';
import { bufferCheckedFile, checkedBytes } from '../mirror-sync.js';
import { zipMember } from '../zip-member.js';
import { type Fields, projectFinnish } from './records.js';

const vocabularies = [
  'warsa-casualties-data/mother_tongues.ttl',
  'warsa-casualties-data/nationalities.ttl',
  'warsa-casualties-data/genders.ttl',
  'warsa-casualties-data/citizenships.ttl',
  'warsa-casualties-data/marital_statuses.ttl',
  'warsa-casualties-data/municipalities.ttl',
  'warsa-casualties-data/perishing_categories.ttl',
  'warsa-place-data/municipalities_production.ttl',
  'warsa-place-data/extra_municipalities.ttl',
  'warsa-place-data/cemeteries.ttl',
  'warsa-actor-data/ranks/ranks_data.ttl',
  'warsa-actor-data/ranks/ranks_data_en.ttl',
  'warsa-prisoners-data/camps.ttl',
];

const skos = 'http://www.w3.org/2004/02/skos/core#prefLabel';
const type = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const siso = 'http://ldf.fi/siso/';
const warsa = 'http://ldf.fi/schema/warsa/';

// A retained substring of an N3 token otherwise pins its entire source chunk during the vocabulary join.
const detached = (value: string) => Buffer.from(value).toString();

function label(labels: Map<string, string>, { subject, object, predicate }: Quad) {
  if (predicate.value !== skos || object.termType !== 'Literal') return;
  if (object.language === 'fi' || !labels.has(subject.value))
    labels.set(detached(subject.value), detached(object.value));
}

// Feed N3 one transport chunk at a time so the consumer controls backpressure between batches.
async function* turtle(chunks: AsyncIterable<Uint8Array>, signal: AbortSignal) {
  const input = new EventEmitter();
  const batch: Quad[] = [];
  new Parser({ format: 'Turtle' }).parse(input, (error, quad) => {
    if (error)
      throw new SourceIdentityError('Invalid Turtle in Finnish war records.', { cause: error });
    if (quad) batch.push(quad);
  });
  for await (const chunk of chunks) {
    signal.throwIfAborted();
    input.emit('data', chunk);
    yield batch;
    batch.length = 0;
  }
  input.emit('end');
  yield batch;
}

function add(fields: Fields, key: string, value: string) {
  const previous = fields.get(key);
  if (previous) previous.push(value);
  else fields.set(key, [value]);
}

/**
 * SISO places and vocabulary subjects follow the death reports. Keep just the projected predicates
 * until the graph ends, discarding the much larger set of information resources and time nodes.
 * WarSampo prisoners link to independent captivity subjects. Casualties need only one subject at a time.
 */
export async function* readFinnish(
  source: SourceDescriptor,
  file: MirrorFile,
  chunks: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
  cutoff: number | undefined,
) {
  const labels = new Map<string, string>();
  const victims = file.layout === 'fi_siso',
    pow = file.source === 'fi_ww2_pows';
  const target = victims
    ? `${siso}schema/Death_record`
    : warsa + (pow ? 'PrisonerRecord' : 'DeathRecord');
  let data: AsyncIterable<Uint8Array>;
  if (victims) data = checkedBytes(file, chunks);
  else {
    const archive = await bufferCheckedFile(file, chunks);
    for (const path of vocabularies) {
      for await (const batch of turtle(zipMember(archive, path), signal))
        for (const q of batch) label(labels, q);
    }
    data = zipMember(
      archive,
      pow ? 'warsa-prisoners-data/prisoners.ttl' : 'warsa-casualties-data/casualties.ttl',
    );
  }
  const linked = new Map<string, Fields>();
  const seen = new Set<string>();
  let current = '',
    fields: Fields = new Map();
  function* finish() {
    if (!current || !fields.get('type')?.includes(target)) return;
    if (seen.has(current))
      throw new SourceIdentityError('Expected contiguous WarSampo casualty subjects.');
    seen.add(current);
    yield projectFinnish(source, current, fields, labels, linked, cutoff);
  }
  for await (const batch of turtle(data, signal)) {
    for (const quad of batch) {
      const subject = quad.subject.value,
        predicate = quad.predicate.value;
      if (victims && !subject.startsWith(`${siso}death_records/p_`)) {
        label(labels, quad);
        continue;
      }
      if (
        predicate !== type &&
        predicate !== skos &&
        !predicate.startsWith(victims ? `${siso}schema/` : warsa)
      )
        continue;
      const key =
        predicate === type
          ? 'type'
          : predicate === skos
            ? 'label'
            : predicate.slice(predicate.lastIndexOf('/') + 1);
      if (victims && !victimKeys.has(key)) continue;
      if (pow && !prisonerKeys.has(key)) continue;
      if (subject !== current) {
        if (!pow && !victims) yield* finish();
        current = detached(subject);
        fields = linked.get(current) ?? new Map();
        if (pow || victims) linked.set(current, fields);
      }
      add(
        fields,
        victims ? detached(key) : key,
        victims ? detached(quad.object.value) : quad.object.value,
      );
    }
  }
  if (!pow && !victims) yield* finish();
  else
    for (const [uri, row] of linked) {
      signal.throwIfAborted();
      if (!row.get('type')?.includes(target)) continue;
      seen.add(uri);
      yield projectFinnish(source, uri, row, labels, linked, cutoff);
    }
  if (!seen.size) throw new SourceIdentityError(`Missing person records in ${file.name}`);
}

const victimKeys = new Set([
  'type',
  'givenName',
  'familyName',
  'label',
  'birth_day',
  'birth_year',
  'death_day',
  'death_year',
  'death_likelihood',
  'death_time_start',
  'death_time_end',
  'presumed_death_time',
  'death_declaration_day',
  'official_date_of_death',
  'birth_place',
  'birth_place_literal',
  'death_municipality',
  'death_municipality_literal',
  'death_place_literal',
  'living_municipality',
  'literal_living_municipality',
  'registered_municipality',
  'literal_registered_municipality',
  'burial_place',
  'occupation',
  'occupation_literal',
  'marital_status',
  'num_of_children',
  'first_language',
  'nationality',
  'citizenship',
  'rank',
  'military_organization',
  'cause_of_death',
  'gender',
  'age',
  'party',
]);
// Documents, photographs, remarks and linked person profiles never enter the index.
const prisonerKeys = new Set([
  'type',
  'family_name',
  'given_names',
  'date_of_birth',
  'date_of_death',
  'date_of_capture',
  'date_of_return',
  'date_of_going_mia',
  'date_of_declaration_of_death',
  'municipality_of_birth',
  'municipality_of_birth_literal',
  'municipality_of_domicile',
  'municipality_of_domicile_literal',
  'municipality_of_residence',
  'municipality_of_residence_literal',
  'municipality_of_death',
  'municipality_of_death_literal',
  'municipality_of_capture',
  'municipality_of_capture_literal',
  'place_of_capture_literal',
  'place_of_burial_literal',
  'place_of_death',
  'rank',
  'rank_literal',
  'unit',
  'unit_literal',
  'occupation_literal',
  'mother_tongue',
  'number_of_children',
  'marital_status',
  'cause_of_death',
  'personal_information_removed',
  'captivity',
  'location',
  'location_literal',
  'order',
  'date_begin',
  'date_end',
]);
