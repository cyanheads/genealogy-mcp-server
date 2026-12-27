/**
 * @fileoverview Immutable snapshot manifests and durable same-filesystem publication.
 * @module services/mirror/mirror-snapshot
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { open, readdir, rename, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { getServerConfig, mirrorPath } from '../../config/server-config.js';
import { mirrorSources } from './mirror-sources.js';
import { lockSnapshot } from './snapshot-lock.js';

export const schemaVersion = 1;
export const policyVersion = 1;
export const nameIndexVersion = 2;

const generationSchema = z.string().regex(/^generation-[0-9a-f-]{36}$/);
const fileSchema = z.object({
  source: z.string(),
  item: z.string(),
  date: z.iso.date(),
  name: z.string(),
  bytes: z.number().int().positive(),
  md5: z.string().regex(/^[0-9a-f]{32}$/),
  layout: z.string(),
  page: z.url().optional(),
});

const sourceSnapshotSchema = z.object({
  storage: generationSchema,
  total: z.number().int().positive(),
  asOf: z.iso.date(),
  nameIndexVersion: z.number().int().positive().optional(),
  files: z.array(fileSchema).min(1),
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

/** A generation's manifest, limited to the sources whose stores are on disk. */
function readGeneration(
  root: string,
  generation: string,
  withholdLiving: boolean,
): Snapshot | undefined {
  const manifest = snapshotSchema.safeParse(readJson(join(root, generation, 'manifest.json')));
  if (!manifest.success || manifest.data.withholdLiving !== withholdLiving) return undefined;
  const { cutoff } = manifest.data;
  if (withholdLiving && (cutoff === undefined || cutoff > new Date().getUTCFullYear() - 100))
    return undefined;
  const sources = Object.fromEntries(
    Object.entries(manifest.data.sources).filter(([id, { storage }]) =>
      statSync(join(root, storage, `${id}.sqlite`), { throwIfNoEntry: false })?.isFile(),
    ),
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
