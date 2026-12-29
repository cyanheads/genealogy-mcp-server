/**
 * @fileoverview CIR Famine Irish passenger and manifest records, NARA 609801.
 * @module services/mirror/nara/irish
 */
import type { SourceDescriptor } from '../../genealogy/records.js';
import { SourceIdentityError } from '../download.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import { bufferCheckedFile } from '../mirror-sync.js';
import { cirCodes, naraFilters, naraPublisher, passengerRecord } from './arrivals.js';
import {
  fetchWithRetry,
  type ManifestHeader,
  type NaraCodeTables,
  naraBaseUrl,
  parseGenEdocArchive,
  parseNaraArrivalDate,
} from './code-tables.js';
import { fixedRecords } from './fixed-records.js';

const naid = '609801';
const accession = 'NN3-CIR-93-003';

/** A collection selected by either country, with origin recorded separately for each passenger. */
export const irishSource: SourceDescriptor = {
  id: 'us_irish_famine_arrivals',
  access: 'mirror',
  kind: 'passenger arrival',
  country: ['US', 'IE'],
  year_from: 1846,
  year_to: 1851,
  source_rows: 604596,
  count_date: '2026-12-29',
  publisher: naraPublisher,
  url: `https://catalog.archives.gov/id/${naid}`,
  filters: [...naraFilters],
  place_filter: 'town of last residence, when recorded (Dublin, Tyrone)',
  description: `Famine Irish passenger index of arrivals at New York, 1846–1851, from U.S. Customs manifests (${accession}). Includes passengers from Great Britain and elsewhere. Birth years are estimates from arrival date and age. Some manifest IDs cover two voyages. Use manifest_id without a name and compare arrival dates. A relation describes a passenger’s recorded family role, not a link to a particular person.`,
};

const collection = {
  source: irishSource.id,
  item: `${naraBaseUrl}FamIr/`,
  page: irishSource.url,
  date: '2024-02-09',
};

/** FIPAS passenger data, 130 columns plus CRLF. */
export const irishFile: MirrorFile = {
  ...collection,
  layout: 'nara_irish',
  name: 'RG200.FAMIR.Y4651.zip',
  members: ['RG200.FAMIR.Y4651.txt'],
  bytes: 5504493,
  md5: '297db12a05a460a9978e0d34b4e39060',
};

const auxiliary: MirrorFile[] = [
  {
    ...collection,
    layout: 'nara_irish_manifest',
    name: 'IRISH.MHR.txt',
    bytes: 164526,
    md5: '835b7cdbbfd85a3a1e49d15f23569d0a',
  },
  {
    ...collection,
    layout: 'nara_irish_country',
    name: 'IRISH.CTY.txt',
    bytes: 504,
    md5: '24bbc5210bbd42592874034ae772bd13',
  },
  {
    ...collection,
    layout: 'nara_irish_port',
    name: 'IRISH.PRT.txt',
    bytes: 2572,
    md5: '160a34e8ec88974ae6a3147a7dccc7dd',
  },
  cirCodes(irishSource.id),
];

/** IRISH.README.txt describes column 41, but the codes occupy column 21. U here means uncle.
 * F conflicts with the ages and sexes of the recorded passengers. R has no documented meaning. */
const relations = new Map([
  ['A', 'aunt'],
  ['B', 'brother'],
  ['C', 'cousin'],
  ['D', 'daughter'],
  ['G', 'stepson'],
  ['H', 'husband'],
  ['L', 'in-law'],
  ['M', 'mother'],
  ['N', 'niece or nephew'],
  ['P', 'father'],
  ['S', 'son'],
  ['T', 'sister'],
  ['U', 'uncle'],
  ['W', 'wife'],
  ['Y', 'grandparent'],
  ['Z', 'grandchild'],
]);

/** IRISH.README.txt, column 103. T differs from the TRNCOD table of the other CIR collections. */
const transit = new Map([
  ['S', 'Staying in the US'],
  ['I', 'In transit, final destination not US, or country of origin'],
  ['T', 'Temporary visit'],
  ['R', 'Return trip to the US, but not a citizen of the US'],
  ['C', 'Citizen of the US'],
]);

/**
 * Codes from the collection’s own occupation list (576_1DP.pdf), read on its page images. It wins
 * over OCCCOD, which supplies every other code. Covers each printed code that occurs in the file and
 * that OCCCOD lacks or gives another meaning. Differences of spelling alone keep the OCCCOD wording.
 * Left raw: CRR (courier or curer), FNSHR (finisher or furnisher), DRL (driller or doctor of law),
 * DRE (printed “drafe”), SLMK (printed “sale maker”), and codes on neither list, such as REL.
 */
