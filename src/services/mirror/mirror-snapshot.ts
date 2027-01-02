/**
 * @fileoverview Immutable snapshot manifests and durable same-filesystem publication.
 * @module services/mirror/mirror-snapshot
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { open, readdir, rename, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { MirrorStore, SyncGenerator } from '@cyanheads/mcp-ts-core/mirror';
import { z } from 'zod';
import { getServerConfig, mirrorPath } from '../../config/server-config.js';
import {
  type GenealogyRecord,
  historicalCutoffYear,
  type RecordQuery,
  type SourceDescriptor,
} from '../genealogy/records.js';
import type { MirrorQuery } from './mirror-query-worker.js';
import { type MirrorFile, mirrorSources } from './mirror-sources.js';
import { type ProjectedRow, protectedSource } from './project-row.js';
import { lockSnapshot } from './snapshot-lock.js';

export type FileRowsProducer = (
  file: MirrorFile,
  chunks: AsyncIterable<Uint8Array>,
  context: {
    auxiliaryFiles: readonly MirrorFile[];
    cutoff: number | undefined;
    fileIndex: number;
    kind: string;
    signal: AbortSignal;
    store: MirrorStore;
  },
) => AsyncIterable<ProjectedRow | undefined>;

/** Optional per-source build, storage, and query hooks for custom or multi-table mirror sources. */
export interface SourceStoreHook {
  /** Optional post-sync step (such as BIRLS overlap collapse) whose stats persist on the snapshot. */
  afterSync?: (
    store: MirrorStore,
    signal: AbortSignal,
  ) => Promise<Record<string, number> | undefined>;
  /** Auxiliary reference files verified alongside primary files and passed into sync. */
  auxiliaryFiles?: (cutoff: number | undefined) => readonly MirrorFile[];
  /** Custom query translator for stores using a dedicated compact schema (`storeKind` / `workerPath`). */
  buildQuery?: (input: RecordQuery, dbPath: string) => MirrorQuery;
  /** Enable the `case_records` table for `genealogy_get_record` lookups. */
  caseRecords?: boolean | undefined;
  /** Custom SQLite store builder (defaults to `sourceStore(path, { caseRecords, multiParty })`). */
  createStore?: (path: string) => MirrorStore;
  /** Full custom `SyncGenerator` factory (e.g. two-pass streaming or compact columnar ingestion). */
  createSync?: (context: {
    auxiliaryFiles: readonly MirrorFile[];
    cutoff: number | undefined;
    descriptor: SourceDescriptor;
    files: readonly MirrorFile[];
    store: MirrorStore;
  }) => SyncGenerator;
  /** Optional source-specific search notices derived from the query and returned rows. */
  extraNotices?: (input: RecordQuery, records: readonly GenealogyRecord[]) => string[];
  /** Enable `record_parties` + `record_parties_fts` for same-party FTS isolation. */
  multiParty?: boolean | undefined;
  /** Optional one-time preparation run before streaming files (e.g. loading verified auxiliary lookup tables). */
  prepareFiles?: (context: {
    auxiliaryFiles: readonly MirrorFile[];
    cutoff: number | undefined;
    descriptor: SourceDescriptor;
    files: readonly MirrorFile[];
    signal: AbortSignal;
    store: MirrorStore;
  }) => Promise<void>;
  /** Custom per-file row producer (replaces default CSV reading while keeping resume/retry/hashing). */
  readFileRows?: FileRowsProducer;
  /** Custom store verification replacing default `verifyStore` (e.g. compact columnar stores). */
  verifyStore?: (
    store: MirrorStore,
    source: string,
    total: number,
    checkpointWal: boolean,
  ) => Promise<void>;
  /** Trusted compiled/source path to a custom query worker script for a compact store. */
  workerPath?: string | undefined;
}

const sourceHooks = new Map<string, SourceStoreHook>();

/** Register custom store, sync, verification, or query hooks for a mirror source. */
export function registerSourceHook(sourceId: string, hook: SourceStoreHook): void {
  sourceHooks.set(sourceId, hook);
}

/** Retrieve registered custom hooks for a mirror source, if any. */
export function getSourceHook(sourceId: string): SourceStoreHook | undefined {
  return sourceHooks.get(sourceId);
}

/** Sources that index several places for one entry, so each part of `Parish, County` matches on its own. */
const severalPlaces = new Set([
  'african_names',
  'mn_deaths',
  'nsw_convicts',
  'nsw_estates',
  'se_deaths',
  'se_seafarers',
  'se_soldiers',
]);

