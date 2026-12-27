/**
 * @fileoverview End-to-end mirror projection, multi-party SQLite FTS, and integrity tests for all seven Cape Colony CHDR sources.
 * @module tests/mirror/cape-colony
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineMirror, type MirrorRow } from '@cyanheads/mcp-ts-core/mirror';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordPageSchema, recordSchema } from '../../src/services/genealogy/records.js';
import { formatData } from '../../src/services/genealogy/tool-fields.js';
import {
  type CapeColonyLayout,
  capeColonyArchive,
  capeColonyDoi,
  capeColonyLayoutSignatures,
  capeColonyLicense,
  capeColonyMembers,
  capeColonyRegion,
  capeColonyRunawaysDoi,
  capeColonyRunawaysLicense,
  parseVoortrekkerDate,
  splitCapeName,
} from '../../src/services/mirror/cape-colony/fields.js';
import {
  capeColonyRowReaders,
  emancipationExtraNotices,
  readVoortrekkerMarriagesRows,
} from '../../src/services/mirror/cape-colony/readers.js';
import {
  capeColonyFiles,
  capeColonyHooks,
  capeColonySeveralPlaces,
  capeColonySources,
  capeColonyTraits,
} from '../../src/services/mirror/cape-colony/sources.js';
import { csvRows } from '../../src/services/mirror/csv-rows.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import { executeSearchQuery } from '../../src/services/mirror/mirror-query-worker.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { sourceStore, verifyStore } from '../../src/services/mirror/mirror-store.js';
import { formatFileCheckpoint, toRecordRow } from '../../src/services/mirror/mirror-sync.js';
import { nameTokens } from '../../src/services/mirror/name-tokens.js';
import { publisherFileUrl } from '../../src/services/mirror/publisher-files.js';
import { zipMember } from '../../src/services/mirror/zip-member.js';
import { zip } from './archive-fixture.js';

const opgaafHeader = [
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
  'settler_children',
  'servants',
  'cattle_bull',
  'cattle_work',
  'cattle_calves',
  'slave_men',
  'cattle_cows',
  'settler_men',
  'settler_women',
  'slave_women',
  'slave_children',
  'sheep',
  'settler_sons',
  'settler_daughters',
  'cattle_heifers',
  'horses',
  'wheat_vol',
  'rye_vol',
  'barley_vol',
  'cattle',
  'settlers_died',
  'pigs',
  'vines',
  'goats',
  'slave_daughters',
  'slave_sons',
  'wine',
  'wheat_seed',
  'rye_seed',
  'barley_seed',
  'khoe_women',
  'khoe_daughters',
  'sheep_wether',
  'donkeys',
  'oat_vol',
  'carts',
  'khoe_men',
  'khoe_sons',
  'cattle_breeding',
  'prizenegro_men',
  'prizenegro_women',
  'prizenegro_sons',
  'prizenegro_daughters',
  'khoe_died',
  'slaves_died',
  'prizenegro_died',
  'prizenegro_born_male',
  'prizenegro_born_female',
  'khoe_died_male',
  'slaves_died_male',
  'prizenegro_died_male',
  'freeblack_men',
  'freeblack_women',
  'freeblack_sons',
  'freeblack_daughters',
  'brandy',
  'wagons',
  'settlers_born',
  'khoe_born',
  'freeblacks_born',
  'prizenegro_born',
  'slaves_born',
  'freeblacks_died',
  'horse_breeding',
  'sheep_breeding',
  'taxable_men',
  'taxable_women',
  'taxable_servants',
  'servant_coachman',
  'servant_personal',
  'servant_home',
  'white_men',
  'white_women',
  'coloured_men',
  'coloured_women',
  'workers_farm',
  'workers_factory',
  'workers_retail',
  'persons_born',
  'persons_died',
  'persons_married',
  'servant_men',
  'servant_women',
  'settlers_died_male',
  'settlers_died_female',
  'khoe_died_female',
  'slaves_died_female',
  'horse_work',
  'sheep_wool',
  'oat_seed',
  'land_owned_raw',
  'land_quitrent_raw',
  'land_loan_raw',
  'distance_owned_raw',
  'distance_loan_raw',
  'agricultural_use_loan_raw',
  'wagon_contribution_rixdollars',
  'wagon_contribution_skillings',
  'wagon_contribution_stuivers',
  'church_contribution_rixdollars',
  'church_contribution_skillings',
  'opgaaf_tax_rixdollars',
  'opgaaf_tax_skillings',
  'opgaaf_tax_stuivers',
  'khoe_in_service_men',
  'khoe_in_service_sons',
  'khoe_in_service_women',
  'khoe_in_service_daughters',
  'slave_in_service_men',
  'slave_in_service_sons',
  'slave_in_service_women',
  'slave_in_service_daughters',
  'opgaaf_tax_raw',
  'land_loan_places_raw',
  'land_quitrent_places_raw',
  'land_quitrent_morgen_raw',
  'land_quitrent_square_roods_raw',
  'distance_raw',
  'agricultural_use_raw',
] as const;

const almanacsHeader = [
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
] as const;

const emancipationHeader = [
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
] as const;

const voortrekkersHeader = [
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
] as const;

const voortrekkerMarriagesHeader = [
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

const runawaysHeader = [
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
] as const;

const petitionHeader = ['chdr_id', 'name', 'name_suffix', 'rank', 'note'] as const;

const headersByLayout: Readonly<Record<CapeColonyLayout, readonly string[]>> = {
  za_cape_opgaaf: opgaafHeader,
  za_cape_almanacs: almanacsHeader,
  za_cape_emancipation: emancipationHeader,
  za_cape_voortrekkers: voortrekkersHeader,
  za_cape_voortrekker_marriages: voortrekkerMarriagesHeader,
  za_cape_runaways: runawaysHeader,
  za_cape_petition_1779: petitionHeader,
};

function csvEscape(value: string): string {
  return /[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function encodeCsv(header: readonly string[], rows: readonly Record<string, string>[]): Buffer {
  const lines = [
    header.map(csvEscape).join(','),
    ...rows.map((row) => header.map((col) => csvEscape(row[col] ?? '')).join(',')),
  ];
  return Buffer.from(`${lines.join('\n')}\n`, 'utf8');
}

function buildFixtureZip(overrides?: Partial<Record<CapeColonyLayout, Buffer>>): Buffer {
  const members: Record<string, Uint8Array> = {
    [capeColonyMembers.za_cape_opgaaf]:
      overrides?.za_cape_opgaaf ??
      encodeCsv(opgaafHeader, [
        {
          chdr_id: 'OPG-ALB-1821-00004',
          district: 'Albany',
          year: '1821',
          source_folio: '1',
          entry_number_raw: '1',
          add_info: 'Image 5',
          sub_district: 'Albanien as aparte dist.',
          field_cornet: 'Onder-Bosjesmansrivier',
          names_men: 'Van der Merwe, Martinus',
          names_women: 'Van Rooyen, Johanna',
          farm_name: 'Rietfontein',
          settler_men: '1',
          settler_women: '1',
          settler_sons: '2',
          settler_daughters: '2',
          slave_men: '1',
          slave_women: '0',
          khoe_sons: '2',
        },
        {
          chdr_id: 'OPG-ALB-1822-00163',
          district: 'Albany',
          year: '1822',
          names_men: 'Delport, Izaak',
          names_women: 'Bezuyenhout, Sophia',
          farm_name: 'Palmietfonteyn',
          settler_men: '1',
          settler_women: '1',
        },
        {
          chdr_id: 'OPG-SWL-1830-00004',
          district: 'Swellendam',
          year: '1830',
          surname: 'Weste',
          given_names: 'John',
          settler_men: '1',
        },
        {
          chdr_id: 'OPG-CAP-1824-00099',
          district: 'Cape',
          year: '1824',
          names_men: 'Mostert, Nicolaas Everhardus; Laubscher, J. J. &',
          settler_men: '2',
        },
        {
          chdr_id: 'OPG-STB-1790-00010',
          district: 'Stellenbosch',
          year: '1790',
          names_men: 'Cam;pher, Jan',
        },
        {
          chdr_id: 'OPG-STB-1790-00011',
          district: 'Stellenbosch',
          year: '1790',
          names_men: 'ITEM: Oortman, onleesbaar; nagelate',
        },
        {
          chdr_id: 'OPG-ALB-1821-00024',
          district: 'Albany',
          year: '1821',
          add_info: 'de Wed.',
          names_women: 'Casparus, Maria F.',
          settler_women: '1',
        },
        // Unnamed declaration — must be dropped.
        {
          chdr_id: 'OPG-ALB-1821-00099',
          district: 'Albany',
          year: '1821',
          settler_men: '1',
        },
      ]),
    [capeColonyMembers.za_cape_almanacs]:
      overrides?.za_cape_almanacs ??
      encodeCsv(almanacsHeader, [
        {
          chdr_id: 'ALM-ACC-1813-00001',
          publication: 'African Court Calendar',
          year: '1813',
          surname: 'Wagner',
          first_names: 'J A',
          title: 'Widow',
          address: 'Plein Street',
          transcriber: '2029',
        },
        {
          chdr_id: 'ALM-ACC-1813-00013',
          publication: 'African Court Calendar',
          year: '1813',
          surname: 'de Villiers',
          first_names: 'David',
          title: 'Widow',
          address: 'Strand Street',
          transcriber: '2029',
        },
        {
          chdr_id: 'ALM-CAL-1863-01001',
          publication: 'Cape Almanac',
          year: '1863',
          surname: 'Lawton & Whitta',
          occupation: 'Merchants',
          address: 'High Street',
          section: 'Eastern Province',
          notes: 'Inhabitants of Grahamstown',
        },
        {
          chdr_id: 'ALM-TVL-1881-00012',
          publication: 'Transvaal Almanac',
          year: '1881',
          surname: 'Pretorius',
          first_names: 'Marthinus',
          erf_number: '42',
          section: 'Pretoria',
        },
        // Nameless row — must be dropped.
        {
          chdr_id: 'ALM-CAL-1863-99999',
          publication: 'Cape Almanac',
          year: '1863',
          address: 'Blank Row',
        },
      ]),
    [capeColonyMembers.za_cape_emancipation]:
      overrides?.za_cape_emancipation ??
      encodeCsv(emancipationHeader, [
        {
          chdr_id: 'EMA-00001',
          name: 'Flora, v Manon',
          age: '1',
          sex: 'F',
          occupation: 'child',
          origin: 'Cape',
          lbs_claim_number: '533',
          owner_surname: 'Botha',
          owner_given_names: 'Willem Christiaan',
          owner_minor: '0',
          owner_deceased: '0',
          place_a: 'Graaff-Reinet',
          valuation: '7.5',
          claim_compensation: '132.870833333333',
          district: 'Cape',
          comments: 'BPP=5',
        },
        {
          chdr_id: 'EMA-00002',
          name: 'Joachim',
          age: '40',
          sex: 'M',
          occupation: 'baker',
          origin: 'Mozambique',
          lbs_claim_number: '533',
          owner_surname: 'Botha',
          owner_given_names: 'Willem Christiaan',
          owner_minor: '0',
          owner_deceased: '0',
          place_a: 'Graaff-Reinet',
          valuation: '90',
          district: 'Cape',
        },
        {
          chdr_id: 'EMA-00021',
          name: 'Africa',
          age: '66',
          sex: 'M',
          occupation: 'wagon maker',
          origin: 'Cape',
          lbs_claim_number: '2392',
          owner_surname: 'Van Helsdingen',
          owner_given_names: 'Jan Michiel',
          owner_minor: '1',
          owner_deceased: '1',
          place_a: 'Swellendam',
          place_b: 'Overberg',
          claim_compensation: '209.383333333333',
          district: 'Swellendam',
        },
        // Sparse row with blank enslaved name (4 exist in full dataset), still searchable by owner.
        {
          chdr_id: 'EMA-99999',
          name: '',
          owner_surname: 'Smit',
          owner_given_names: 'Martin Johannes',
          owner_note: 'sv Nicolaas',
          owner_minor: '0',
          owner_deceased: '0',
          district: 'Albany',
        },
      ]),
    [capeColonyMembers.za_cape_voortrekkers]:
      overrides?.za_cape_voortrekkers ??
      encodeCsv(voortrekkersHeader, [
        {
          chdr_id: 'VTR-0001',
          genealogical_number: 'a1',
          surname: 'ALBACH',
          first_names: 'IZAK',
          birth_place: 'PARIS, FRANCE',
          death_place: 'DELAGOA BAY',
          death_date: '1838-05-02/1838-05-19',
          ward: 'BRAKRIVIER',
          district: 'SOMERSET',
          trek_date: '1835-09',
          trek_party: 'TREGARDT',
        },
        {
          chdr_id: 'VTR-0003',
          genealogical_number: 'b1c5d2',
          surname: 'ALBERTS',
          first_names: 'GERRIT ANDRIES (JACOBUS)',
          birth_date: '1804-11-28/1804-11-29',
          baptism_place: 'GRAAFF-REINETT',
          baptism_date: '1805-05-12',
          death_place: 'KROONSTAD',
          death_date: '1866-12-07',
          ward: 'BRAKRIVIER',
          district: 'SOMERSET',
          trek_date: '1837-04',
          trek_destination: 'OVS',
        },
        {
          chdr_id: 'VTR-0010',
          genealogical_number: 'b2c10',
          surname: 'BADENHORST',
          first_names: 'LOURENS SR',
          birth_date: '1775-10-30',
          death_date: '1854',
          ward: 'ONDERDUIWENHOKS RIVER',
          district: 'SWELLENDAM',
          trek_date: '1837-04',
          trek_party: 'P.L. UYS',
          trek_destination: 'NATAL',
        },
        {
          chdr_id: 'VTR-0689',
          genealogical_number: 'b1',
          surname: 'BOTHA',
          first_names: 'PIETER',
          birth_date: 'CA 1813',
          death_date: '1976-05-28',
          trek_date: '1939-10/1841-05',
          district: 'CRADOCK',
        },
        {
          chdr_id: 'VTR-1028',
          genealogical_number: 'b2',
          surname: 'PRETORIUS',
          first_names: 'JAN',
          birth_date: '2019/01/1917',
          death_date: 'BEFORE 1928',
          trek_date: 'LATE 18',
          district: 'GRAAFF-REINET',
        },
      ]),
    [capeColonyMembers.za_cape_voortrekker_marriages]:
      overrides?.za_cape_voortrekker_marriages ??
      encodeCsv(voortrekkerMarriagesHeader, [
        {
          chdr_id: 'VTR-0001-M1',
          principal_chdr_id: 'VTR-0001',
          marriage_order: '1',
          marriage_place: 'BEAUFORT WEST',
          marriage_date: '1821-12-02',
          spouse_first_names: 'MAGDALENA MARIA',
          spouse_surname: 'LUCAS',
          spouse_death_place: 'DELAGOA BAY',
          spouse_death_date: '1838-05-20/1838-06-16',
        },
        {
          chdr_id: 'VTR-0003-M1',
          principal_chdr_id: 'VTR-0003',
          marriage_order: '1',
          marriage_place: 'CRADOCK',
          marriage_date: '1825-10-08',
          spouse_first_names: 'HESTER CECILIA MAGDALENA',
          spouse_surname: 'OLIVIER',
        },
        // Principal with blank spouse names (real row VTR-0010-M3) — retained via joined principal.
        {
          chdr_id: 'VTR-0010-M3',
          principal_chdr_id: 'VTR-0010',
          marriage_order: '3',
          marriage_date: '1830-07-13',
        },
        // Excel date anomaly & out-of-range death date — stay in raw only.
        {
          chdr_id: 'VTR-0689-M1',
          principal_chdr_id: 'VTR-0689',
          marriage_order: '1',
          marriage_place: 'SOMERSET',
          marriage_date: 'EXCEL DATE 2012-09-13',
          spouse_first_names: 'ANNA',
          spouse_surname: 'DU TOIT',
          spouse_death_date: 'EXCEL DATE 1969-05-07',
        },
      ]),
    [capeColonyMembers.za_cape_runaways]:
      overrides?.za_cape_runaways ??
      encodeCsv(runawaysHeader, [
        {
          chdr_id: 'RUN-ZA-001',
          newspaper: 'De Zuid Afrikaan',
          publication_date: '1830-04-23',
          name: 'Solomon',
          sex: 'M',
          location: 'Wolvefontein, Stellenbosch',
          advertiser: 'Neethling JH',
          full_text:
            'NOTICE: Two Boys, one named Solomon, belonging to Mr J.H. Neethling, absconded.',
        },
        // Sparse companion row with blank full_text / age / reward.
        {
          chdr_id: 'RUN-ZA-002',
          newspaper: 'De Zuid Afrikaan',
          publication_date: '1830-04-23',
          name: 'Jeffie',
          sex: 'M',
          location: 'Wolvefontein, Stellenbosch',
          advertiser: 'Marais P',
        },
        {
          chdr_id: 'RUN-ZA-009',
          newspaper: 'De Zuid Afrikaan',
          publication_date: '1830-07-30',
          name: 'Christina van de Kaap',
          sex: 'F',
          flight_year: '1830',
          flight_month: '7',
          time_absconded: '1w',
          ethnic_descriptor: 'Cape',
          physical_description: 'yellow complexion, spots on face',
          location: 'Stellenbosch',
          advertiser: 'Victor JD',
          full_text: 'RAN-AWAY, from Stellenbosch, the female Slave, named Christina.',
        },
        {
          chdr_id: 'RUN-ZA-010',
          newspaper: 'De Zuid Afrikaan',
          publication_date: '1830-07-30',
          name: 'Roelof',
          sex: 'M',
          flight_year: '1830',
          flight_month: '7',
          ethnic_descriptor: 'Malabar',
          location: 'Bokkeveld',
          advertiser: 'Van der Merwe, SJ (De Wit DJ qq)',
          reward: '25 Rds',
        },
        {
          chdr_id: 'RUN-ZA-012',
          newspaper: 'De Zuid Afrikaan',
          publication_date: '1830-08-13',
          name: 'Saul of Mozambique',
          sex: 'M',
          age: '28',
          flight_year: '1829',
          flight_month: '4',
          ethnic_descriptor: 'Mozambique',
          skill_occupation: 'Carpenter',
          location: 'Muizekraal; Langeberg; Swellendam',
          advertiser: 'Cloete C',
          reward: '50 Rds',
        },
        // Missing publication_date falls back to flight_year/flight_month.
        {
          chdr_id: 'RUN-GG-999',
          newspaper: 'Government Gazette',
          publication_date: '',
          name: 'Thomas',
          sex: 'M',
          flight_year: '1834',
          flight_month: '11',
          location: 'Cape Town',
          advertiser: 'Van Breda JA',
        },
      ]),
    [capeColonyMembers.za_cape_petition_1779]:
      overrides?.za_cape_petition_1779 ??
      encodeCsv(petitionHeader, [
        { chdr_id: 'PET-001', name: 'Cornelis Van Der Poel', rank: 'Burgerraad' },
        { chdr_id: 'PET-002', name: 'Christiaan George Maasdorp', rank: 'Burgerraad' },
        {
          chdr_id: 'PET-005',
          name: 'Jan De Villiers',
          name_suffix: 'Jan Pietersz',
          rank: 'Heemraad',
        },
        { chdr_id: 'PET-006', name: 'Joost Rijnhard Van As', rank: 'Heemraad' },
        { chdr_id: 'PET-021', name: 'Pieter Du Toit', rank: 'Burger', note: 'signed with x' },
        { chdr_id: 'PET-022', name: 'Francois Le Roux', rank: 'Burger' },
        { chdr_id: 'PET-023', name: 'Pieter La Grange', rank: 'Burger' },
        { chdr_id: 'PET-024', name: 'Hendrik Ter Blanche', rank: 'Burger' },
        { chdr_id: 'PET-025', name: 'Willem Ten Cate', rank: 'Burger' },
        { chdr_id: 'PET-026', name: 'Jan Van Den Berg', rank: 'Burger' },
      ]),
  };
  return zip(members);
}

function chunksOf(buffer: Buffer): AsyncIterable<Uint8Array> {
  return (async function* () {
    const mid = Math.floor(buffer.length / 2);
    yield buffer.subarray(0, mid);
    yield buffer.subarray(mid);
  })();
}

function firstExpr(name: string): string {
  return nameTokens(name)
    .map((token) => `first_name : "${token}"`)
    .join(' AND ');
}

function lastExpr(name: string): string {
  const tokens = nameTokens(name);
  const words = tokens.map((token) => `last_name : "${token}"`).join(' AND ');
  return tokens.length > 1 ? `((${words}) OR last_name : "${tokens.join('')}")` : words;
}

function placeExpr(place: string, multiPlace = true): string {
  return (multiPlace ? place.split(',') : [place])
    .map(nameTokens)
    .filter((tokens) => tokens.length > 0)
    .map((tokens) => `place : "${tokens.join(' ')}"`)
    .join(' AND ');
}

async function buildCapeStore(
  dir: string,
  layout: CapeColonyLayout,
  archive: Buffer,
): Promise<{ dbPath: string; total: number }> {
  const dbPath = join(dir, `${layout}.sqlite`);
  const hook = capeColonyHooks.get(layout);
  const multiParty = hook?.multiParty ?? false;
  const store = sourceStore(dbPath, { multiParty });
  const signal = new AbortController().signal;
  const md5 = createHash('md5').update(archive).digest('hex');
  const file: MirrorFile = {
    source: layout,
    item: capeColonyArchive.item,
    page: capeColonyArchive.page,
    name: capeColonyArchive.name,
    date: capeColonyArchive.date,
    bytes: archive.length,
    md5,
    layout: 'african_names',
    members: [capeColonyMembers[layout]],
  };

  let total = 0;
  try {
    const mirror = defineMirror({
      name: layout,
      store,
      async *sync() {
        const rows: MirrorRow[] = [];
        let input = 0;
        let accepted = 0;
        if (hook?.readFileRows) {
          for await (const projected of hook.readFileRows(file, chunksOf(archive), {
            auxiliaryFiles: [],
            cutoff: undefined,
            fileIndex: 0,
            kind: capeColonySources.find((s) => s.id === layout)?.kind ?? 'other',
            signal,
            store,
          })) {
            input++;
            if (projected) {
              accepted++;
              rows.push(toRecordRow(0, input, projected, multiParty));
            }
          }
        } else {
          const reader = capeColonyRowReaders[layout];
          const member = capeColonyMembers[layout];
          for await (const read of csvRows(
            zipMember(archive, member),
            { name: member, signature: capeColonyLayoutSignatures[layout] },
            reader.columns,
            signal,
          )) {
            input++;
            const projected = reader.project(read(), undefined);
            if (projected) {
              accepted++;
              rows.push(toRecordRow(0, input, projected, multiParty));
            }
          }
        }
        yield {
          records: rows,
          cursor: JSON.stringify({ file: 1, ordinal: 0, accepted: 0 }),
          checkpoint: formatFileCheckpoint([{ input, accepted }]),
        };
      },
    });
    await mirror.runSync({ mode: 'init', signal });
    total = await store.count();
    await verifyStore(store, layout, total, true);
  } finally {
    await store.close();
  }
  return { dbPath, total };
}

describe('Cape Colony CHDR mirror sources (#68)', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'genealogy-cape-colony-'));
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('registers all seven descriptors, files, traits, hooks, layout SHA-256s, and ZA region metadata cleanly', () => {
    expect(capeColonySources).toHaveLength(7);
    expect(capeColonyFiles).toHaveLength(7);
    expect(capeColonyTraits).toHaveLength(7);
    expect(Object.keys(capeColonyLayoutSignatures)).toHaveLength(7);
    expect(Object.keys(capeColonyRowReaders)).toHaveLength(7);

    // Every reviewed header matches its verified SHA-256 layout signature.
    for (const [layout, header] of Object.entries(headersByLayout) as [
      CapeColonyLayout,
      readonly string[],
    ][]) {
      const actual = createHash('sha256').update(JSON.stringify(header)).digest('hex');
      expect(actual, layout).toBe(capeColonyLayoutSignatures[layout]);
    }

    // All 7 sources share the single verified Zenodo v1.2 archive URL, ZA country, and safe region list.
    for (const file of capeColonyFiles) {
      expect(publisherFileUrl(file).href).toBe(
        'https://zenodo.org/records/23935169/files/leapstellenbosch/cape-historical-data-v1.2.zip',
      );
      expect(file.bytes).toBe(32_870_356);
      expect(file.md5).toBe('4c26aab6a0560beefcf3740aa5a840f5');
      expect(file.date).toBe('2026-11-04');
      expect(file.page).toBe('https://zenodo.org/records/23935169');
    }

    for (const source of capeColonySources) {
      expect(source.country).toEqual(['ZA']);
      expect(source.access).toBe('mirror');
      expect(source.url).toBe('https://zenodo.org/records/23935169');
      expect(source.description).toContain(capeColonyDoi);
    }

    // Region list strips Cape Colony / Cape of Good Hope + South Africa (ZA) but NEVER bare `CAPE`.
    expect(new Intl.DisplayNames(['en'], { type: 'region' }).of('ZA')).toBe('South Africa');
    expect(capeColonyRegion).toEqual(['CAPE COLONY', 'CAPE OF GOOD HOPE']);
    expect(capeColonyRegion).not.toContain('CAPE');

    for (const [id, trait] of capeColonyTraits) {
      expect(trait.historical, id).toBe(false);
      expect(trait.region, id).toEqual(capeColonyRegion);
      expect(trait.pageLimit, id).toBeGreaterThanOrEqual(500);
      expect(trait.pageLimit, id).toBeLessThanOrEqual(2000);
    }

    expect(capeColonySeveralPlaces).toEqual([
      'za_cape_opgaaf',
      'za_cape_almanacs',
      'za_cape_emancipation',
      'za_cape_voortrekkers',
      'za_cape_voortrekker_marriages',
      'za_cape_runaways',
    ]);
    expect(capeColonyHooks.get('za_cape_opgaaf')?.multiParty).toBe(true);
    expect(capeColonyHooks.get('za_cape_emancipation')?.multiParty).toBe(true);
    expect(capeColonyHooks.get('za_cape_voortrekker_marriages')?.multiParty).toBe(true);
    expect(capeColonyHooks.get('za_cape_voortrekker_marriages')?.readFileRows).toBe(
      readVoortrekkerMarriagesRows,
    );
    expect(capeColonyHooks.get('za_cape_runaways')?.multiParty).toBe(true);
  });

  it('parses za_cape_opgaaf (men/women, disjoint surname/given_names, unnamed drop, same-party FTS isolation, places & counts)', async () => {
    const archive = buildFixtureZip();
    const { dbPath, total } = await buildCapeStore(workDir, 'za_cape_opgaaf', archive);
    // 8 input rows, 1 unnamed row dropped -> 7 retained.
    expect(total).toBe(7);

    // Same-party match for man and woman succeeds.
    const manHit = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('Martinus')} AND ${lastExpr('Van der Merwe')}`,
      limit: 10,
      offset: 0,
    });
    expect(manHit.total).toBe(1);
    const manRecord = recordSchema.parse(JSON.parse(manHit.rows[0]!.body));
    expect(manRecord.persons).toEqual([
      { name: 'Martinus Van der Merwe', role: 'man' },
      { name: 'Johanna Van Rooyen', role: 'woman' },
    ]);
    expect(manRecord.event_date).toEqual({ raw: '1821', year: 1821 });
    expect(manRecord.event_place).toBe('Rietfontein, Albany');
    expect(manRecord.details).toMatchObject({
      chdr_id: 'OPG-ALB-1821-00004',
      district: 'Albany',
      sub_district: 'Albanien as aparte dist.',
      field_cornet: 'Onder-Bosjesmansrivier',
      farm_name: 'Rietfontein',
      doi: capeColonyDoi,
      license: capeColonyLicense,
      household: {
        settler_men: 1,
        settler_women: 1,
        settler_sons: 2,
        settler_daughters: 2,
        slave_men: 1,
        slave_women: 0,
        khoe_sons: 2,
      },
    });
    // Blank columns stay absent; explicit 0 is preserved.
    expect(manRecord.details.household).not.toHaveProperty('servants');

    const womanHit = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('Sophia')} AND ${lastExpr('Bezuyenhout')}`,
      limit: 10,
      offset: 0,
    });
    expect(womanHit.total).toBe(1);

    // Cross-party MUST return 0 (man's given name + woman's surname, and vice versa).
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Martinus')} AND ${lastExpr('Van Rooyen')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Izaak')} AND ${lastExpr('Bezuyenhout')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);

    // Multi-person `;` cell keeps parties isolated (`Nicolaas` + `Mostert` hits; `Nicolaas` + `Laubscher` misses).
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Nicolaas')} AND ${lastExpr('Mostert')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Nicolaas')} AND ${lastExpr('Laubscher')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);

    // Disjoint surname/given_names row (Swellendam 1830: John Weste) is indexed and searchable.
    const disjoint = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('John')} AND ${lastExpr('Weste')}`,
      match: placeExpr('Swellendam'),
      yearFrom: 1830,
      yearTo: 1830,
      limit: 10,
      offset: 0,
    });
    expect(disjoint.total).toBe(1);
    expect(JSON.parse(disjoint.rows[0]!.body)).toMatchObject({
      persons: [{ name: 'John Weste', role: 'taxpayer' }],
      details: { chdr_id: 'OPG-SWL-1830-00004' },
    });

    // Interior semicolon (`Cam;pher, Jan`) matches joined surname `Campher`, and `ITEM:` prefix strips cleanly.
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Jan')} AND ${lastExpr('Campher')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);
    expect(
      executeSearchQuery({ path: dbPath, match: lastExpr('Oortman'), limit: 10, offset: 0 }).total,
    ).toBe(1);

    // Place matches across district, sub_district, field_cornet, and farm_name (comma-separated).
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Martinus')} AND ${lastExpr('Van der Merwe')}`,
        match: placeExpr('Rietfontein, Onder-Bosjesmansrivier, Albany'),
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);

    // Boundary: pagination cap slices deterministically and offset past the end returns empty rows.
    const page1 = executeSearchQuery({
      path: dbPath,
      match: placeExpr('Albany'),
      limit: 2,
      offset: 0,
    });
    const page2 = executeSearchQuery({
      path: dbPath,
      match: placeExpr('Albany'),
      limit: 2,
      offset: 2,
    });
    expect(page1.total).toBe(3);
    expect(page1.rows).toHaveLength(2);
    expect(page2.total).toBe(3);
    expect(page2.rows).toHaveLength(1);
    const pastEnd = executeSearchQuery({
      path: dbPath,
      match: lastExpr('Van der Merwe'),
      limit: 5,
      offset: 10,
    });
    expect(pastEnd).toEqual({ total: 1, rows: [] });
  });

  it('parses za_cape_almanacs and indexes address, section, publication, and notes town headings', async () => {
    const archive = buildFixtureZip();
    const { dbPath, total } = await buildCapeStore(workDir, 'za_cape_almanacs', archive);
    // 5 input rows, 1 nameless row dropped -> 4 retained.
    expect(total).toBe(4);

    // Town heading inside `notes` (`Inhabitants of Grahamstown`) and `section` (`Eastern Province`).
    const grahamstown = executeSearchQuery({
      path: dbPath,
      match: `${lastExpr('Lawton')} AND ${placeExpr('Grahamstown, Eastern Province')}`,
      limit: 10,
      offset: 0,
    });
    expect(grahamstown.total).toBe(1);
    const rec = recordSchema.parse(JSON.parse(grahamstown.rows[0]!.body));
    expect(rec).toMatchObject({
      record_type: 'directory',
      persons: [{ name: 'Lawton & Whitta', role: 'resident' }],
      event_date: { raw: '1863', year: 1863 },
      event_place: 'High Street, Eastern Province',
      details: {
        chdr_id: 'ALM-CAL-1863-01001',
        publication: 'Cape Almanac',
        notes: 'Inhabitants of Grahamstown',
        doi: capeColonyDoi,
      },
    });

    // Publication title (`Transvaal Almanac`) matches under `place`.
    expect(
      executeSearchQuery({
        path: dbPath,
        match: `${lastExpr('Pretorius')} AND ${placeExpr('Transvaal')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);

    // Multi-word Dutch surname matches joined and spaced forms + street address.
    expect(
      executeSearchQuery({
        path: dbPath,
        match: `${firstExpr('David')} AND ${lastExpr('deVilliers')} AND ${placeExpr('Strand Street')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);
  });

  it('parses za_cape_emancipation (enslaved name, owner surname, combined match, per-claim compensation note, bare Cape district)', async () => {
    const archive = buildFixtureZip();
    const { dbPath, total } = await buildCapeStore(workDir, 'za_cape_emancipation', archive);
    expect(total).toBe(4);

    // 1. Enslaved name via first_name and via last_name.
    expect(
      executeSearchQuery({ path: dbPath, match: firstExpr('Joachim'), limit: 10, offset: 0 }).total,
    ).toBe(1);
    expect(
      executeSearchQuery({ path: dbPath, match: lastExpr('Joachim'), limit: 10, offset: 0 }).total,
    ).toBe(1);

    // 2. Owner surname alone matches all rows owned by Botha.
    expect(
      executeSearchQuery({ path: dbPath, match: lastExpr('Botha'), limit: 10, offset: 0 }).total,
    ).toBe(2);

    // 3. Enslaved name + owner surname together (`Flora` + `Botha`) matches on multi-party store!
    const floraBotha = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('Flora')} AND ${lastExpr('Botha')}`,
      yearFrom: 1834,
      yearTo: 1834,
      limit: 10,
      offset: 0,
    });
    expect(floraBotha.total).toBe(1);
    const floraRecord = recordSchema.parse(JSON.parse(floraBotha.rows[0]!.body));
    expect(floraRecord).toMatchObject({
      record_type: 'emancipation register',
      event_date: { raw: '1834', year: 1834 },
      persons: [
        { name: 'Flora, v Manon', role: 'enslaved person' },
        { name: 'Willem Christiaan Botha', role: 'slaveholder' },
      ],
      details: {
        chdr_id: 'EMA-00001',
        age: '1',
        sex: 'female',
        occupation: 'child',
        origin: 'Cape',
        owner: 'Willem Christiaan Botha',
        district: 'Cape',
        place_a: 'Graaff-Reinet',
        lbs_claim_number: '533',
        claim_compensation: '132.870833333333',
        claim_compensation_scope: 'per claim (not per person)',
        doi: capeColonyDoi,
      },
    });
    expect(floraRecord.details).not.toHaveProperty('owner_minor');
    expect(floraRecord.details).not.toHaveProperty('owner_deceased');

    // Per-claim compensation extraNotice fires when claim_compensation is present and stays silent when absent.
    expect(
      emancipationExtraNotices({ source: 'za_cape_emancipation', limit: 10, offset: 0 }, [
        floraRecord,
      ]),
    ).toEqual([
      'claim_compensation is the award for the entire compensation claim (lbs_claim_number), not for an individual person; do not sum across rows.',
    ]);
    const joachimRow = executeSearchQuery({
      path: dbPath,
      match: firstExpr('Joachim'),
      limit: 10,
      offset: 0,
    });
    const joachimRecord = recordSchema.parse(JSON.parse(joachimRow.rows[0]!.body));
    expect(joachimRecord.details).not.toHaveProperty('claim_compensation_scope');
    expect(
      emancipationExtraNotices({ source: 'za_cape_emancipation', limit: 10, offset: 0 }, [
        joachimRecord,
      ]),
    ).toEqual([]);

    // 4. Owner full name matches; inverted owner first + enslaved name (`Willem` + `Flora`) MUST miss.
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Willem')} AND ${lastExpr('Botha')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(2);
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Willem')} AND ${lastExpr('Flora')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);

    // 5. Bare `Cape` filters to Cape district/origin rows without matching Albany-only Smit row.
    const capeDistrict = executeSearchQuery({
      path: dbPath,
      match: `${lastExpr('Smit')} AND ${placeExpr('Cape')}`,
      limit: 10,
      offset: 0,
    });
    expect(capeDistrict.total).toBe(0);
    const smitAlbany = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('Martin')} AND ${lastExpr('Smit')}`,
      match: placeExpr('Albany'),
      limit: 10,
      offset: 0,
    });
    expect(smitAlbany.total).toBe(1);

    // 6. owner_minor / owner_deceased flags and place_b (`Overberg`) project cleanly.
    const helsdingen = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('Africa')} AND ${lastExpr('Van Helsdingen')}`,
      match: placeExpr('Overberg, Swellendam'),
      limit: 10,
      offset: 0,
    });
    expect(helsdingen.total).toBe(1);
    expect(JSON.parse(helsdingen.rows[0]!.body).details).toMatchObject({
      owner_minor: true,
      owner_deceased: true,
      place_a: 'Swellendam',
      place_b: 'Overberg',
    });
  });

  it('parses za_cape_voortrekkers with birth_year filtering, date bounds [1740, 1925], and anomaly isolation', async () => {
    // Unit-check Voortrekker date edge cases directly.
    expect(parseVoortrekkerDate('1740-01-01')).toEqual({
      raw: '1740-01-01',
      year: 1740,
      month: 1,
      day: 1,
    });
    expect(parseVoortrekkerDate('1925-12-31')).toEqual({
      raw: '1925-12-31',
      year: 1925,
      month: 12,
      day: 31,
    });
    expect(parseVoortrekkerDate('1739-12-31')).toEqual({ raw: '1739-12-31' });
    expect(parseVoortrekkerDate('1926-01-01')).toEqual({ raw: '1926-01-01' });
    expect(parseVoortrekkerDate('EXCEL DATE 2012-09-13')).toEqual({
      raw: 'EXCEL DATE 2012-09-13',
    });
    expect(parseVoortrekkerDate('EXCEL DATE 1838-05-07')).toEqual({
      raw: 'EXCEL DATE 1838-05-07',
    });
    expect(parseVoortrekkerDate('1939-10/1841-05')).toEqual({ raw: '1939-10/1841-05' });
    expect(parseVoortrekkerDate('2019/01/1917')).toEqual({ raw: '2019/01/1917' });
    expect(parseVoortrekkerDate('BEFORE 1928')).toEqual({ raw: 'BEFORE 1928' });
    expect(parseVoortrekkerDate('115/07/1821')).toEqual({ raw: '115/07/1821' });
    expect(parseVoortrekkerDate("EARLY 1840'S")).toEqual({
      raw: "EARLY 1840'S",
      status: 'approximate',
    });
    expect(parseVoortrekkerDate('1845-01/1846-05')).toEqual({
      raw: '1845-01/1846-05',
      status: 'range',
    });
    expect(parseVoortrekkerDate('1838-06-01/1838-05-01')).toEqual({
      raw: '1838-06-01/1838-05-01',
    });
    expect(parseVoortrekkerDate('1804-11-28/1804-11-29')).toEqual({
      raw: '1804-11-28/1804-11-29',
      year: 1804,
      month: 11,
      status: 'range',
    });
    expect(parseVoortrekkerDate('CA 1813')).toEqual({
      raw: 'CA 1813',
      year: 1813,
      status: 'approximate',
    });
    expect(parseVoortrekkerDate('04 OR 05/1838')).toEqual({
      raw: '04 OR 05/1838',
      year: 1838,
      status: 'uncertain',
    });

    const archive = buildFixtureZip();
    const { dbPath, total } = await buildCapeStore(workDir, 'za_cape_voortrekkers', archive);
    expect(total).toBe(5);

    // birth_year_from/birth_year_to filters via json_extract on details.birth_date.year (including same-year ranges).
    const alberts = executeSearchQuery({
      path: dbPath,
      match: `${lastExpr('Alberts')} AND ${placeExpr('Somerset, OVS')}`,
      birthYearFrom: 1804,
      birthYearTo: 1804,
      yearFrom: 1837,
      yearTo: 1837,
      limit: 10,
      offset: 0,
    });
    expect(alberts.total).toBe(1);
    expect(JSON.parse(alberts.rows[0]!.body).details).toMatchObject({
      chdr_id: 'VTR-0003',
      birth_date: { raw: '1804-11-28/1804-11-29', year: 1804, month: 11, status: 'range' },
    });

    // Out-of-range dates stay in raw only and NEVER match year/birth_year filters.
    const bothaRow = executeSearchQuery({
      path: dbPath,
      match: lastExpr('Botha'),
      limit: 10,
      offset: 0,
    });
    expect(bothaRow.total).toBe(1);
    const bothaRec = recordSchema.parse(JSON.parse(bothaRow.rows[0]!.body));
    expect(bothaRec.event_date).toEqual({ raw: '1939-10/1841-05' });
    expect(bothaRec.details.death_date).toEqual({ raw: '1976-05-28' });
    expect(
      executeSearchQuery({
        path: dbPath,
        match: lastExpr('Botha'),
        yearFrom: 1800,
        yearTo: 2025,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);
    expect(
      executeSearchQuery({
        path: dbPath,
        match: lastExpr('Pretorius'),
        birthYearFrom: 1900,
        birthYearTo: 2025,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);
  });

  it('joins za_cape_voortrekker_marriages from voortrekkers_persons.csv in the same zip, enforces same-party isolation, and rejects orphans', async () => {
    const archive = buildFixtureZip();
    const { dbPath, total } = await buildCapeStore(
      workDir,
      'za_cape_voortrekker_marriages',
      archive,
    );
    expect(total).toBe(4);

    // Same-party match for joined principal trekker AND for spouse.
    const trekkerHit = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('Izak')} AND ${lastExpr('Albach')}`,
      match: placeExpr('Beaufort West, Somerset'),
      yearFrom: 1821,
      yearTo: 1821,
      limit: 10,
      offset: 0,
    });
    expect(trekkerHit.total).toBe(1);
    const marriageRec = recordSchema.parse(JSON.parse(trekkerHit.rows[0]!.body));
    expect(marriageRec).toMatchObject({
      record_type: 'marriage',
      persons: [
        { name: 'IZAK ALBACH', role: 'trekker' },
        { name: 'MAGDALENA MARIA LUCAS', role: 'spouse' },
      ],
      event_date: { raw: '1821-12-02', year: 1821, month: 12, day: 2 },
      event_place: 'BEAUFORT WEST',
      details: {
        chdr_id: 'VTR-0001-M1',
        principal_chdr_id: 'VTR-0001',
        marriage_order: 1,
        principal_genealogical_number: 'a1',
        principal_ward: 'BRAKRIVIER',
        principal_district: 'SOMERSET',
        principal_trek_party: 'TREGARDT',
        spouse_death_date: { raw: '1838-05-20/1838-06-16', year: 1838, status: 'range' },
        doi: capeColonyDoi,
      },
    });

    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Magdalena')} AND ${lastExpr('Lucas')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);

    // Cross-party MUST return 0!
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Izak')} AND ${lastExpr('Lucas')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Magdalena')} AND ${lastExpr('Albach')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);

    // Blank spouse row (VTR-0010-M3) still resolves via joined principal trekker.
    const blankSpouse = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('Lourens')} AND ${lastExpr('Badenhorst')}`,
      yearFrom: 1830,
      yearTo: 1830,
      limit: 10,
      offset: 0,
    });
    expect(blankSpouse.total).toBe(1);
    expect(JSON.parse(blankSpouse.rows[0]!.body).persons).toEqual([
      { name: 'LOURENS SR BADENHORST', role: 'trekker' },
    ]);

    // EXCEL DATE anomaly stays in raw only and never matches year filters.
    const excelRow = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('Anna')} AND ${lastExpr('Du Toit')}`,
      limit: 10,
      offset: 0,
    });
    expect(excelRow.total).toBe(1);
    const excelRec = recordSchema.parse(JSON.parse(excelRow.rows[0]!.body));
    expect(excelRec.event_date).toEqual({ raw: 'EXCEL DATE 2012-09-13' });
    expect(excelRec.details.spouse_death_date).toEqual({ raw: 'EXCEL DATE 1969-05-07' });
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Anna')} AND ${lastExpr('Du Toit')}`,
        yearFrom: 1700,
        yearTo: 2025,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);

    // Orphan principal_chdr_id fails closed with SourceIdentityError.
    const orphanZip = buildFixtureZip({
      za_cape_voortrekker_marriages: encodeCsv(voortrekkerMarriagesHeader, [
        {
          chdr_id: 'VTR-9999-M1',
          principal_chdr_id: 'VTR-9999',
          marriage_order: '1',
          spouse_first_names: 'ANNA',
          spouse_surname: 'SMIT',
        },
      ]),
    });
    await expect(
      buildCapeStore(workDir, 'za_cape_voortrekker_marriages', orphanZip),
    ).rejects.toThrow(SourceIdentityError);
  });

  it('parses za_cape_runaways (single-word, epithets, advertisers, flight_date fallback, CC BY-NC-SA 4.0 & Dataverse DOI)', async () => {
    const archive = buildFixtureZip();
    const { dbPath, total } = await buildCapeStore(workDir, 'za_cape_runaways', archive);
    expect(total).toBe(6);

    // Single-word runaway matches both first_name and last_name, plus runaway + advertiser surname.
    expect(
      executeSearchQuery({ path: dbPath, match: firstExpr('Solomon'), limit: 10, offset: 0 }).total,
    ).toBe(1);
    expect(
      executeSearchQuery({ path: dbPath, match: lastExpr('Solomon'), limit: 10, offset: 0 }).total,
    ).toBe(1);
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('Solomon')} AND ${lastExpr('Neethling')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);

    // Origin epithets (`van de Kaap`, `of Mozambique`) match under both first_name and last_name.
    const christina = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('Christina')} AND ${lastExpr('van de Kaap')}`,
      match: placeExpr('Stellenbosch'),
      limit: 10,
      offset: 0,
    });
    expect(christina.total).toBe(1);
    const christinaRec = recordSchema.parse(JSON.parse(christina.rows[0]!.body));
    expect(christinaRec).toMatchObject({
      record_type: 'runaway notice',
      event_date: { raw: '1830-07-30', year: 1830, month: 7, day: 30 },
      event_place: 'Stellenbosch',
      details: {
        chdr_id: 'RUN-ZA-009',
        newspaper: 'De Zuid Afrikaan',
        sex: 'female',
        ethnic_descriptor: 'Cape',
        advertiser: 'Victor JD',
        flight_date: { raw: '1830-07', year: 1830, month: 7 },
        license: capeColonyRunawaysLicense,
        source_doi: capeColonyRunawaysDoi,
        doi: capeColonyDoi,
      },
    });
    expect(String(christinaRec.details.archival_source)).toContain('10.7910/DVN/R1IAFM');

    const saul = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('Saul')} AND ${lastExpr('Mozambique')}`,
      match: placeExpr('Swellendam'),
      limit: 10,
      offset: 0,
    });
    expect(saul.total).toBe(1);
    expect(JSON.parse(saul.rows[0]!.body).details).toMatchObject({
      age: '28',
      skill_occupation: 'Carpenter',
      reward: '50 Rds',
      license: 'CC BY-NC-SA 4.0',
      source_doi: '10.7910/DVN/R1IAFM',
    });

    // Advertiser party matching (compact initials `JH` AND spaced `J H`, plus parenthetical `De Wit DJ qq`).
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('JH')} AND ${lastExpr('Neethling')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('J H')} AND ${lastExpr('Neethling')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('SJ')} AND ${lastExpr('Van der Merwe')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('DJ')} AND ${lastExpr('De Wit')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);
    // Cross-advertiser and inverted advertiser-first + runaway-name MUST return 0!
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('SJ')} AND ${lastExpr('De Wit')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);
    expect(
      executeSearchQuery({
        path: dbPath,
        partyMatch: `${firstExpr('JH')} AND ${lastExpr('Solomon')}`,
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(0);

    // Sparse companion row (RUN-ZA-002) omits absent optional fields cleanly.
    const jeffie = executeSearchQuery({
      path: dbPath,
      match: firstExpr('Jeffie'),
      limit: 10,
      offset: 0,
    });
    expect(jeffie.total).toBe(1);
    const jeffieDetails = JSON.parse(jeffie.rows[0]!.body).details as Record<string, unknown>;
    expect(jeffieDetails).not.toHaveProperty('full_text');
    expect(jeffieDetails).not.toHaveProperty('reward');
    expect(jeffieDetails).not.toHaveProperty('age');

    // Missing publication_date falls back to flight_year/flight_month.
    const fallback = executeSearchQuery({
      path: dbPath,
      partyMatch: `${firstExpr('Thomas')} AND ${lastExpr('Van Breda')}`,
      yearFrom: 1834,
      yearTo: 1834,
      limit: 10,
      offset: 0,
    });
    expect(fallback.total).toBe(1);
    expect(JSON.parse(fallback.rows[0]!.body).event_date).toEqual({
      raw: '1834-11',
      year: 1834,
      month: 11,
      status: 'flight date',
    });
  });

  it('parses za_cape_petition_1779 with Dutch surname prefixes, name_suffix, rank, and note', async () => {
    // Unit-check all Dutch/French prefix splits directly.
    expect(splitCapeName('Cornelis Van Der Poel')).toEqual({
      given: 'Cornelis',
      surname: 'Van Der Poel',
    });
    expect(splitCapeName('Jan Van Den Berg')).toEqual({
      given: 'Jan',
      surname: 'Van Den Berg',
    });
    expect(splitCapeName('Jan De Villiers')).toEqual({ given: 'Jan', surname: 'De Villiers' });
    expect(splitCapeName('Pieter Du Toit')).toEqual({ given: 'Pieter', surname: 'Du Toit' });
    expect(splitCapeName('Francois Le Roux')).toEqual({ given: 'Francois', surname: 'Le Roux' });
    expect(splitCapeName('Pieter La Grange')).toEqual({ given: 'Pieter', surname: 'La Grange' });
    expect(splitCapeName('Hendrik Ter Blanche')).toEqual({
      given: 'Hendrik',
      surname: 'Ter Blanche',
    });
    expect(splitCapeName('Willem Ten Cate')).toEqual({ given: 'Willem', surname: 'Ten Cate' });
    expect(splitCapeName('Joost Rijnhard Van As')).toEqual({
      given: 'Joost Rijnhard',
      surname: 'Van As',
    });
    expect(splitCapeName('Christiaan George Maasdorp')).toEqual({
      given: 'Christiaan George',
      surname: 'Maasdorp',
    });

    const archive = buildFixtureZip();
    const { dbPath, total } = await buildCapeStore(workDir, 'za_cape_petition_1779', archive);
    expect(total).toBe(10);

    for (const [given, surname] of [
      ['Cornelis', 'Van Der Poel'],
      ['Cornelis', 'VanDerPoel'],
      ['Jan', 'De Villiers'],
      ['Pieter', 'Du Toit'],
      ['Francois', 'Le Roux'],
      ['Pieter', 'La Grange'],
      ['Hendrik', 'Ter Blanche'],
      ['Willem', 'Ten Cate'],
      ['Jan', 'Van Den Berg'],
    ] as const) {
      const hit = executeSearchQuery({
        path: dbPath,
        match: `${firstExpr(given)} AND ${lastExpr(surname)}`,
        yearFrom: 1779,
        yearTo: 1779,
        limit: 10,
        offset: 0,
      });
      expect(hit.total, `${given} ${surname}`).toBe(1);
    }

    const duToit = executeSearchQuery({
      path: dbPath,
      match: `${firstExpr('Pieter')} AND ${lastExpr('Du Toit')}`,
      limit: 10,
      offset: 0,
    });
    const duToitRec = recordSchema.parse(JSON.parse(duToit.rows[0]!.body));
    expect(duToitRec).toMatchObject({
      record_type: 'petition',
      persons: [{ name: 'Pieter Du Toit', role: 'signatory' }],
      event_date: { raw: '1779', year: 1779 },
      details: {
        chdr_id: 'PET-021',
        rank: 'Burger',
        note: 'signed with x',
        doi: capeColonyDoi,
      },
    });

    const deVilliers = executeSearchQuery({
      path: dbPath,
      match: `${firstExpr('Jan')} AND ${lastExpr('De Villiers')}`,
      limit: 10,
      offset: 0,
    });
    expect(JSON.parse(deVilliers.rows[0]!.body)).toMatchObject({
      persons: [{ name: 'Jan De Villiers Jan Pietersz', role: 'signatory' }],
      details: { name_suffix: 'Jan Pietersz', rank: 'Heemraad' },
    });
  });

  it('maintains structuredContent and content[] parity via formatData and rejects layout SHA-256 drift on all 7 CSVs', async () => {
    const archive = buildFixtureZip();
    const { dbPath } = await buildCapeStore(workDir, 'za_cape_runaways', archive);
    const descriptor = capeColonySources.find((s) => s.id === 'za_cape_runaways')!;
    const hit = executeSearchQuery({
      path: dbPath,
      match: firstExpr('Christina'),
      limit: 10,
      offset: 0,
    });
    const record = recordSchema.parse(JSON.parse(hit.rows[0]!.body));
    record.url = capeColonyArchive.page;
    record.details = {
      publisher: descriptor.publisher,
      ...record.details,
      release: {
        date: capeColonyArchive.date,
        file: capeColonyArchive.name,
        url: capeColonyArchive.page,
      },
    };
    const page = recordPageSchema.parse({
      source: 'za_cape_runaways',
      total: hit.total,
      offset: 0,
      limit: 10,
      as_of: capeColonyArchive.date,
      has_more: false,
      records: [record],
    });
    const blocks = formatData(page);
    expect(blocks[0]?.type).toBe('text');
    expect(blocks[0]?.text).toContain('RUN-ZA-009');
    expect(blocks[0]?.text).toContain('CC BY-NC-SA 4.0');
    expect(blocks[0]?.text).toContain('10.7910/DVN/R1IAFM');
    expect(blocks[0]?.text).toContain('10.5281/zenodo.23935169');

    // Empty search result boundary returns total: 0, rows: [].
    expect(
      executeSearchQuery({
        path: dbPath,
        match: lastExpr('NonexistentSurnameXYZ'),
        limit: 10,
        offset: 0,
      }),
    ).toEqual({ total: 0, rows: [] });

    // Layout SHA-256 drift throws SourceIdentityError on every single one of the 7 CSVs.
    for (const [layout, header] of Object.entries(headersByLayout) as [
      CapeColonyLayout,
      readonly string[],
    ][]) {
      const drifted = encodeCsv([...header, 'unexpected_col'], [{ chdr_id: 'X-1' }]);
      const driftedZip = buildFixtureZip({ [layout]: drifted });
      await expect(buildCapeStore(workDir, layout, driftedZip), layout).rejects.toThrow(
        SourceIdentityError,
      );
    }

    // Header drift in voortrekkers_persons.csv also fails za_cape_voortrekker_marriages preload!
    const driftedPersonsZip = buildFixtureZip({
      za_cape_voortrekkers: encodeCsv([...voortrekkersHeader, 'extra'], [{ chdr_id: 'VTR-0001' }]),
    });
    await expect(
      buildCapeStore(workDir, 'za_cape_voortrekker_marriages', driftedPersonsZip),
    ).rejects.toThrow(SourceIdentityError);
  });
});