const irishOccupations = new Map([
  ['BBLK', 'BONNET BLOCKER'],
  ['BCKM', 'BRICKMAKER'],
  ['BLKP', 'BLOCKPRINTER'],
  ['BTC', 'BOOTCLOSER'],
  ['BTMK', 'BOATMAKER'],
  ['BTMKR', 'BOOTMAKER'],
  ['CB', 'COWBOY'],
  ['CBMKR', 'COMBMAKER'],
  ['CCHBLDR', 'COACHBUILDER'],
  ['CCMCHT', 'COMM. MERCHANT'],
  ['CFR', 'CONFESSOR'],
  ['CHAS', 'CHASSEUR'],
  ['CHND', 'CHANDLER'],
  ['CHPTR', 'COACH PAINTER'],
  ['CLCP', 'CALICO PRINTER'],
  ['CPPRNTR', 'COPPERPLATE PRINTER'],
  ['CRMCHT', 'CORN MERCHANT'],
  ['CRNM', 'CORN MILLER'],
  ['CST', 'CORSET-STAY MAKER'],
  ['CTMNF', 'COTTON MANUFACTURER'],
  ['CVER', 'CIVIL ENGINEER'],
  ['DARY', 'DAIRYMAN'],
  ['DKYMN', 'DONKEYMAN'],
  ['DNR', 'DREINER'],
  ['DSK', 'DIE SINKER'],
  ['DVSTDNT', 'DIVINITY STUDENT'],
  ['FEFNDR', 'IRON FOUNDER'],
  ['FINA', 'FINANCE AGENT'],
  ['FMLA', 'FARMERS & LABORERS'],
  ['FMLAMCS', 'FARMERS, LABORERS & MECHANICS'],
  ['FRG', 'FORGEMAN'],
  ['FRMN', 'FOREMAN/FIREMAN'],
  ['FRSMCS', 'FARMERS & MECHANICS'],
  ['FUKP', 'FURNACE KEEPER'],
  ['FYMN', 'FOUNDRYMAN'],
  ['FYSVNT', 'FAMILY SERVANT'],
  ['GLSR', 'GLASSER'],
  ['GUL', 'GUILDER'],
  ['HCKLR', 'HACKLER'],
  ['HSCK', 'HOUSE COOK'],
  ['JOBB', 'JOBBER'],
  ['LABRW', 'LABORER WIFE'],
  ['LDAGNT', 'LAND AGENT'],
  ['LNMFTR', 'LINEN MANUFACTURER'],
  ['LRFH', 'LEATHER DRESSER/FINISHER'],
  ['LSTM', 'LAST MAKER'],
  ['LT', 'LIEUTENANT'],
  ['MACHMKR', 'MACHINE MAKER'],
  ['MKR', 'MAKER'],
  ['MLOV', 'MILL OVERSEER/MANAGER'],
  ['MNRE', 'MINE ENGINEER'],
  ['MO', 'MOTHER'],
  ['MP', 'M.P.'],
  ['MR', 'MEALER'],
  ['MSMK', 'MASON MAKER'],
  ['NAY', 'NAVVY'],
  ['NDM', 'NEEDLE MANUFACTURER'],
  ['NER', 'NEARER'],
  ['NVYCPT', 'NAVY CAPTAIN'],
  ['PLGM', 'PLOUGHMAN'],
  ['PLGMKR', 'PLOUGHMAKER'],
  ['PLH', 'POLISHER'],
  ['PMS', 'POST MISTRESS'],
  ['POST', 'POST OFFICER'],
  ['PPMKR', 'PAPER MAKER/PIPE MAKER'],
  ['PPTR', 'PROPRIETOR'],
  ['PRCH', 'PREACHER'],
  ['PTBY', 'POT BOY'],
  ['RCENGR', 'ROYAL CORPS OF ENGINEERS'],
  ['RLR', 'RULER'],
  ['SBRK', 'SHIPBROKER'],
  ['SHFM', 'SHEPHERD, SHEEP DEALER/FARMER/HERDER'],
  ['SHPC', "SHIP'S CARPENTER"],
  ['SHPMKR', 'SHIP MAKER'],
  ['SHPO', 'SHIP OWNER'],
  ['SHPR', 'SHIPPER'],
  ['SMD', 'SMIDTH'],
  ['SPAT', 'SUPERATTENDENT'],
  ['SPMK', 'SPRINGMAKER'],
  ['STDLR', 'STONE DEALER'],
  ['STKMKR', 'STOCK MAKER'],
  ['STWST', 'STEWARD-OF-THE-STORES'],
  ['SVYR', 'SURVEYOR'],
  ['SWMKR', 'SAWMAKER'],
  ['TBMK', 'TABLE MAKER'],
  ['TCHRL', 'TEACHER OF LANGUAGES'],
  ['TIR', 'TINNER'],
  ['TRD', 'TRADER/NEGOTIATOR'],
  ['TRDM', 'TRADE MAN'],
  ['VCLT', 'VICTUALLER'],
  ['WET', 'WATERMAN'],
  ['WLCM', 'WOOL COMBER/WOOL STAPLER'],
  ['WLDR', 'WOOL DRESSER'],
  ['WLMCHT', 'WOOL MERCHANT/DEALER/DRAPER'],
  ['WRHSMN', 'WAREHOUSE MAN'],
]);

interface IrishTables extends NaraCodeTables {
  headers: Map<string, ManifestHeader[]>;
}

