/**
 * @fileoverview Synthetic rows under the published collection headers.
 * @module tests/mirror/archival-fixtures
 */
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import type { zip } from './archive-fixture.js';

const headers = new Map(
  Object.entries({
    uk_transportation_registers:
      'dp_id;surname;firstname;aliases;date_transported;transported_day;transported_month;transported_year;ship;convicted_at;date_convicted;convicted_day;convicted_month;convicted_year;sentence;sentence_n;sentence_type;sentence_annotated;fate;relationship_information;total_convicts_aboard_vessel;ajcp_tna',
    uk_habitual_criminals:
      'dp_id;TNA_reference;officeNo;given;surname;nameAdditional;aliases;gender;yearBirth;placeBirth;marital;height_inches;complexion;hair;eyes;build;face;marks;offence;placeLastOffence;placeConviction;dateConviction;sentence;policeSupervision;datePSexpiry;prison;liberation;destination;trade;addressOccupation;Remarks',
    uk_middlesex_prisoners:
      'dp_id;prisoners_group_id;reference;session_date;prisoner_calendar_number;given_name;surname;age;trade_status;literacy;name_additions;aliases_alternative_names;prisoner_additional_status;prisoner_additional_info;prisoner_previous_convictions;committing_magistrate;warrant_date;custody_date;offence_tried;tried_date;before_whom;verdict;previous_convictions_in_indictment;sentence_order_outcome;calendar_entry_type',
    uk_middlesex_sessions: 'reference;prison;session_location;session_type;session_date',
    uk_middlesex_criminal_registers:
      'dp_id;ll_image_ref;date_committed;calendar_number;given_name;surname;additional_info;alias;description;age;gender;height_inches;prison;justice;crime;proclaim;date_tried;judge;court;acquit;sentence;disposed;discharged;executed;transported;delivered;remarks;not_convicted;sentence_category;outcome',
    uk_old_bailey_judges_reports:
      'dp_id;given;surname;aliases;age;court;trial_date;crime;initial_sentence;sentence_type;sentence_commuted;grounds_clemency;recommendation;recommendation_type;additional_info;doc_description;doc_date;doc_type;tna_reference;tna_discovery_id',
    fr_leonore:
      'id_legionnaire;nom;autre_nom;prenoms;sexe;date_naissance;lieu_naissance;id_wikidata;cote;dossier;url_leonore',
    ie_galway_burials:
      'OBJECTID;surveyDate;memorialID;Inscription;Memorial Type;Memorial Type Other;Grave Stonecutter;Comments;Survey Notes;Graveyard;cemeteryID;plotID;First Name;Surname;Age at Death;Occupation;Date of Birth (Day);Date of Birth (Month);Date of Birth (Year);Date of Death (Day);Date of Death (Month);Date of Death (Year);GlobalID_2;x;y',
    se_sbl:
      'Article id;Svenskt biografiskt lexikon (SBL): URI;Type of article;SBL volume number;Page number in volume;Surname;Given name;Gender;Occupation, royal title, rank;Prefix to year of birth;Year of birth;Month of birth;Day of birth;Place of birth;Comment on place of birth;Place of birth (physical location);Prefix to year of death;Year of death;Month of death;Day of death;Place of death;Comment on place of death;Place of death (physical location);Id of main article;Curriculum vitae;Archive;Printed works;Sources;Article author;Image file 1;Image 1 description;Image file 2;Image 2 description;Image file 3;Image 3 description;Image file 4;Image 4 description;Image file 5;Image 5 description;Image file 6;Image 6 description;Image file 7;Image 7 description;Image file 8;Image 8 description;Image file 9;Image 9 description',
  }),
);
const session = { reference: 'CP/A/001', session_date: '1836-12-12' };
const galway = {
  'First Name': 'Mary',
  Surname: 'Burke',
  Graveyard: 'Labane',
  'Date of Death (Year)': '1904',
  Inscription: 'IN MEMORY\nOF MARY',
};
const articles = {
  'Type of article': 'Person article',
  Surname: 'Sjöblom',
  'Given name': 'Ulla',
  'Year of birth': '1927',
  'Year of death': '1989',
  'Place of birth': 'Stockholm',
};
const samples = new Map<string, Record<string, string>[]>([
  [
    'uk_transportation_registers',
    [
      {
        dp_id: 'btr1',
        surname: 'Thomas',
        firstname: 'William',
        aliases: 'William, Caleb | Thomas, Atkins Bishop',
        ship: 'Sea Park',
        transported_year: '1853',
        date_transported: '30 December 1853',
        convicted_at: 'Central Criminal Court',
        ajcp_tna: 'HO11',
      },
    ],
  ],
  [
    'uk_habitual_criminals',
    [
      {
        dp_id: 'rhc1',
        surname: 'Abbiss',
        given: 'Eliza',
        yearBirth: '1864',
        liberation: '16/4/81',
        prison: 'Stafford',
        marks: '"A, B"',
      },
    ],
  ],
  [
    'uk_middlesex_prisoners',
    [
      {
        ...session,
        dp_id: 'cp1',
        surname: 'Wise',
        given_name: 'James',
        age: '17',
        aliases_alternative_names: '(alias) JOHN COOK',
      },
    ],
  ],
  [
    'uk_middlesex_sessions',
    [
      { ...session, prison: 'New Prison', session_location: 'Clerkenwell' },
      { ...session, session_date: '1837-01-02', prison: 'Other Prison' },
    ],
  ],
  [
    'uk_middlesex_criminal_registers',
    [
      {
        dp_id: 'hcr1',
        surname: 'Aurobus',
        given_name: 'Moses',
        age: '39',
        date_committed: '1794-08-15',
        ll_image_ref: 'NAHOCR700000006',
        court: 'Old Bailey',
      },
    ],
  ],
  [
    'uk_old_bailey_judges_reports',
    [
      {
        dp_id: 'jrc1',
        surname: 'Mercer',
        given: 'Ruth',
        trial_date: '1784-01-14',
        age: '18',
        court: 'Old Bailey',
        recommendation: 'for mercy',
      },
    ],
  ],
  [
    'fr_leonore',
    [
      {
        id_legionnaire: '3',
        nom: 'AARON',
        autre_nom: 'Georges DELAHACHE',
        prenoms: 'Lucien',
        date_naissance: '1872-02-11',
        id_wikidata: 'Q55504196',
        lieu_naissance: 'Meurthe-et-Moselle, Nancy',
      },
      { id_legionnaire: '4', nom: 'AARON', prenoms: 'Alice', date_naissance: '16-06-1876' },
    ],
  ],
  [
    'ie_galway_burials',
    [
      { ...galway, OBJECTID: '27' },
      { ...galway, OBJECTID: '28' },
      {
        ...galway,
        OBJECTID: '538',
        'First Name': 'Michael',
        'Date of Death (Year)': '0',
        'Age at Death': '76',
      },
      {
        OBJECTID: '153',
        Surname: 'Connors',
        'First Name': 'NOT RECORDED',
        'Date of Death (Year)': '0',
      },
    ],
  ],
  [
    'se_sbl',
    [
      { ...articles, 'Article id': '5980' },
      { ...articles, 'Article id': '5490', 'Type of article': 'Family article' },
    ],
  ],
]);