/** Register a mirror source whose place index holds several distinct places per entry. */
export function registerSeveralPlaces(sourceId: string): void {
  severalPlaces.add(sourceId);
}

/** Whether a mirror source indexes several distinct places per entry. */
export function hasSeveralPlaces(sourceId: string): boolean {
  return severalPlaces.has(sourceId);
}

export const schemaVersion = 1;
export const policyVersion = 1;
export const nameIndexVersion = 2;

const sourceVersions = new Map<string, number>([
  ['mn_deaths', 2],
  ['vt_deaths', 2],
  ['se_deaths', 2],
  ['uk_habitual_criminals', 2],
  ['uk_middlesex_prisoners', 2],
  ['wa_biographical_index', 2],
  ['fi_war_victims_1914_1922', 2],
  ['us_ww2_pows', 2],
]);

/** Build-projection version for one mirror source (defaults to `1`, matching 0.4.2 manifests). */
export function sourceVersion(id: string): number {
  return sourceVersions.get(id) ?? 1;
}

/** Register a per-source projection version to trigger selective rebuilds for that source only. */
export function registerSourceVersion(id: string, version: number): void {
  sourceVersions.set(id, version);
}

/**
 * Exclusive build-time event-year privacy cutoff (`year < cutoff`) for a protected mirror source
 * under `withholdLiving: true`, derived from `historicalCutoffYear(kind) + 1` (`1943` for marriages
 * and divorces, `1927` for births and other protected sources in 2027). Returns `undefined` when
 * `withholdLiving` is false or the source is not row-gated by event year.
 */
export function sourceMirrorCutoff(
  sourceId: string,
  withholdLiving: boolean,
  now = new Date(),
): number | undefined {
  if (!withholdLiving || !protectedSource(sourceId)) return undefined;
  const descriptor = mirrorSources.find(({ id }) => id === sourceId);
  if (!descriptor) return undefined;
  return historicalCutoffYear(descriptor.kind, now) + 1;
}

/** Inclusive decedent birth-year cutoff (`current_utc_year - 85`, `1942` in 2027) for `mn_deaths` parents. */
export function parentCutoffYear(now = new Date()): number {
  return now.getUTCFullYear() - 85;
}

/** Per-source inclusive parent birth-year cutoff for sources that gate living parents at build time. */
export function sourceParentCutoff(
  sourceId: string,
  withholdLiving: boolean,
  now = new Date(),
): number | undefined {
  return withholdLiving && sourceId === 'mn_deaths' ? parentCutoffYear(now) : undefined;
}

/** Inclusive latest visible event year built into `manifest` for a protected mirror source. */
export function builtSourceYearTo(manifest: Snapshot, sourceId: string): number | undefined {
  if (!manifest.withholdLiving || !protectedSource(sourceId)) return undefined;
  const entry = Object.hasOwn(manifest.sources, sourceId) ? manifest.sources[sourceId] : undefined;
  if (!entry) return undefined;
  const exclusive = entry.cutoff ?? manifest.cutoff;
  return exclusive === undefined ? undefined : exclusive - 1;
}

const generationSchema = z.string().regex(/^generation-[0-9a-f-]{36}$/);
const fileSchema = z
  .object({
    source: z.string(),
    item: z.string(),
    date: z.iso.date(),
    name: z.string(),
    bytes: z.number().int().positive(),
    md5: z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .optional(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    layout: z.string(),
    page: z.url().optional(),
  })
  .refine((value) => value.md5 !== undefined || value.sha256 !== undefined, {
    message: 'Mirror file manifest entry requires md5 or sha256.',
  });

const sourceSnapshotSchema = z.object({
  storage: generationSchema,
  total: z.number().int().positive(),
  asOf: z.iso.date(),
  nameIndexVersion: z.number().int().positive().optional(),
  sourceVersion: z.number().int().positive().optional(),
  /** Exclusive build-time event-year privacy cutoff (`historicalCutoffYear(kind) + 1`). */
  cutoff: z.number().int().optional(),
  /** Inclusive build-time parent birth-year cutoff (`current_utc_year - 85`) for `mn_deaths`. */
  parentCutoff: z.number().int().optional(),
  files: z.array(fileSchema).min(1),
  auxiliaryFiles: z.array(fileSchema).optional(),
  fileCounts: z
    .array(
      z.object({
        input: z.number().int().nonnegative(),
        accepted: z.number().int().nonnegative(),
        excluded: z.number().int().nonnegative(),
      }),
    )
    .min(1),
  overlap: z.record(z.string(), z.number().int().nonnegative()).optional(),
});

const snapshotSchema = z.object({
  version: z.literal(schemaVersion),
  policyVersion: z.literal(policyVersion),
  withholdLiving: z.boolean(),
  cutoff: z.number().int().optional(),
  publishedAt: z.iso.datetime(),
  sources: z.record(z.string(), sourceSnapshotSchema),
});

export type Snapshot = z.infer<typeof snapshotSchema>;
export type SourceSnapshot = z.infer<typeof sourceSnapshotSchema>;

/** Separate protected and local-only opt-out generation namespaces. */
export function mirrorRoot(): string {
  return join(mirrorPath(), getServerConfig().withholdLiving ? 'protected' : 'local-unprotected');
}

/** Read a small local JSON file; a missing marker means there is no snapshot or stage. */
export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return undefined;
    throw err;
  }
}

