/**
 * @fileoverview Read Västra härad district court books (Jönköpings län, 1611–1730) from Riksarkivet's CSV zip.
 * @module services/mirror/sweden/vastra-harad
 */
import type { GenealogyDate, RecordSource, SourceDescriptor } from '../../genealogy/records.js';
import { type CsvDialect, csvRows } from '../csv-rows.js';
import { SourceIdentityError } from '../download.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import { writeCaseRecords } from '../mirror-store.js';
import { bufferCheckedFile } from '../mirror-sync.js';
import type { ProjectedRow } from '../project-row.js';
import { dated, joined, present, wordsIndex } from '../row-reader.js';
import { zipMember } from '../zip-member.js';
import { placesIndex, readRegisterDate, surnamesIndex } from './fields.js';

export const vastraHaradLayout = 'se_vastra_harad_court' as const;

/** Verified SHA-256 of `Csv/Ting.csv` headers. */
export const vastraHaradTingSignature =
  'ca3ce35d3712a7c5bfdd3ddf168f8c5380f46993ee4f0f6d734f4ef1805b3ac4';

/** Verified SHA-256 of `Csv/Paragraf.csv` headers. */
export const vastraHaradParagrafSignature =
  '01ebe293385f513627064222c80139537a2604fb28078e39195e9a96cc1c2534';

/** Verified SHA-256 of `Csv/Person.csv` headers. */
export const vastraHaradPersonSignature =
  'fd192d4770d38a05b5bfc9a2040c7ba408b4ad5f1622b44d1c58ef63c59a42cd';

/** Combined layout signature over all three zip members for snapshot build-plan tracking. */
export const vastraHaradLayoutSignature =
  '2ae1bda71203e9ec09b3b1ce4f18d03f6c7cc43eb2907d552376055f9fab7ef2';

export type VastraHaradMirrorFile = Omit<MirrorFile, 'layout'> & {
  layout: typeof vastraHaradLayout;
};

type MirrorTraits = Pick<RecordSource, 'pageLimit'> & Partial<RecordSource>;

const vastraHaradPage = 'https://filer.riksarkivet.se/registerdata/Domboksregister/';
const strictSwedishDialect: CsvDialect = { delimiter: ';', encoding: 'windows-1252' };
/** `Csv/Person.csv` contains 414 rows with unescaped `"` inside quoted `Anteckning` fields. */
const personDialect: CsvDialect = { delimiter: ';', encoding: 'windows-1252', looseQuotes: true };
const courtYears = [1600, 1740] as const;

const tingColumns: ReadonlySet<string> = new Set([
  'Nyckel',
  'Volym',
  'Ting',
  'ADVolym',
  'Sakore',
  'Paragraf',
]);

const paragrafColumns: ReadonlySet<string> = new Set([
  'Id',
  'Datum',
  'Nr',
  'Arende',
  'ParagrafId',
  'ADSida',
  'Nyckel',
]);

const personColumns: ReadonlySet<string> = new Set([
  'Id',
  'Nr',
  'Roll',
  'Kategori',
  'Titel',
  'Fnamn',
  'Enamn',
  'Socken',
  'Plats',
  'Anteckning',
  'ParagrafId',
]);

/** All 11 published `Roll` values in `Csv/Person.csv` mapped to English role labels. */
export const vastraHaradRoles: ReadonlyMap<string, string> = new Map([
  ['Omnämnd', 'mentioned'],
  ['Svarande', 'defendant'],
  ['Kärande', 'plaintiff'],
  ['Vittne', 'witness'],
  ['Säljare', 'seller'],
  ['Köpare', 'buyer'],
  ['Åklagare', 'prosecutor'],
  ['Fullmäktig för kärande', "plaintiff's representative"],
  ['Fullmäktig för svarande', "defendant's representative"],
  ['Fullmäktig', 'representative'],
  ['Klagande', 'complainant'],
]);

/** Social category codes (`K`, `M`, `T`) defined in `Dombok_postbeskrivning.pdf`. */
export const vastraHaradCategories: ReadonlyMap<string, string> = new Map([
  ['K', 'clergy'],
  ['M', 'military'],
  ['T', 'official'],
]);

function cleanField(raw: string | undefined): string {
  const text = (raw ?? '')
    .trim()
    .replace(/^"([\s\S]*)"$/u, '$1')
    .trim();
  if (!text || text === 'NULL' || text === '<okänd>') return '';
  return /[\p{L}\p{N}]/u.test(text) ? text : '';
}

export interface VastraHaradTing {
  adVolym: string;
  nyckel: string;
  sakore: string;
  ting: string;
  volym: string;
}

export interface VastraHaradParagraf {
  adSida: string;
  arende: string;
  datum: string;
  id: string;
  nr: string;
  nyckel: string;
}

interface VastraHaradCaseBuilder {
  notes: string[];
  paragraf: VastraHaradParagraf;
  persons: Array<Record<string, unknown>>;
  sessionDate: GenealogyDate | undefined;
  ting: VastraHaradTing | undefined;
}

