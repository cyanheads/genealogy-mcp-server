/**
 * @fileoverview Row readers and zip-archive join producer for all seven Cape Colony CHDR tables.
 * @module services/mirror/cape-colony/readers
 */
import type { GenealogyRecord, RecordQuery } from '../../genealogy/records.js';
import { csvRows } from '../csv-rows.js';
import { SourceIdentityError } from '../download.js';
import type { FileRowsProducer } from '../mirror-snapshot.js';
import { bufferCheckedFile } from '../mirror-sync.js';
import { nameTokens, surnameIndex } from '../name-tokens.js';
import type { ProjectedParty } from '../project-row.js';
import { group, joined, present, type RowReader, rowReader, wordsIndex } from '../row-reader.js';
import { zipMember } from '../zip-member.js';
import {
  type CapeColonyLayout,
  capeColonyArchivalSources,
  capeColonyDoi,
  capeColonyLayoutSignatures,
  capeColonyLicense,
  capeColonyMembers,
  capeColonyRunawaysDoi,
  capeColonyRunawaysLicense,
  capeDated,
  countValue,
  formatSex,
  mergeSurnames,
  mergeTokens,
  parseBoundedYear,
  parseOpgaafNames,
  parseRunawayAdvertisers,
  parseRunawayDate,
  parseRunawayName,
  parseVoortrekkerDate,
  splitCapeName,
} from './fields.js';

const opgaafHouseholdColumns = [
  'settler_men',
  'settler_women',
  'settler_sons',
  'settler_daughters',
  'settler_children',
  'slave_men',
  'slave_women',
  'slave_sons',
  'slave_daughters',
  'slave_children',
  'slave_in_service_men',
  'slave_in_service_women',
  'slave_in_service_sons',
  'slave_in_service_daughters',
  'khoe_men',
  'khoe_women',
  'khoe_sons',
  'khoe_daughters',
  'khoe_in_service_men',
  'khoe_in_service_women',
  'khoe_in_service_sons',
  'khoe_in_service_daughters',
  'freeblack_men',
  'freeblack_women',
  'freeblack_sons',
  'freeblack_daughters',
  'prizenegro_men',
  'prizenegro_women',
  'prizenegro_sons',
  'prizenegro_daughters',
  'servants',
  'servant_men',
  'servant_women',
  'servant_coachman',
  'servant_personal',
  'servant_home',
  'white_men',
  'white_women',
  'coloured_men',
  'coloured_women',
  'taxable_men',
  'taxable_women',
  'taxable_servants',
  'workers_farm',
  'workers_factory',
  'workers_retail',
  'settlers_born',
  'settlers_died',
  'settlers_died_male',
  'settlers_died_female',
  'slaves_born',
  'slaves_died',
  'slaves_died_male',
  'slaves_died_female',
  'khoe_born',
  'khoe_died',
  'khoe_died_male',
  'khoe_died_female',
  'freeblacks_born',
  'freeblacks_died',
  'prizenegro_born',
  'prizenegro_born_male',
  'prizenegro_born_female',
  'prizenegro_died',
  'prizenegro_died_male',
  'persons_born',
  'persons_died',
  'persons_married',
] as const;

