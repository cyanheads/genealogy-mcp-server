/**
 * @fileoverview Enslaved.org mirror descriptor, files, traits, and two-pass streaming sync hook.
 * @module services/mirror/enslaved/source
 */
import type { SyncGenerator, SyncPage } from '@cyanheads/mcp-ts-core/mirror';
import { z } from 'zod';
import type { RecordSource, SourceDescriptor } from '../../genealogy/records.js';
import { retryPause, SourceIdentityError } from '../download.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import type { MirrorFile } from '../mirror-sources.js';
import {
  formatFileCheckpoint,
  openSourceFile,
  toRecordRow,
  verifiedFileStats,
} from '../mirror-sync.js';
import { EnslavedPass1Builder, type EnslavedPass1Index } from './index-builder.js';
import { isPersonEntity, projectEnslavedPerson } from './project-person.js';
import { peekItemNumericId, streamWikibaseDump } from './wikibase-stream.js';

export type EnslavedMirrorFile = Omit<MirrorFile, 'layout'> & { readonly layout: 'enslaved_org' };

/** Reviewed Enslaved.org Wikibase dump served from MSU Matrix Manta (CC BY 4.0). */
export const enslavedFiles = [
  {
    source: 'enslaved_org',
    item: 'https://manta.matrix.msu.edu/msumatrix/public/exports/wikibase/2bde7b5b/',
    page: 'https://enslaved.org/data/',
    name: 'latest.wikibase.dump.json.gz',
    date: '2026-03-31',
    bytes: 464_379_438,
    md5: '83bad92f926b2388e4707fd2ef43235d',
    layout: 'enslaved_org',
  },
] as const satisfies readonly EnslavedMirrorFile[];

/** Static source descriptor for Enslaved.org (42 historical datasets, 731,482 people). */
export const enslavedSource: SourceDescriptor = {
  id: 'enslaved_org',
  kind: 'enslaved and archival person',
  country: [
    'US',
    'BR',
    'GB',
    'JM',
    'CU',
    'PR',
    'SL',
    'BS',
    'BB',
    'TT',
    'GY',
    'NG',
    'BJ',
    'GN',
    'CM',
    'AO',
    'CG',
    'CD',
    'GA',
    'GH',
    'LR',
    'GW',
    'MZ',
    'TG',
    'GQ',
  ],
  year_from: 1508,
  year_to: 1957,
  source_rows: 731_482,
  as_of: '2026-03-31',
  publisher: 'Enslaved.org (Matrix, Michigan State University, CC BY 4.0)',
  url: 'https://enslaved.org/data/',
  metadata_url: 'https://docs.enslaved.org/lod/',
  filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
  place_filter:
    'any linked event place or place hierarchy, modern country, or recorded origin (Louisiana, Virginia, Maranhão, Brazil, Havana, Jamaica, London)',
  access: 'mirror',
  description:
    'Enslaved.org joins 42 historical datasets (731,482 people, 1508–1957, CC BY 4.0) documenting enslaved people, enslavers, officials, and free people of color across the Americas, Africa, and Europe. Records include roles, statuses, occupations, ages, ethnolinguistic origins, linked events and places, family and ownership relationships, and dataset citations with JSDP DOIs. Single-word names match both first_name and last_name. The SlaveVoyages subset overlaps with african_names and is flagged in details.overlaps_source. Under the historical privacy policy, potentially living people in the three post-cutoff datasets (CSI Dixie, Black Virginians in Blue, Take Them In Families) are withheld and scrubbed from relatives’ links.',
};

/**
 * Provider traits registered in `mirror-provider.ts`.
 * `enslaved_org` registers in `protectedSources` (for January cutoff rebuilds) while keeping
 * `historical: false` (matching `se_seafarers`) so confirmed-deceased people with post-cutoff
 * death events remain searchable.
 */
export const enslavedTraits: Pick<RecordSource, 'pageLimit'> & Partial<RecordSource> = {
  pageLimit: 500,
  group: 'other',
  window: 'lifetime',
  historical: false,
};

/** Registration markers mirrored in `register-sources.ts` (`registerProtectedSource`, `registerSeveralPlaces`). */
export const enslavedProtected = true;
export const enslavedSeveralPlaces = true;

const cursorSchema = z.object({
  file: z.number().int().min(0),
  ordinal: z.number().int().min(0),
  accepted: z.number().int().min(0),
});

async function runPass1(
  file: MirrorFile,
  cutoff: number | undefined,
  signal: AbortSignal,
): Promise<EnslavedPass1Index> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_800_000)]);
  for (let attempt = 0; ; attempt++) {
    try {
      const attemptSignal = AbortSignal.any([deadline, AbortSignal.timeout(3_600_000)]);
      const chunks = await openSourceFile(file, attemptSignal, attempt);
      const builder = new EnslavedPass1Builder(cutoff);
      for await (const entity of streamWikibaseDump(file, chunks, attemptSignal)) {
        if (entity) builder.ingest(entity);
      }
      return builder.finalize(file.name);
    } catch (err) {
      await retryPause(err, attempt, deadline);
    }
  }
}