async function loadTables(files: readonly MirrorFile[], signal: AbortSignal): Promise<IrishTables> {
  const byLayout = new Map(files.map((file) => [file.layout, file]));
  const read = (layout: MirrorFile['layout']) => {
    const file = byLayout.get(layout);
    if (!file) throw new SourceIdentityError(`Missing reference file for ${layout}.`);
    return fetchWithRetry(file, signal, (chunks) => bufferCheckedFile(file, chunks));
  };
  const codes = await parseGenEdocArchive(await read('nara_genedoc'), 'G_R_It_GenEdoc.zip', signal);
  const lookup = async (layout: 'nara_irish_country' | 'nara_irish_port') => {
    const entries = new Map<string, string>();
    for (const line of (await read(layout)).toString('latin1').trimEnd().split('\r\n')) {
      const code = line.slice(0, 3);
      if (!/^\d{3} .+/u.test(line) || entries.has(code))
        throw new SourceIdentityError(`Invalid ${layout} entry.`);
      entries.set(code, line.slice(4).trim());
    }
    return entries;
  };
  const headers = new Map<string, ManifestHeader[]>();
  for (const line of (await read('nara_irish_manifest')).toString('latin1').split('\r\n')) {
    if (!line) continue;
    const mid = line.slice(0, 8);
    const arrDate = line.slice(34, 44);
    const voyages = headers.get(mid) ?? [];
    if (
      line.length !== 49 ||
      !/^\d{8}$/u.test(mid) ||
      !/^\d{2}-\d{2}-\d{4}$/u.test(arrDate) ||
      voyages.some((v) => v.arrDate === arrDate)
    )
      throw new SourceIdentityError('Invalid or duplicate Famine Irish manifest header.');
    voyages.push({ arrDate, ship: line.slice(9, 30).trim(), port: line.slice(30, 33) });
    headers.set(mid, voyages);
  }
  if (!headers.size) throw new SourceIdentityError('Missing Famine Irish manifest headers.');
  return {
    ...codes,
    transit,
    occupations: new Map([...codes.occupations, ...irishOccupations]),
    countries: await lookup('nara_irish_country'),
    embarkationPorts: await lookup('nara_irish_port'),
    headers,
  };
}

function passenger(line: string, tables: IrishTables) {
  const mid = line.slice(111, 119).trim().padStart(8, '0');
  const date = line.slice(120, 130).replaceAll(' ', '0');
  const mdY = `${date.slice(0, 2)}-${date.slice(3, 5)}-${date.slice(6)}`;
  const arrivalDate = parseNaraArrivalDate(mdY.replaceAll('-', '/'));
  const voyages = tables.headers.get(mid);
  const header = voyages?.find((v) => v.arrDate === mdY);
  const port = (code: string) => {
    const name = tables.embarkationPorts.get(code) ?? code;
    return name === 'UNKNOWN' ? '' : name;
  };
  const passengerPort = line.slice(107, 110).trim().padStart(3, '0');
  const age = line.slice(41, 44).trim();
  const row = passengerRecord(
    {
      LN: line.slice(0, 20),
      FN: line.slice(21, 40),
      AGE: age === '912' ? '' : age,
      SEX: line[45] ?? '',
      OCC: line.slice(47, 57),
      LITR: line.slice(57, 58),
      COUNTRY: line.slice(58, 61).trim().padStart(3, '0'),
      LRES: line.slice(62, 82),
      DEST: line.slice(82, 102),
      PASG: line.slice(102, 105),
    },
    tables,
    {
      mid,
      catalogNaid: naid,
      arrivalDate,
      arrivalPort: 'NEW YORK',
      accession,
      ship: header?.ship === 'Unknown' ? '' : (header?.ship ?? ''),
      embarkationPort: port(passengerPort),
    },
  );
  if (!row) return;
  const details = row.record.details;
  const relation = line.slice(20, 21).trim();
  if (relation) details.relation = relations.get(relation) ?? relation;
  if (age === '900') details.age = 'born at sea';
  // 800 means unknown. Any other age without a documented meaning (912, 144, 166, 234) keeps its code.
  if (age && age !== '800' && details.age === undefined) details.age_code = age;
  if (!header) {
    details.manifest_date_discrepancy = voyages?.length
      ? voyages.map((v) => v.arrDate)
      : 'no matching header';
  } else if (header.port !== passengerPort && port(header.port)) {
    details.ship_embarkation_port = port(header.port);
  }
  return row;
}

/** Join by identifier AND date. An unmatched header must never overwrite a passenger date. */
export const irishHook: SourceStoreHook = {
  auxiliaryFiles: () => auxiliary,
  async *readFileRows(file, chunks, { auxiliaryFiles, signal }) {
    const tables = await loadTables(auxiliaryFiles, signal);
    for await (const line of fixedRecords(file, chunks, 130, signal)) yield passenger(line, tables);
  },
  extraNotices: (input) =>
    input.birth_year_from !== undefined || input.birth_year_to !== undefined
      ? ['Birth years are estimated from the passenger’s arrival date and age.']
      : [],
};