/** Reader for `opgaaf/opgaaf_tax_units.csv` (325,628 tax declarations; 296,127 named). */
export const opgaafReader: RowReader = rowReader(
  [
    'chdr_id',
    'district',
    'year',
    'source_folio',
    'entry_number_raw',
    'folio_raw',
    'add_info',
    'sub_district',
    'field_cornet',
    'names_men',
    'names_women',
    'surname',
    'given_names',
    'farm_name',
    'source_page_info',
    ...opgaafHouseholdColumns,
  ],
  (read) => {
    const men = parseOpgaafNames(read('names_men'));
    const women = parseOpgaafNames(read('names_women'));
    const surname = read('surname');
    const givenNames = read('given_names');

    const persons: Array<{ name: string; role: string }> = [];
    const parties: ProjectedParty[] = [];

    for (const entry of men) {
      persons.push({ name: entry.display, role: 'man' });
      parties.push(entry.party);
    }
    for (const entry of women) {
      persons.push({ name: entry.display, role: 'woman' });
      parties.push(entry.party);
    }
    if (surname || givenNames) {
      const display = [givenNames, surname].filter(Boolean).join(' ');
      persons.push({ name: display, role: 'taxpayer' });
      parties.push({
        first: nameTokens(givenNames).join(' '),
        last: surnameIndex(surname),
      });
    }
    if (persons.length === 0) return;

    const district = read('district');
    const subDistrict = read('sub_district');
    const fieldCornet = read('field_cornet');
    const farmName = read('farm_name');
    const date = parseBoundedYear(read('year'), [1660, 1844]);

    const household = group(
      Object.fromEntries(opgaafHouseholdColumns.map((col) => [col, countValue(read(col))])),
    );

    const first = mergeTokens(...parties.map((party) => party.first));
    const last = mergeTokens(...parties.map((party) => party.last));
    const eventPlace = joined(farmName, district);

    return {
      first,
      last,
      parties,
      place: wordsIndex(district, subDistrict, fieldCornet, farmName),
      record: {
        record_type: 'tax census',
        persons,
        ...(date && { event_date: date }),
        ...(eventPlace && { event_place: eventPlace }),
        details: present({
          chdr_id: read('chdr_id'),
          district,
          sub_district: subDistrict,
          field_cornet: fieldCornet,
          farm_name: farmName,
          source_folio: read('source_folio'),
          folio_raw: read('folio_raw'),
          entry_number: read('entry_number_raw'),
          source_page_info: read('source_page_info'),
          note: read('add_info'),
          household,
          doi: capeColonyDoi,
          license: capeColonyLicense,
          archival_source: capeColonyArchivalSources.za_cape_opgaaf,
        }),
      },
    };
  },
);

/** Reader for `almanacs/almanacs_entries.csv` (97,391 directory entries, 1813–1891). */
export const almanacsReader: RowReader = rowReader(
  [
    'chdr_id',
    'publication',
    'year',
    'surname',
    'first_names',
    'title',
    'occupation',
    'address',
    'section',
    'erf_number',
    'notes',
    'image',
    'transcriber',
  ],
  (read) => {
    const surname = read('surname');
    const firstNames = read('first_names');
    if (!surname && !firstNames) return;

    const title = read('title');
    const publication = read('publication');
    const address = read('address');
    const section = read('section');
    const notes = read('notes');
    const date = parseBoundedYear(read('year'), [1800, 1900]);
    const display = [title, firstNames, surname].filter(Boolean).join(' ');
    const eventPlace = joined(address, section);

    return {
      first: nameTokens(firstNames).join(' '),
      last: surnameIndex(surname),
      place: wordsIndex(address, section, publication, notes),
      record: {
        record_type: 'directory',
        persons: [{ name: display, role: 'resident' }],
        ...(date && { event_date: date }),
        ...(eventPlace && { event_place: eventPlace }),
        details: present({
          chdr_id: read('chdr_id'),
          publication,
          title,
          occupation: read('occupation'),
          address,
          section,
          erf_number: read('erf_number'),
          notes,
          image: read('image'),
          transcriber: read('transcriber'),
          doi: capeColonyDoi,
          license: capeColonyLicense,
          archival_source: capeColonyArchivalSources.za_cape_almanacs,
        }),
      },
    };
  },
);

const emancipationCompensationScope = 'per claim (not per person)';