/** Project one joined Västra härad `Person.csv` row, returning undefined for nameless agenda rows. */
export function projectVastraHaradRow(
  values: Record<string, string>,
  paragraf: VastraHaradParagraf | undefined,
  ting: VastraHaradTing | undefined,
): ProjectedRow | undefined {
  const given = cleanField(values.Fnamn);
  const surname = cleanField(values.Enamn);
  if (!given && !surname) return undefined;

  const rollRaw = cleanField(values.Roll);
  const rollEn = vastraHaradRoles.get(rollRaw);
  const role = rollEn ?? (rollRaw || 'party');
  const categoryCode = cleanField(values.Kategori);
  const categoryLabel = categoryCode
    ? (vastraHaradCategories.get(categoryCode.toUpperCase()) ?? categoryCode)
    : '';
  const parish = cleanField(values.Socken);
  const locality = cleanField(values.Plats);
  const eventPlace = joined(locality, parish);
  const sessionDate = paragraf?.datum ? readRegisterDate(paragraf.datum, courtYears) : undefined;
  const paragrafId = cleanField(values.ParagrafId) || paragraf?.id || '';
  const recordId = paragrafId ? `se_vastra_harad_court:${paragrafId}` : undefined;

  return {
    first: wordsIndex(given),
    last: surnamesIndex(surname),
    place: placesIndex(locality, parish),
    record: {
      record_type: 'court case',
      persons: [{ name: [given, surname].filter(Boolean).join(' '), role }],
      ...(sessionDate && { event_date: sessionDate }),
      ...(eventPlace && { event_place: eventPlace }),
      ...(recordId && { record_id: recordId }),
      details: present({
        role_original: rollEn ? rollRaw : undefined,
        category: categoryLabel,
        category_code: categoryLabel && categoryLabel !== categoryCode ? categoryCode : undefined,
        title: cleanField(values.Titel),
        note: cleanField(values.Anteckning),
        subject: paragraf?.arende,
        court_session: ting?.ting,
        volume: ting?.volym,
        paragraph_number: paragraf?.nr,
        arkivdigital_volume: ting?.adVolym,
        arkivdigital_page: paragraf?.adSida,
        fines_page: ting?.sakore,
        person_order: cleanField(values.Nr),
        entry_id: cleanField(values.Id),
      }),
    },
  };
}

function buildCaseBody(entry: VastraHaradCaseBuilder): Record<string, unknown> {
  const { paragraf, ting } = entry;
  const citation = present({
    court: 'Västra häradsrätt (Jönköpings län)',
    archive: 'Göta hovrätt / Västra häradsrätt (Riksarkivet)',
    volume: ting?.volym,
    court_session: ting?.ting,
    paragraph_id: paragraf.id,
    paragraph_number: paragraf.nr,
    arkivdigital_volume: ting?.adVolym,
    arkivdigital_page: paragraf.adSida,
    fines_page: ting?.sakore,
  });
  const event: Record<string, unknown> = {};
  if (paragraf.arende) event.type = { value: paragraf.arende };
  const date = dated(entry.sessionDate);
  if (date) event.date = date;
  if (ting?.ting) event.session = ting.ting;
  if (entry.notes.length > 0) event.notes = entry.notes;

  return {
    citation,
    event,
    persons: entry.persons,
    url: vastraHaradPage,
  };
}

export const vastraHaradSource: SourceDescriptor = {
  id: 'se_vastra_harad_court',
  kind: 'court case',
  country: ['SE'],
  year_from: 1611,
  year_to: 1730,
  publisher: 'Swedish National Archives (Riksarkivet)',
  url: vastraHaradPage,
  filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
  place_filter:
    'the farm, village or parish in Västra härad, Jönköpings län (Hultsjö, Norra Sandsjö, Hylletofta, Hjälmseryd, Vrigstad)',
  access: 'mirror',
  description:
    'District court books (domböcker) of Västra häradsrätt (Jönköpings län), 1611–1730: 81,613 named person entries across 26,978 court paragraphs, with translated roles (plaintiff, defendant, witness, mentioned, buyer, seller, prosecutor, representative, complainant), social category (clergy, military, official), court session, and archive volume. Pass record_id (se_vastra_harad_court:<Paragraf.Id>) to genealogy_get_record to read the full multi-person case including nameless agenda notes.',
};

export const vastraHaradFiles: readonly VastraHaradMirrorFile[] = [
  {
    source: 'se_vastra_harad_court',
    item: 'https://filer.riksarkivet.se/registerdata/Domboksregister/csv/',
    page: vastraHaradPage,
    name: 'Csv.zip',
    date: '2025-12-11',
    bytes: 1_986_856,
    md5: 'df81284adad9fa699aa88841d7d92559',
    layout: vastraHaradLayout,
    members: ['Csv/Ting.csv', 'Csv/Paragraf.csv', 'Csv/Person.csv'],
  },
];

export const vastraHaradTraits: MirrorTraits = {
  pageLimit: 900,
  group: 'court',
  window: 'lifetime',
  historical: false,
};

