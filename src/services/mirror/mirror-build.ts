/**
 * @fileoverview Out-of-band source building, verification and atomic generation replacement.
 * @module services/mirror/mirror-build
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { defineMirror, openSqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { logger, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '../../config/server-config.js';
import { SourceIdentityError } from './download.js';
import {
  mirrorRoot,
  nameIndexVersion,
  newGeneration,
  parseGeneration,
  policyVersion,
  publishJson,
  readJson,
  readSnapshot,
  reclaimRetiredStores,
  type Snapshot,
  type SourceSnapshot,
  schemaVersion,
  syncPath,
} from './mirror-snapshot.js';
import {
  layoutSignatures,
  type MirrorFile,
  mirrorSources,
  selectMirrorFiles,
} from './mirror-sources.js';
import { collapseBirls, sourceStore, verifyStore } from './mirror-store.js';
import { mirrorSync, verifiedFileStats, verifySourceFiles } from './mirror-sync.js';
import { protectedSource } from './project-row.js';
import { lockSnapshot } from './snapshot-lock.js';

async function buildSource(
  root: string,
  storage: string,
  descriptor: (typeof mirrorSources)[number],
  files: readonly MirrorFile[],
  signal: AbortSignal,
  cutoff?: number,
): Promise<SourceSnapshot> {
  const path = join(root, storage, `${descriptor.id}.sqlite`);
  const store = sourceStore(path);
  let result: SourceSnapshot;
  try {
    const mirror = defineMirror({
      name: descriptor.id,
      store,
      sync: mirrorSync(files, descriptor.kind, cutoff),
      syncLeaseTtlMs: 600_000,
    });
    if (!(await mirror.ready())) await mirror.runSync({ mode: 'init', signal });
    signal.throwIfAborted();
    const overlap = descriptor.id === 'va_birls' ? await collapseBirls(store) : undefined;
    const total = await store.count();
    const counts = verifiedFileStats((await store.readState()).checkpoint);
    const accepted = counts.reduce((sum, file) => sum + file.accepted, 0);
    if (
      counts.length !== files.length ||
      counts.some((file) => file.input < file.accepted) ||
      total + (overlap?.collapsed ?? 0) !== accepted
    ) {
      throw new SourceIdentityError(
        `Record totals did not reconcile with verified inputs for ${descriptor.id}.`,
      );
    }
    await verifyStore(store, descriptor.id, total, true);
    const asOf = files
      .map((file) => file.date)
      .sort()
      .at(-1);
    if (!asOf) throw new Error(`No selected files for ${descriptor.id}.`);
    const fileCounts = counts.map(({ input, accepted }) => ({
      input,
      accepted,
      excluded: input - accepted,
    }));
    result = {
      storage,
      files: [...files],
      fileCounts,
      total,
      asOf,
      nameIndexVersion,
      ...(overlap && { overlap }),
    };
  } finally {
    await store.close();
  }
  await syncPath(path);
  return result;
}

function sameFiles(
  left: SourceSnapshot['files'],
  right: readonly MirrorFile[],
  compareBytes = true,
): boolean {
  return (
    left.length === right.length &&
    right.every((file, index) => {
      const prior = left[index];
      return (
        prior?.item === file.item &&
        prior.name === file.name &&
        prior.date === file.date &&
        (!compareBytes || (prior.md5 === file.md5 && prior.bytes === file.bytes)) &&
        prior.layout === file.layout
      );
    })
  );
}

/** Whether a published generation was built under this cutoff from the same files for every source. */
function snapshotMatches(
  snapshot: Snapshot,
  cutoff: number | undefined,
  files: readonly MirrorFile[],
  compareBytes: boolean,
): boolean {
  return (
    snapshot.cutoff === cutoff &&
    mirrorSources.every(({ id }) => {
      const source = snapshot.sources[id];
      return (
        source !== undefined &&
        source.nameIndexVersion === nameIndexVersion &&
        sameFiles(
          source.files,
          files.filter((file) => file.source === id),
          compareBytes,
        )
      );
    })
  );
}