async function* runPass2Pages(
  file: MirrorFile,
  fileIndex: number,
  index: EnslavedPass1Index,
  resume: z.infer<typeof cursorSchema>,
  earlier: ReturnType<typeof verifiedFileStats>,
  signal: AbortSignal,
  attempt: number,
): AsyncGenerator<SyncPage> {
  const chunks = await openSourceFile(file, signal, attempt);
  let entityCount = 0;
  let ordinal = 0;
  let accepted = resume.accepted;
  let batch: SyncPage['records'] = [];

  const shouldParseLine = (line: string): boolean => {
    const qid = peekItemNumericId(line);
    // Fast skip for non-Person and withheld items; fall back to full parse if prefix is non-standard.
    return qid === undefined ? true : index.isKeptPerson(qid);
  };

  for await (const entity of streamWikibaseDump(file, chunks, signal, { shouldParseLine })) {
    entityCount++;
    if (!entity || !isPersonEntity(entity)) continue;
    ordinal++;
    if (ordinal <= resume.ordinal) continue;
    const projected = projectEnslavedPerson(entity, index);
    if (projected) {
      accepted++;
      batch.push(toRecordRow(fileIndex, ordinal, projected));
    }
    if (batch.length >= 1000 || ordinal % 10_000 === 0) {
      yield {
        records: batch,
        cursor: JSON.stringify({ file: fileIndex, ordinal, accepted }),
      };
      batch = [];
    }
  }

  if (entityCount !== index.entityCount) {
    throw new SourceIdentityError(
      `Enslaved.org Pass 2 entity count diverged from Pass 1 for ${file.name}.`,
    );
  }
  // Pass 2 fast-skips withheld Person lines, so total input equals all Pass 1 Persons.
  const totalInput = index.personCount;
  if (ordinal < resume.ordinal || accepted > totalInput) {
    throw new SourceIdentityError(`Enslaved.org resume position mismatch for ${file.name}.`);
  }
  yield {
    records: batch,
    cursor: JSON.stringify({ file: fileIndex + 1, ordinal: 0, accepted: 0 }),
    checkpoint: formatFileCheckpoint([...earlier, { input: totalInput, accepted }]),
  };
}

/**
 * Create the two-pass streaming `SyncGenerator` for `enslaved_org`.
 * Pass 1 streams the `.json.gz` dump over HTTPS, validates schema IDs and `P15` licensing, builds
 * compact in-memory lookup tables (discarding `P29`/`P25`), and resolves privacy withholding.
 * Pass 2 re-streams and re-verifies exact `bytes` and `md5`, projecting kept Persons with withheld
 * IDs scrubbed from every relationship list before SQLite writes.
 */
export function createEnslavedSync(
  files: readonly MirrorFile[],
  cutoff: number | undefined,
): SyncGenerator {
  return async function* ({ cursor, checkpoint, signal }) {
    let resume =
      cursor === undefined
        ? { file: 0, ordinal: 0, accepted: 0 }
        : cursorSchema.parse(JSON.parse(cursor));
    let earlier = verifiedFileStats(checkpoint);
    if (
      resume.file !== earlier.length ||
      resume.file > files.length ||
      resume.accepted > resume.ordinal ||
      (resume.file === files.length && resume.ordinal !== 0)
    ) {
      throw new SourceIdentityError('Mirror resume position exceeds the reviewed source files.');
    }
    for (const [index, file] of files.entries()) {
      signal.throwIfAborted();
      if (index < resume.file) continue;
      const pass1Index = await runPass1(file, cutoff, signal);
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_800_000)]);
      for (let attempt = 0; ; attempt++) {
        try {
          const attemptSignal = AbortSignal.any([deadline, AbortSignal.timeout(3_600_000)]);
          for await (const page of runPass2Pages(
            file,
            index,
            pass1Index,
            resume,
            earlier,
            attemptSignal,
            attempt,
          )) {
            yield page;
            if (page.cursor) resume = cursorSchema.parse(JSON.parse(page.cursor));
            if (page.checkpoint) earlier = verifiedFileStats(page.checkpoint);
          }
          break;
        } catch (err) {
          await retryPause(err, attempt, deadline);
        }
      }
    }
  };
}

/** Store sync and notice hook registered for `enslaved_org` in `register-sources.ts`. */
export const enslavedHook: SourceStoreHook = {
  createSync: ({ files, cutoff }) => createEnslavedSync(files, cutoff),
  extraNotices: (_input, records) =>
    records.some((record) => record.details.overlaps_source === 'african_names')
      ? [
          'Some results come from Enslaved.org’s SlaveVoyages project, which overlaps with the african_names source (67,459 liberated Africans, 1819–1845). Compare voyage and person details across both sources before counting them as separate people.',
        ]
      : [],
};