/**
 * Build-time hook joining `Csv/Person.csv` (`ParagrafId`) -> `Csv/Paragraf.csv` (`Id`) and
 * left-joining `Paragraf.Nyckel` -> `Csv/Ting.csv` (`Nyckel`), writing all multi-person cases
 * (including nameless agenda notes) into `case_records`.
 */
export const vastraHaradHook: SourceStoreHook = {
  caseRecords: true,
  async *readFileRows(file, chunks, context) {
    const archive = await bufferCheckedFile(file, chunks);

    const tingByNyckel = new Map<string, VastraHaradTing>();
    for await (const read of csvRows(
      zipMember(archive, 'Csv/Ting.csv'),
      { name: 'Csv/Ting.csv', dialect: strictSwedishDialect, signature: vastraHaradTingSignature },
      tingColumns,
      context.signal,
    )) {
      const row = read();
      const nyckel = cleanField(row.Nyckel);
      if (!nyckel) continue;
      tingByNyckel.set(nyckel, {
        nyckel,
        volym: cleanField(row.Volym),
        ting: cleanField(row.Ting),
        adVolym: cleanField(row.ADVolym),
        sakore: cleanField(row.Sakore),
      });
    }

    const paragrafById = new Map<string, VastraHaradParagraf>();
    const cases = new Map<string, VastraHaradCaseBuilder>();
    for await (const read of csvRows(
      zipMember(archive, 'Csv/Paragraf.csv'),
      {
        name: 'Csv/Paragraf.csv',
        dialect: strictSwedishDialect,
        signature: vastraHaradParagrafSignature,
      },
      paragrafColumns,
      context.signal,
    )) {
      const row = read();
      const id = cleanField(row.Id);
      if (!id) continue;
      const paragraf: VastraHaradParagraf = {
        id,
        datum: cleanField(row.Datum),
        nr: cleanField(row.Nr),
        arende: cleanField(row.Arende),
        adSida: cleanField(row.ADSida),
        nyckel: cleanField(row.Nyckel),
      };
      const ting = paragraf.nyckel ? tingByNyckel.get(paragraf.nyckel) : undefined;
      paragrafById.set(id, paragraf);
      cases.set(id, {
        paragraf,
        ting,
        sessionDate: paragraf.datum ? readRegisterDate(paragraf.datum, courtYears) : undefined,
        notes: [],
        persons: [],
      });
    }

    let personRows = 0;
    let joinedRows = 0;
    for await (const read of csvRows(
      zipMember(archive, 'Csv/Person.csv'),
      { name: 'Csv/Person.csv', dialect: personDialect, signature: vastraHaradPersonSignature },
      personColumns,
      context.signal,
    )) {
      const row = read();
      personRows++;
      const paragrafId = cleanField(row.ParagrafId);
      const paragraf = paragrafId ? paragrafById.get(paragrafId) : undefined;
      const ting = paragraf?.nyckel ? tingByNyckel.get(paragraf.nyckel) : undefined;
      if (paragraf) joinedRows++;

      const given = cleanField(row.Fnamn);
      const surname = cleanField(row.Enamn);
      const note = cleanField(row.Anteckning);

      if (paragrafId) {
        let builder = cases.get(paragrafId);
        if (!builder) {
          const fallbackParagraf: VastraHaradParagraf = {
            id: paragrafId,
            datum: '',
            nr: '',
            arende: '',
            adSida: '',
            nyckel: '',
          };
          builder = {
            paragraf: fallbackParagraf,
            ting: undefined,
            sessionDate: undefined,
            notes: [],
            persons: [],
          };
          cases.set(paragrafId, builder);
        }
        if (given || surname) {
          const rollRaw = cleanField(row.Roll);
          const rollEn = vastraHaradRoles.get(rollRaw);
          const categoryCode = cleanField(row.Kategori);
          const categoryEn = categoryCode
            ? vastraHaradCategories.get(categoryCode.toUpperCase())
            : undefined;
          const personEntry: Record<string, unknown> = present({
            order: cleanField(row.Nr),
            name: [given, surname].filter(Boolean).join(' '),
            title: cleanField(row.Titel),
            residence: cleanField(row.Plats),
            parish: cleanField(row.Socken),
            note,
          });
          if (rollRaw) {
            personEntry.roles = [{ value: rollRaw, ...(rollEn && { label_en: rollEn }) }];
          }
          if (categoryCode) {
            personEntry.category = {
              value: categoryCode,
              ...(categoryEn && { label_en: categoryEn }),
            };
          }
          builder.persons.push(personEntry);
        } else if (note) {
          builder.notes.push(note);
        }
      }

      yield projectVastraHaradRow(row, paragraf, ting);
    }

    if (personRows > 0 && joinedRows === 0) {
      throw new SourceIdentityError(
        'No Västra härad person rows matched Csv/Paragraf.csv Id via Person.ParagrafId.',
      );
    }

    await writeCaseRecords(
      context.store,
      [...cases.values()].map((entry) => ({
        recordId: `se_vastra_harad_court:${entry.paragraf.id}`,
        body: buildCaseBody(entry),
      })),
    );
  },
};