/** Reader for `emancipation/emancipation_persons.csv` (36,417 records, fixed year 1834). */
export const emancipationReader: RowReader = rowReader(
  [
    'chdr_id',
    'name',
    'age',
    'sex',
    'occupation',
    'origin',
    'lbs_claim_number',
    'owner_surname',
    'owner_given_names',
    'owner_note',
    'owner_minor',
    'owner_deceased',
    'place_a',
    'place_b',
    'valuation',
    'claim_compensation',
    'district',
    'comments',
  ],
  (read) => {
    const name = read('name');
    const ownerSurname = read('owner_surname');
    const ownerGiven = read('owner_given_names');
    const ownerName = [ownerGiven, ownerSurname].filter(Boolean).join(' ');
    if (!name && !ownerName) return;

    const persons: Array<{ name: string; role: string }> = [];
    const parties: ProjectedParty[] = [];

    if (name) {
      persons.push({ name, role: 'enslaved person' });
      // Index enslaved name in both first and last, plus owner surname in last so `Flora` + `Botha` matches.
      parties.push({
        first: nameTokens(name).join(' '),
        last: mergeSurnames(name, ownerSurname),
      });
    }
    if (ownerName) {
      persons.push({ name: ownerName, role: 'slaveholder' });
      parties.push({
        first: nameTokens(ownerGiven).join(' '),
        last: surnameIndex(ownerSurname),
      });
    }

    const district = read('district');
    const placeA = read('place_a');
    const placeB = read('place_b');
    const origin = read('origin');
    const claimCompensation = read('claim_compensation');
    const eventPlace = joined(placeA, placeB, district);

    return {
      first: mergeTokens(...parties.map((party) => party.first)),
      last: mergeTokens(...parties.map((party) => party.last)),
      parties,
      place: wordsIndex(district, placeA, placeB, origin),
      record: {
        record_type: 'emancipation register',
        persons,
        event_date: { raw: '1834', year: 1834 },
        ...(eventPlace && { event_place: eventPlace }),
        details: present({
          chdr_id: read('chdr_id'),
          age: read('age'),
          sex: formatSex(read('sex')),
          occupation: read('occupation'),
          origin,
          owner: ownerName,
          owner_note: read('owner_note'),
          owner_minor: read('owner_minor') === '1' ? true : undefined,
          owner_deceased: read('owner_deceased') === '1' ? true : undefined,
          district,
          place_a: placeA,
          place_b: placeB,
          lbs_claim_number: read('lbs_claim_number'),
          valuation: read('valuation'),
          claim_compensation: claimCompensation,
          claim_compensation_scope: claimCompensation ? emancipationCompensationScope : undefined,
          comments: read('comments'),
          doi: capeColonyDoi,
          license: capeColonyLicense,
          archival_source: capeColonyArchivalSources.za_cape_emancipation,
        }),
      },
    };
  },
);

/** Search notice clarifying per-claim compensation when emancipation results include a compensation award. */
export function emancipationExtraNotices(
  _input: RecordQuery,
  records: readonly GenealogyRecord[],
): string[] {
  return records.some((record) => record.details.claim_compensation !== undefined)
    ? [
        'claim_compensation is the award for the entire compensation claim (lbs_claim_number), not for an individual person; do not sum across rows.',
      ]
    : [];
}

/** Reader for `voortrekkers/voortrekkers_persons.csv` (2,313 trekkers). */
export const voortrekkersReader: RowReader = rowReader(
  [
    'chdr_id',
    'genealogical_number',
    'surname',
    'first_names',
    'birth_place',
    'birth_date',
    'baptism_place',
    'baptism_date',
    'death_place',
    'death_date',
    'ward',
    'district',
    'trek_date',
    'trek_party',
    'trek_destination',
    'notes',
    'leaders',
  ],
  (read) => {
    const surname = read('surname');
    const firstNames = read('first_names');
    if (!surname && !firstNames) return;

    const trekDate = parseVoortrekkerDate(read('trek_date'));
    const birthDate = parseVoortrekkerDate(read('birth_date'));
    const baptismDate = parseVoortrekkerDate(read('baptism_date'));
    const deathDate = parseVoortrekkerDate(read('death_date'));
    const ward = read('ward');
    const district = read('district');
    const birthPlace = read('birth_place');
    const baptismPlace = read('baptism_place');
    const deathPlace = read('death_place');
    const trekDestination = read('trek_destination');
    const eventPlace = joined(ward, district);

    return {
      first: nameTokens(firstNames).join(' '),
      last: surnameIndex(surname),
      place: wordsIndex(ward, district, birthPlace, baptismPlace, deathPlace, trekDestination),
      record: {
        record_type: 'emigration register',
        persons: [{ name: [firstNames, surname].filter(Boolean).join(' '), role: 'trekker' }],
        ...(trekDate && { event_date: trekDate }),
        ...(eventPlace && { event_place: eventPlace }),
        details: present({
          chdr_id: read('chdr_id'),
          genealogical_number: read('genealogical_number'),
          birth_date: capeDated(birthDate),
          birth_place: birthPlace,
          baptism_date: capeDated(baptismDate),
          baptism_place: baptismPlace,
          death_date: capeDated(deathDate),
          death_place: deathPlace,
          ward,
          district,
          trek_party: read('trek_party'),
          trek_destination: trekDestination,
          leaders: read('leaders'),
          notes: read('notes'),
          doi: capeColonyDoi,
          license: capeColonyLicense,
          archival_source: capeColonyArchivalSources.za_cape_voortrekkers,
        }),
      },
    };
  },
);

