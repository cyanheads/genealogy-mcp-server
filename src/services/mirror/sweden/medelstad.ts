/**
 * @fileoverview Read Medelstad district court books (Blekinge, 1668–1750) from Riksarkivet's CSV zip.
 * @module services/mirror/sweden/medelstad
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

/** Mirrored Swedish court sources whose full multi-person cases are served by `genealogy_get_record`. */
export const courtRecordSources = ['se_medelstad_court', 'se_vastra_harad_court'] as const;

export const medelstadLayout = 'se_medelstad_court' as const;

/** Verified SHA-256 of `csv/maal.csv` headers (`["Loepnr","Maal_referat"]`). */
export const medelstadMaalSignature =
  'a5fee0d814e49c9242aa321dc867a9f3a1f00ec326a185c810f83ca0c4858552';

/** Verified SHA-256 of `csv/personposter.csv` Windows-1252 decoded 12-column headers. */
export const medelstadPersonSignature =
  '19612118b300c0dc9ca10bfdee4b259dc88d6b5634eb5f6e520f51edf8553ae3';

/** Combined layout signature over both zip members for snapshot build-plan tracking. */
export const medelstadLayoutSignature =
  'c5a1d6c52ee9fd530604cb756061c8ae996672452f083c8a452a8afddc6fd9c5';

export type MedelstadMirrorFile = Omit<MirrorFile, 'layout'> & {
  layout: typeof medelstadLayout;
};

type MirrorTraits = Pick<RecordSource, 'pageLimit'> & Partial<RecordSource>;

const medelstadUrl = 'https://filer.riksarkivet.se/registerdata/medelstad/';
const swedishDialect: CsvDialect = { delimiter: ';', encoding: 'windows-1252' };
const courtYears = [1660, 1760] as const;

const maalColumns: ReadonlySet<string> = new Set(['Loepnr', 'Maal_referat']);
const personColumns: ReadonlySet<string> = new Set([
  'Löpnr',
  'FEnamnTitel',
  'PlatsFörsamling',
  'Norm_förnamn',
  'Normefternamn',
  'Norm_titel',
  'Normplats',
  'Norm_församling',
  'Ting_dag',
  'Ting_typ',
  'Mål_nr',
  'Mål_typ',
]);

const sessionTypes = new Map<string, string>([
  ['VT', 'spring session'],
  ['ST', 'summer session'],
  ['HT', 'autumn session'],
  ['ET', 'extra session'],
  ['UT', 'extraordinary session'],
]);

const caseTypes = new Map<string, string>([
  ['Ingress', 'session opening'],
  ['Avslutning', 'session closing'],
  ['Lägersmål', 'extramarital relations / paternity'],
  ['Arv', 'inheritance'],
  ['Mark', 'land and rural affairs'],
  ['Köp', 'purchase / contract'],
  ['Fasta', 'real estate / mortgage'],
  ['Ofredande', 'disturbance / assault'],
  ['Brott', 'crime'],
  ['Äktenskap', 'marriage'],
  ['Ersättning', 'debt / compensation'],
  ['Ertsättning', 'debt / compensation'],
  ['Ersättnng', 'debt / compensation'],
  ['Förmyndarskap', 'guardianship'],
  ['Admin', 'administrative'],
  ['Saköre', 'fines list'],
  ['Kristendom', 'church / religious conduct'],
]);

function cleanField(raw: string | undefined): string {
  const text = (raw ?? '')
    .trim()
    .replace(/^"([\s\S]*)"$/u, '$1')
    .trim();
  if (!text || text === 'NULL' || text === '<okänd>') return '';
  return /[\p{L}\p{N}]/u.test(text) ? text : '';
}

function labeledTerm(value: string, labels: ReadonlyMap<string, string>) {
  if (!value) return;
  const label = labels.get(value);
  return label ? { value, label_en: label } : { value };
}

interface MedelstadCaseBuilder {
  caseNumber: string;
  caseType: string;
  loepnr: string;
  persons: Array<Record<string, unknown>>;
  places: Array<Record<string, unknown>>;
  sessionDate: GenealogyDate | undefined;
  sessionType: string;
  summary: string;
}