/** Validate upstream metadata and publish every verified, locally searchable store together. */
export async function buildMirror(
  mode: 'init' | 'refresh',
  signal: AbortSignal,
): Promise<Snapshot> {
  const { withholdLiving } = getServerConfig();
  const root = mirrorRoot();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const lock = await openSqliteHandle(join(root, 'build-lock.sqlite'), { busyTimeoutMs: 100 });
  try {
    // A lock on a separate database remains held across awaits and is released by the OS on process exit.
    lock.exec('BEGIN IMMEDIATE');
    signal.throwIfAborted();
    const active = readSnapshot(root, withholdLiving);
    const cutoff = withholdLiving ? new Date().getUTCFullYear() - 100 : undefined;
    const selected = selectMirrorFiles(cutoff);
    if (mode === 'init' && active && snapshotMatches(active.manifest, cutoff, selected, false)) {
      await reclaimRetiredStores(root, withholdLiving, signal);
      return active.manifest;
    }

    const mirrorFiles = await verifySourceFiles(
      selected,
      signal,
      mode === 'refresh' || active !== undefined,
    );
    if (active && snapshotMatches(active.manifest, cutoff, mirrorFiles, true)) {
      await reclaimRetiredStores(root, withholdLiving, signal);
      return active.manifest;
    }
    const selectedLayouts = new Set(mirrorFiles.map(({ layout }) => layout));
    const plan = createHash('sha256')
      .update(
        JSON.stringify({
          schemaVersion,
          policyVersion,
          nameIndexVersion,
          withholdLiving,
          cutoff,
          layoutSignatures: Object.fromEntries(
            Object.entries(layoutSignatures).filter(([layout]) =>
              selectedLayouts.has(layout as keyof typeof layoutSignatures),
            ),
          ),
          mirrorFiles,
        }),
      )
      .digest('hex');
    const stagePointer = join(root, 'building.json');
    let generation = parseGeneration(readJson(stagePointer));
    if (
      !generation ||
      generation === active?.generation ||
      readJson(join(root, generation, 'build-plan.json')) !== plan
    ) {
      // A previous stage may already have been published if the process stopped immediately after the pointer swap.
      if (generation && !readJson(join(root, generation, 'manifest.json'))) {
        await rm(join(root, generation), { recursive: true, force: true });
      }
      generation = newGeneration();
      await mkdir(join(root, generation), { mode: 0o700 });
      await publishJson(join(root, generation, 'build-plan.json'), plan);
      await syncPath(join(root, generation));
      await publishJson(stagePointer, generation);
      await syncPath(root);
    }
    const directory = join(root, generation);
    const sources: Snapshot['sources'] = Object.create(null);
    try {
      for (const descriptor of mirrorSources) {
        signal.throwIfAborted();
        const files = mirrorFiles.filter((file) => file.source === descriptor.id);
        const previous = active?.manifest.sources[descriptor.id];
        const protectedYear = protectedSource(descriptor.id) ? cutoff : undefined;
        if (
          previous &&
          previous.nameIndexVersion === nameIndexVersion &&
          (!protectedSource(descriptor.id) || active?.manifest.cutoff === cutoff) &&
          sameFiles(previous.files, files)
        ) {
          sources[descriptor.id] = previous;
          continue;
        }
        logger.info(
          'Building archived record source',
          requestContextService.createRequestContext({
            operation: 'mirror-build',
            additionalContext: { source: descriptor.id, files: files.length },
          }),
        );
        sources[descriptor.id] = await buildSource(
          root,
          generation,
          descriptor,
          files,
          signal,
          protectedYear,
        );
      }
    } catch (err) {
      if (err instanceof SourceIdentityError) await rm(directory, { recursive: true, force: true });
      throw err;
    }
    signal.throwIfAborted();
    const manifest = {
      version: schemaVersion,
      policyVersion,
      withholdLiving,
      ...(cutoff !== undefined && { cutoff }),
      publishedAt: new Date().toISOString(),
      sources,
    } satisfies Snapshot;
    await publishJson(join(directory, 'manifest.json'), manifest);
    await syncPath(directory);
    signal.throwIfAborted();
    await publishJson(join(root, 'active.json'), generation);
    await syncPath(root);
    await reclaimRetiredStores(root, withholdLiving, signal);
    return manifest;
  } finally {
    lock.close();
  }
}

/** Verify every published SQLite store, then fail if a source has not been built. */
export async function verifyMirror(signal: AbortSignal): Promise<Snapshot> {
  const root = mirrorRoot();
  using pin = existsSync(root) ? await lockSnapshot(root, 'read', signal) : undefined;
  const active = pin && readSnapshot(root, getServerConfig().withholdLiving);
  if (!active) throw new Error('No compatible published mirror generation. Run mirror:init first.');
  for (const [id, source] of Object.entries(active.manifest.sources)) {
    signal.throwIfAborted();
    const store = sourceStore(join(root, source.storage, `${id}.sqlite`));
    try {
      await verifyStore(store, id, source.total);
    } finally {
      await store.close();
    }
  }
  const missing = mirrorSources.filter(({ id }) => !Object.hasOwn(active.manifest.sources, id));
  if (missing.length > 0) {
    throw new Error(
      `Mirror sources not built yet: ${missing.map(({ id }) => id).join(', ')}. Run mirror:init to build them.`,
    );
  }
  return active.manifest;
}