/** Preloaded principal trekker fields joined onto `voortrekkers_marriages.csv` via `principal_chdr_id`. */
export interface VoortrekkerPrincipal {
  district: string;
  firstNames: string;
  genealogicalNumber: string;
  surname: string;
  trekDate: string;
  trekDestination: string;
  trekParty: string;
  ward: string;
}

const voortrekkerJoinColumns = new Set([
  'chdr_id',
  'genealogical_number',
  'surname',
  'first_names',
  'ward',
  'district',
  'trek_date',
  'trek_party',
  'trek_destination',
]);

const voortrekkerMarriageColumns = [
  'chdr_id',
  'principal_chdr_id',
  'marriage_order',
  'marriage_place',
  'marriage_date',
  'spouse_first_names',
  'spouse_surname',
  'spouse_genealogical_number',
  'spouse_birth_place',
  'spouse_birth_date',
  'spouse_baptism_place',
  'spouse_baptism_date',
  'spouse_death_place',
  'spouse_death_date',
] as const;

/**
 * Build a row reader for `voortrekkers/voortrekkers_marriages.csv` joined against `principals`.
 * When `requirePrincipal` is true (archive sync), an unresolvable `principal_chdr_id` fails closed
 * with `SourceIdentityError`.
 */
export function createVoortrekkerMarriagesReader(
  principals: ReadonlyMap<string, VoortrekkerPrincipal>,
  requirePrincipal = false,
): RowReader {
  return rowReader(voortrekkerMarriageColumns, (read) => {
    const principalId = read('principal_chdr_id');
    const principal = principalId ? principals.get(principalId) : undefined;
    if (requirePrincipal && (!principalId || !principal)) {
      throw new SourceIdentityError(
        'Voortrekker marriage row references an unknown principal_chdr_id.',
      );
    }

    const spouseFirst = read('spouse_first_names');
    const spouseSurname = read('spouse_surname');
    const persons: Array<{ name: string; role: string }> = [];
    const parties: ProjectedParty[] = [];

    if (principal) {
      const principalName = [principal.firstNames, principal.surname].filter(Boolean).join(' ');
      if (principalName) {
        persons.push({ name: principalName, role: 'trekker' });
        parties.push({
          first: nameTokens(principal.firstNames).join(' '),
          last: surnameIndex(principal.surname),
        });
      }
    }

    if (spouseFirst || spouseSurname) {
      const spouseName = [spouseFirst, spouseSurname].filter(Boolean).join(' ');
      persons.push({ name: spouseName, role: 'spouse' });
      parties.push({
        first: nameTokens(spouseFirst).join(' '),
        last: surnameIndex(spouseSurname),
      });
    }

    if (persons.length === 0) return;

    const marriageDate = parseVoortrekkerDate(read('marriage_date'));
    const spouseBirthDate = parseVoortrekkerDate(read('spouse_birth_date'));
    const spouseBaptismDate = parseVoortrekkerDate(read('spouse_baptism_date'));
    const spouseDeathDate = parseVoortrekkerDate(read('spouse_death_date'));
    const principalTrekDate = principal?.trekDate
      ? parseVoortrekkerDate(principal.trekDate)
      : undefined;

    const marriagePlace = read('marriage_place');
    const spouseBirthPlace = read('spouse_birth_place');
    const spouseBaptismPlace = read('spouse_baptism_place');
    const spouseDeathPlace = read('spouse_death_place');

    return {
      first: mergeTokens(...parties.map((party) => party.first)),
      last: mergeTokens(...parties.map((party) => party.last)),
      parties,
      place: wordsIndex(
        marriagePlace,
        principal?.ward ?? '',
        principal?.district ?? '',
        spouseBirthPlace,
        spouseBaptismPlace,
        spouseDeathPlace,
      ),
      record: {
        record_type: 'marriage',
        persons,
        ...(marriageDate && { event_date: marriageDate }),
        ...(marriagePlace && { event_place: marriagePlace }),
        details: present({
          chdr_id: read('chdr_id'),
          principal_chdr_id: principalId,
          marriage_order: countValue(read('marriage_order')),
          principal_genealogical_number: principal?.genealogicalNumber,
          principal_ward: principal?.ward,
          principal_district: principal?.district,
          principal_trek_date: capeDated(principalTrekDate),
          principal_trek_party: principal?.trekParty,
          principal_trek_destination: principal?.trekDestination,
          spouse_genealogical_number: read('spouse_genealogical_number'),
          spouse_birth_place: spouseBirthPlace,
          spouse_birth_date: capeDated(spouseBirthDate),
          spouse_baptism_place: spouseBaptismPlace,
          spouse_baptism_date: capeDated(spouseBaptismDate),
          spouse_death_place: spouseDeathPlace,
          spouse_death_date: capeDated(spouseDeathDate),
          doi: capeColonyDoi,
          license: capeColonyLicense,
          archival_source: capeColonyArchivalSources.za_cape_voortrekker_marriages,
        }),
      },
    };
  });
}