/** Project one joined Medelstad `personposter.csv` row, returning undefined for place-only rows. */
export function projectMedelstadRow(
  values: Record<string, string>,
  summary: string | undefined,
): ProjectedRow | undefined {
  const loepnr = cleanField(values.Löpnr);
  const normGiven = cleanField(values.Norm_förnamn);
  const normSurname = cleanField(values.Normefternamn);
  const recordedName = cleanField(values.FEnamnTitel);
  if (!normGiven && !normSurname && !recordedName) return undefined;

  const standardName = [normGiven, normSurname].filter(Boolean).join(' ');
  const displayName = standardName || recordedName;
  const normTitle = cleanField(values.Norm_titel);
  const normPlace = cleanField(values.Normplats);
  const normParish = cleanField(values.Norm_församling);
  const recordedPlace = cleanField(values.PlatsFörsamling);
  const eventPlace = joined(normPlace, normParish) || recordedPlace;
  const sessionDate = readRegisterDate(cleanField(values.Ting_dag), courtYears);
  const sessionCode = cleanField(values.Ting_typ);
  const sessionLabel = sessionTypes.get(sessionCode) ?? sessionCode;
  const caseNumber = cleanField(values.Mål_nr);
  const caseTypeRaw = cleanField(values.Mål_typ);
  const caseTypeLabel = caseTypes.get(caseTypeRaw) ?? caseTypeRaw;
  const recordId = loepnr ? `se_medelstad_court:${loepnr}` : undefined;

  return {
    first: wordsIndex(normGiven, recordedName),
    last: surnamesIndex(normSurname, recordedName),
    place: placesIndex(normPlace, normParish, recordedPlace),
    record: {
      record_type: 'court case',
      persons: [{ name: displayName, role: 'party' }],
      ...(sessionDate && { event_date: sessionDate }),
      ...(eventPlace && { event_place: eventPlace }),
      ...(recordId && { record_id: recordId }),
      details: present({
        recorded_name: recordedName && recordedName !== displayName ? recordedName : undefined,
        title: normTitle,
        recorded_place: recordedPlace && recordedPlace !== eventPlace ? recordedPlace : undefined,
        session_type: sessionLabel,
        session_type_code: sessionLabel !== sessionCode ? sessionCode : undefined,
        case_number: caseNumber,
        case_type: caseTypeLabel,
        case_type_original: caseTypeLabel !== caseTypeRaw ? caseTypeRaw : undefined,
        case_id: loepnr,
        case_summary: summary ? cleanField(summary) : undefined,
      }),
    },
  };
}

function buildCaseBody(entry: MedelstadCaseBuilder): Record<string, unknown> {
  const citation = present({
    court: 'Medelstad häradsrätt (Blekinge)',
    archive: 'Landsarkivet i Lund (Riksarkivet)',
    series: 'Domboksregister, Medelstad härad',
    case_id: entry.loepnr,
    case_number: entry.caseNumber,
  });
  const event: Record<string, unknown> = {};
  const caseType = labeledTerm(entry.caseType, caseTypes);
  if (caseType) event.type = caseType;
  const date = dated(entry.sessionDate);
  if (date) event.date = date;
  const session = labeledTerm(entry.sessionType, sessionTypes);
  if (session) event.session_type = session;
  if (entry.summary) event.summary = entry.summary;
  if (entry.places.length > 0) event.places = entry.places;

  return {
    citation,
    event,
    persons: entry.persons,
    url: medelstadUrl,
  };
}

export const medelstadSource: SourceDescriptor = {
  id: 'se_medelstad_court',
  kind: 'court case',
  country: ['SE'],
  year_from: 1668,
  year_to: 1750,
  publisher: 'Swedish National Archives (Riksarkivet)',
  url: medelstadUrl,
  filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
  place_filter:
    'the farm, village or parish in Medelstad hundred, Blekinge (Ronneby, Listerby, Förkärla, Edestad, Fridlevstad)',
  access: 'mirror',
  description:
    'District court books (domböcker) of Medelstad häradsrätt (Blekinge), 1668–1750: 88,502 named person entries across 21,676 court cases. Names match both standardized and recorded spellings. Pass record_id (se_medelstad_court:<Loepnr>) to genealogy_get_record to read the full multi-person case, court summary, and all linked places including place-only entries.',
};

export const medelstadFiles: readonly MedelstadMirrorFile[] = [
  {
    source: 'se_medelstad_court',
    item: medelstadUrl,
    name: 'medelstad_csv.zip',
    date: '2023-03-29',
    bytes: 2_965_750,
    md5: '0354421963e522ecf88a4e86c8a6e052',
    layout: medelstadLayout,
    members: ['csv/maal.csv', 'csv/personposter.csv'],
  },
];