/** Build a reviewed archive fixture or defer unrelated files to the shared fixture. */
export function archivalFixture(file: MirrorFile, pack: typeof zip): Buffer | undefined {
  if (file.layout === 'wa_biographical_index') {
    const members: Record<string, Buffer> = Object.create(null);
    for (const member of file.members ?? []) {
      const padding = member === 'L-final_edited.csv' ? ',,,,,,,' : '';
      const cards =
        member === 'A-final.csv'
          ? [
              'A2415,"ADAMS David b 1861.",http://slwa.wa.gov.au/data/wabi/A/A2415.jpg',
              'A2416,"Lucy Emily 1894 m. 1920 James White.",http://slwa.wa.gov.au/data/wabi/A/A2416.jpg',
              'A2417,"AUSTIN Charles Thomas (bp. 16.11.1865?), son of William.\nYork",http://slwa.wa.gov.au/data/wabi/A/A2417.jpg',
              'A2418,"Anne Doris 12.6.1894 (York Re). Anastasia 17.10.1897 m (1) HEMNECKER (2) 21.4.1964 Raymond A. HARRIS.",http://slwa.wa.gov.au/data/wabi/A/A2418.jpg',
              'A2419,"AUSTIN Eliza b 1835 dtr of James.",http://slwa.wa.gov.au/data/wabi/A/A2419.jpg',
              'A2420,"Eleanor Ivy b 1937- m. Ernest COLE.",http://slwa.wa.gov.au/data/wabi/A/A2420.jpg',
              'A2421,,http://slwa.wa.gov.au/data/wabi/A/A2421.jpg',
            ]
          : [];
      members[member] = Buffer.from(
        [`Card number,Card text,URL${padding}`, ...cards, ''].join('\n'),
      );
    }
    return pack(members);
  }
  const columns = headers.get(file.layout)?.split(';'),
    rows = samples.get(file.layout);
  if (!columns || !rows) return;
  const swedish = file.layout === 'se_sbl';
  const quote = (s: string) =>
    `"${s.replaceAll('"', file.layout.startsWith('uk_') ? '\\"' : '""')}"`;
  const table = [columns, ...rows.map((row) => columns.map((col) => row[col] ?? ''))];
  return Buffer.from(
    table.map((row) => row.map(quote).join(swedish ? ';' : ',')).join('\n'),
    swedish ? 'latin1' : 'utf8',
  );
}