/**
 * Custom `FileRowsProducer` for `za_cape_voortrekker_marriages`: buffers the verified Zenodo zip
 * once, preloads `voortrekkers_persons.csv` in memory (verifying its SHA-256 layout signature),
 * and streams `voortrekkers_marriages.csv` joined on `principal_chdr_id`.
 */
export const readVoortrekkerMarriagesRows: FileRowsProducer = async function* (
  file,
  chunks,
  { cutoff, signal },
) {
  const archive = await bufferCheckedFile(file, chunks);
  const personsMember = capeColonyMembers.za_cape_voortrekkers;
  const marriagesMember = file.members?.[0] ?? capeColonyMembers.za_cape_voortrekker_marriages;

  const principals = new Map<string, VoortrekkerPrincipal>();
  for await (const readPerson of csvRows(
    zipMember(archive, personsMember),
    {
      name: personsMember,
      signature: capeColonyLayoutSignatures.za_cape_voortrekkers,
    },
    voortrekkerJoinColumns,
    signal,
  )) {
    const row = readPerson();
    const id = row.chdr_id?.trim() ?? '';
    if (!id) continue;
    principals.set(id, {
      genealogicalNumber: row.genealogical_number?.trim() ?? '',
      surname: row.surname?.trim() ?? '',
      firstNames: row.first_names?.trim() ?? '',
      ward: row.ward?.trim() ?? '',
      district: row.district?.trim() ?? '',
      trekDate: row.trek_date?.trim() ?? '',
      trekParty: row.trek_party?.trim() ?? '',
      trekDestination: row.trek_destination?.trim() ?? '',
    });
  }

  const reader = createVoortrekkerMarriagesReader(principals, true);
  for await (const readMarriage of csvRows(
    zipMember(archive, marriagesMember),
    {
      name: marriagesMember,
      signature: capeColonyLayoutSignatures.za_cape_voortrekker_marriages,
    },
    reader.columns,
    signal,
  )) {
    yield reader.project(readMarriage(), cutoff);
  }
};