export const medelstadTraits: MirrorTraits = {
  pageLimit: 700,
  group: 'court',
  window: 'lifetime',
  historical: false,
};

/**
 * Build-time hook joining `csv/personposter.csv` (`Löpnr`) to `csv/maal.csv` (`Loepnr`) and writing
 * full multi-person court cases (including place-only rows) into `case_records`.
 */
export const medelstadHook: SourceStoreHook = {
  caseRecords: true,
  async *readFileRows(file, chunks, context) {
    const archive = await bufferCheckedFile(file, chunks);
    const summaries = new Map<string, string>();
    for await (const read of csvRows(
      zipMember(archive, 'csv/maal.csv'),
      { name: 'csv/maal.csv', dialect: swedishDialect, signature: medelstadMaalSignature },
      maalColumns,
      context.signal,
    )) {
      const row = read();
      const loepnr = cleanField(row.Loepnr);
      if (loepnr) summaries.set(loepnr, cleanField(row.Maal_referat));
    }

    const cases = new Map<string, MedelstadCaseBuilder>();
    for (const [loepnr, summary] of summaries) {
      cases.set(loepnr, {
        loepnr,
        summary,
        caseNumber: '',
        caseType: '',
        sessionDate: undefined,
        sessionType: '',
        persons: [],
        places: [],
      });
    }

    let personRows = 0;
    let joinedRows = 0;
    for await (const read of csvRows(
      zipMember(archive, 'csv/personposter.csv'),
      {
        name: 'csv/personposter.csv',
        dialect: swedishDialect,
        signature: medelstadPersonSignature,
      },
      personColumns,
      context.signal,
    )) {
      const row = read();
      personRows++;
      const loepnr = cleanField(row.Löpnr);
      const summary = loepnr ? summaries.get(loepnr) : undefined;
      if (summary !== undefined) joinedRows++;

      if (loepnr) {
        let builder = cases.get(loepnr);
        if (!builder) {
          builder = {
            loepnr,
            summary: '',
            caseNumber: '',
            caseType: '',
            sessionDate: undefined,
            sessionType: '',
            persons: [],
            places: [],
          };
          cases.set(loepnr, builder);
        }
        if (!builder.sessionDate) {
          builder.sessionDate = readRegisterDate(cleanField(row.Ting_dag), courtYears);
        }
        if (!builder.sessionType) builder.sessionType = cleanField(row.Ting_typ);
        if (!builder.caseNumber) builder.caseNumber = cleanField(row.Mål_nr);
        if (!builder.caseType) builder.caseType = cleanField(row.Mål_typ);

        const normGiven = cleanField(row.Norm_förnamn);
        const normSurname = cleanField(row.Normefternamn);
        const recordedName = cleanField(row.FEnamnTitel);
        const normTitle = cleanField(row.Norm_titel);
        const normPlace = cleanField(row.Normplats);
        const normParish = cleanField(row.Norm_församling);
        const recordedPlace = cleanField(row.PlatsFörsamling);

        if (normGiven || normSurname || recordedName) {
          const standardName = [normGiven, normSurname].filter(Boolean).join(' ');
          const displayName = standardName || recordedName;
          const place = joined(normPlace, normParish) || recordedPlace;
          builder.persons.push(
            present({
              name: displayName,
              recorded_name:
                recordedName && recordedName !== displayName ? recordedName : undefined,
              title: normTitle,
              place,
              recorded_place: recordedPlace && recordedPlace !== place ? recordedPlace : undefined,
            }),
          );
        } else if (normPlace || normParish || recordedPlace) {
          builder.places.push(
            present({
              place: normPlace,
              parish: normParish,
              recorded: recordedPlace,
            }),
          );
        }
      }

      yield projectMedelstadRow(row, summary);
    }

    if (personRows > 0 && joinedRows === 0) {
      throw new SourceIdentityError('No Medelstad person rows matched csv/maal.csv Loepnr.');
    }

    await writeCaseRecords(
      context.store,
      [...cases.values()].map((entry) => ({
        recordId: `se_medelstad_court:${entry.loepnr}`,
        body: buildCaseBody(entry),
      })),
    );
  },
};