/** Read readiness metadata, retrying when publication races with removal of a retired generation. */
export function readSnapshot(
  root: string,
  withholdLiving: boolean,
): { generation: string; manifest: Snapshot } | undefined {
  const path = join(root, 'active.json');
  for (;;) {
    const generation = parseGeneration(readJson(path));
    if (!generation) return undefined;
    const manifest = readGeneration(root, generation, withholdLiving);
    if (readJson(path) === generation) return manifest && { generation, manifest };
  }
}

/** A generation's manifest, limited to the policy-compatible sources whose stores are on disk. */
function readGeneration(
  root: string,
  generation: string,
  withholdLiving: boolean,
): Snapshot | undefined {
  const manifest = snapshotSchema.safeParse(readJson(join(root, generation, 'manifest.json')));
  if (!manifest.success || manifest.data.withholdLiving !== withholdLiving) return undefined;
  const now = new Date();
  const defaultMaxCutoff = historicalCutoffYear('birth', now) + 1;
  const { cutoff } = manifest.data;
  if (withholdLiving && (cutoff === undefined || cutoff > defaultMaxCutoff)) return undefined;
  const maxParentCutoff = parentCutoffYear(now);
  const sources = Object.fromEntries(
    Object.entries(manifest.data.sources).filter(([id, entry]) => {
      if (!statSync(join(root, entry.storage, `${id}.sqlite`), { throwIfNoEntry: false })?.isFile())
        return false;
      if (!withholdLiving) return true;
      const allowedCutoff = sourceMirrorCutoff(id, true, now);
      if (allowedCutoff !== undefined) {
        const builtCutoff = entry.cutoff ?? cutoff;
        if (builtCutoff === undefined || builtCutoff > allowedCutoff) return false;
      }
      if (entry.parentCutoff !== undefined && entry.parentCutoff > maxParentCutoff) return false;
      return true;
    }),
  );
  return Object.keys(sources).length > 0 ? { ...manifest.data, sources } : undefined;
}

/** Under the volume's build lock, reclaim stores no active or staged generation needs. */
export async function reclaimRetiredStores(
  root: string,
  withholdLiving: boolean,
  signal: AbortSignal,
): Promise<void> {
  using _lock = await lockSnapshot(root, 'reclaim', signal);
  const active = readSnapshot(root, withholdLiving);
  if (!active) return;
  const staged = parseGeneration(readJson(join(root, 'building.json')));
  const keep = Map.groupBy(Object.entries(active.manifest.sources), ([, entry]) => entry.storage);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    signal.throwIfAborted();
    if (
      !entry.isDirectory() ||
      !parseGeneration(entry.name) ||
      (entry.name === staged && staged !== active.generation)
    )
      continue;
    const directory = join(root, entry.name);
    const stores = keep.get(entry.name);
    if (!stores && entry.name !== active.generation) {
      await rm(directory, { recursive: true, force: true });
      continue;
    }
    const retained = new Set(stores?.map(([source]) => source));
    for (const { id } of mirrorSources) {
      if (retained.has(id)) continue;
      for (const suffix of ['', '-shm', '-wal', '-journal']) {
        await rm(join(directory, `${id}.sqlite${suffix}`), { force: true });
      }
    }
  }
}

export function newGeneration(): string {
  return `generation-${randomUUID()}`;
}

export function parseGeneration(value: unknown): string | undefined {
  const result = generationSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

/** Sync a file or directory entry so a completed pointer survives a host interruption. */
export async function syncPath(path: string): Promise<void> {
  const file = await open(path, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

/** Persist JSON to a new inode before atomically replacing the old path. */
export async function publishJson(path: string, value: unknown): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(value));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, path);
  } catch (err) {
    await unlink(temp).catch((cleanup: unknown) => {
      if (!(cleanup instanceof Error && 'code' in cleanup && cleanup.code === 'ENOENT'))
        throw cleanup;
    });
    throw err;
  }
}