/** Reader for `runaways/runaways_persons.csv` (881 runaway notices, CC BY-NC-SA 4.0). */
export const runawaysReader: RowReader = rowReader(
  [
    'chdr_id',
    'newspaper',
    'publication_date',
    'name',
    'sex',
    'age',
    'flight_year',
    'flight_month',
    'time_absconded',
    'ethnic_descriptor',
    'presents_as',
    'physical_description',
    'other_description',
    'clothing',
    'items_taken',
    'skill_occupation',
    'intentions',
    'sightings',
    'location',
    'advertiser',
    'reward',
    'full_text',
  ],
  (read) => {
    const name = read('name');
    const advertiser = read('advertiser');
    if (!name && !advertiser) return;

    const parsedAdvertisers = parseRunawayAdvertisers(advertiser);
    const persons: Array<{ name: string; role: string }> = [];
    const parties: ProjectedParty[] = [];

    if (name) {
      persons.push({ name, role: 'runaway' });
      const runaway = parseRunawayName(name);
      parties.push({
        first: runaway.first,
        last: mergeTokens(runaway.last, mergeSurnames(...parsedAdvertisers.surnames)),
      });
    }
    if (advertiser) {
      persons.push({ name: advertiser, role: 'advertiser' });
      parties.push(...parsedAdvertisers.parties);
    }

    const { eventDate, flightDate } = parseRunawayDate(
      read('publication_date'),
      read('flight_year'),
      read('flight_month'),
    );
    const location = read('location');
    const sightings = read('sightings');
    const ethnicDescriptor = read('ethnic_descriptor');

    return {
      first: mergeTokens(...parties.map((party) => party.first)),
      last: mergeTokens(...parties.map((party) => party.last)),
      parties,
      place: wordsIndex(location, sightings, ethnicDescriptor),
      record: {
        record_type: 'runaway notice',
        persons,
        ...(eventDate && { event_date: eventDate }),
        ...(location && { event_place: location }),
        details: present({
          chdr_id: read('chdr_id'),
          newspaper: read('newspaper'),
          flight_date: capeDated(flightDate),
          time_absconded: read('time_absconded'),
          sex: formatSex(read('sex')),
          age: read('age'),
          ethnic_descriptor: ethnicDescriptor,
          presents_as: read('presents_as'),
          physical_description: read('physical_description'),
          other_description: read('other_description'),
          clothing: read('clothing'),
          items_taken: read('items_taken'),
          skill_occupation: read('skill_occupation'),
          intentions: read('intentions'),
          sightings,
          advertiser,
          reward: read('reward'),
          full_text: read('full_text'),
          doi: capeColonyDoi,
          source_doi: capeColonyRunawaysDoi,
          license: capeColonyRunawaysLicense,
          archival_source: capeColonyArchivalSources.za_cape_runaways,
        }),
      },
    };
  },
);

/** Reader for `petition1779/petition1779_signatories.csv` (404 signatories, fixed year 1779). */
export const petition1779Reader: RowReader = rowReader(
  ['chdr_id', 'name', 'name_suffix', 'rank', 'note'],
  (read) => {
    const name = read('name');
    if (!name) return;

    const nameSuffix = read('name_suffix');
    const { given, surname } = splitCapeName(name);
    const display = [name, nameSuffix].filter(Boolean).join(' ');

    return {
      first: nameTokens(given).join(' '),
      last: surnameIndex(surname),
      record: {
        record_type: 'petition',
        persons: [{ name: display, role: 'signatory' }],
        event_date: { raw: '1779', year: 1779 },
        details: present({
          chdr_id: read('chdr_id'),
          name_suffix: nameSuffix,
          rank: read('rank'),
          note: read('note'),
          doi: capeColonyDoi,
          license: capeColonyLicense,
          archival_source: capeColonyArchivalSources.za_cape_petition_1779,
        }),
      },
    };
  },
);

/** Map of all seven Cape Colony layout readers registered in `register-sources.ts`. */
export const capeColonyRowReaders: Readonly<Record<CapeColonyLayout, RowReader>> = {
  za_cape_opgaaf: opgaafReader,
  za_cape_almanacs: almanacsReader,
  za_cape_emancipation: emancipationReader,
  za_cape_voortrekkers: voortrekkersReader,
  za_cape_voortrekker_marriages: createVoortrekkerMarriagesReader(new Map(), false),
  za_cape_runaways: runawaysReader,
  za_cape_petition_1779: petition1779Reader,
};
