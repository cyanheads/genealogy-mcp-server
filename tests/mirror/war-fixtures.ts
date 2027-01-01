/**
 * @fileoverview Small fixed cards, RDF graphs and yearly members for isolated mirror tests.
 * @module tests/mirror/war-fixtures
 */
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import type { zip } from './archive-fixture.js';

const header =
  'Year,State File Number,Recorded District,Decedent First Name,Decedent Middle Name,Decedent Last Name,Soundex,Age,Age Units,Gender,County,Date of Death,Local Register Number,Residence Code';
const names = [
  'mother_tongues',
  'nationalities',
  'genders',
  'citizenships',
  'marital_statuses',
  'municipalities',
  'perishing_categories',
];
const vocabulary = [
  ...names.map((name) => `warsa-casualties-data/${name}.ttl`),
  'warsa-actor-data/ranks/ranks_data.ttl',
  'warsa-actor-data/ranks/ranks_data_en.ttl',
  'warsa-place-data/cemeteries.ttl',
  'warsa-place-data/municipalities_production.ttl',
  'warsa-place-data/extra_municipalities.ttl',
  'warsa-prisoners-data/camps.ttl',
];
const cards = (...rows: string[]) => Buffer.from(rows.map((r) => `${r.padEnd(80)}\r\n`).join(''));

/** Both WarSampo sources share an archive, while each SISO graph has its own endpoint. */
export function warFixture(file: MirrorFile, pack: typeof zip): Buffer | undefined {
  switch (file.layout) {
    case 'nara_pow':
      return cards(
        '19013600DECKER PAUL E           PFC     71MD 7007052174         4510015142501EDS',
        '12138003 AREY GERALD J          S SG    41AC 2002064123S55}340069802055181033',
        '19013600DECKER PAUL E           PFC     71MD 7007052174         4510015142501EDS',
      );
    case 'nara_wra':
      return cards(
        '',
        '*BEGIN FILE FROM CARDS',
        'ABE       HISA     40115141&8A40227-5019668A8799999D41170206   22962540582562124',
        '*LOAD OUTPUT REEL',
        'ABE       CHIZUKA H8B130151&&000--000008878D6426136G6&         614   80239221101',
        'AANAGAWA  MARY    T201351116&000  114039919F6427136G7&0-1      024   21149221102',
      );
    case 'ny_deaths_post1972':
      return pack(
        Object.fromEntries(
          Array.from({ length: 45 }, (_, i) => {
            const year = 1973 + i;
            const row =
              i === 0
                ? '1973,006140           ,4401,EMERY,A,ABAR,A160,55,Yrs,M,44,01/01/1973,000000,4401'
                : i === 44
                  ? '2017,068557,0101,MIGUEL,,GONZÁLEZ,G524,53,Yrs,M,01,10/21/2017,00,'
                  : `${year},001,01,,,ABAR,,150,Yrs,,01,1/1/${year},,`;
            return [
              `Reclaim_The_Records_-_New_York_State_Death_Index_-_${year}.csv`,
              Buffer.from(`${header}\r\n${row}\r\n`, 'latin1'),
            ];
          }),
        ),
      );
    case 'fi_warsampo':
      return pack({
        ...Object.fromEntries(
          vocabulary.map((name) => [
            name,
            Buffer.from(
              '<http://ldf.fi/place/1> <http://www.w3.org/2004/02/skos/core#prefLabel> "Pertteli"@fi .',
            ),
          ]),
        ),
        'warsa-casualties-data/casualties.ttl': Buffer.from(`@base <http://ldf.fi/> .
@prefix w: <schema/warsa/> .
<warsa/casualties/p1> a w:DeathRecord ; w:family_name "Peräniitty" ; w:given_names "Frans O." ; w:date_of_death "1982-12-30" ; <schema/warsa/casualties/municipality_of_birth> <place/1> .`),
        'warsa-prisoners-data/prisoners.ttl':
          Buffer.from(`@prefix w: <http://ldf.fi/schema/warsa/> .
@prefix p: <http://ldf.fi/schema/warsa/prisoners/> .
@prefix id: <http://ldf.fi/warsa/prisoners/> .
id:prisoner_1 a w:PrisonerRecord ; w:family_name "Aalto" ; w:given_names "Aapeli Alarik" ; w:date_of_birth "1920-05-24" ; p:date_of_capture "1944-07-06" ; p:date_of_death "2014-02-10" ; p:hide_documents true ; w:person_document <http://example.org/hidden> ; p:captivity id:episode2, id:episode1 .
id:episode1 a p:Captivity ; p:order 0 ; p:location_literal "PP 10" .
id:episode2 a p:Captivity ; p:order 10 ; p:location_literal "Camp 2" .
id:prisoner_2 a w:PrisonerRecord ; w:family_name "Redacted" ; w:date_of_birth "1900-01-01" ; p:personal_information_removed true .
id:prisoner_3 a w:PrisonerRecord ; w:family_name "Unknown" .
id:prisoner_4 a w:PrisonerRecord ; w:family_name "Recent" ; w:date_of_birth "1927-01-09" .`),
      });
    case 'fi_siso':
      return Buffer.from(`@prefix s: <http://ldf.fi/siso/schema/> .
@prefix r: <http://ldf.fi/siso/death_records/> .
${file.name === 'war-vistims.ttl' ? 'r:p_cpub1 a s:Death_record, s:Death_record_iljo ; s:familyName "Tiihonen" ; s:givenName "Johannes Rafael" ; s:birth_day "22.6.1889" ; s:death_day "?.01.1918" ; s:death_declaration_day "12/02/1981" .' : 'r:p_10 a s:Death_record ; s:familyName "Vinter" ; s:givenName "Alfred" ; s:death_day "20.4." ; s:death_year "1918" ; s:birth_year "1871" .'}`);
    default:
      return undefined;
  }
}
