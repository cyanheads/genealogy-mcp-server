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
import { historicalCutoffYear } from '../genealogy/records.js';
import { SourceIdentityError } from './download.js';
import {
  getSourceHook,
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
  type SourceStoreHook,
  schemaVersion,
  sourceMirrorCutoff,
  sourceParentCutoff,
  sourceVersion,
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
import { ensureMirrorSourcesRegistered } from './register-sources.js';
import { lockSnapshot } from './snapshot-lock.js';

ensureMirrorSourcesRegistered();

function openSourceStore(path: string, hook?: SourceStoreHook) {
  return (
    hook?.createStore?.(path) ??
    sourceStore(path, {
      caseRecords: hook?.caseRecords,
      multiParty: hook?.multiParty,
    })
  );
}

async function buildSource(
  root: string,
  storage: string,
  descriptor: (typeof mirrorSources)[number],
  files: readonly MirrorFile[],
  auxiliaryFiles: readonly MirrorFile[],
  signal: AbortSignal,
  sourceCutoff: number | undefined,
  parentCutoff: number | undefined,
): Promise<SourceSnapshot> {
  const path = join(root, storage, `${descriptor.id}.sqlite`);
  const hook = getSourceHook(descriptor.id);
  const store = openSourceStore(path, hook);
  const syncCutoff = sourceCutoff ?? (parentCutoff !== undefined ? parentCutoff + 1 : undefined);
  const prepareFiles = hook?.prepareFiles;
  let result: SourceSnapshot;
  try {
    const sync = hook?.createSync
      ? hook.createSync({ auxiliaryFiles, cutoff: syncCutoff, descriptor, files, store })
      : mirrorSync(files, descriptor.kind, syncCutoff, {
          auxiliaryFiles,
          multiParty: hook?.multiParty,
          prepare: prepareFiles
            ? (prepSignal) =>
                prepareFiles({
                  auxiliaryFiles,
                  cutoff: syncCutoff,
                  descriptor,
                  files,
                  signal: prepSignal,
                  store,
                })
            : undefined,
          readFileRows: hook?.readFileRows,
          store,
        });
    const mirror = defineMirror({
      name: descriptor.id,
      store,
      sync,
      syncLeaseTtlMs: 600_000,
    });
    if (!(await mirror.ready())) await mirror.runSync({ mode: 'init', signal });
    signal.throwIfAborted();
    const overlap = hook?.afterSync
      ? await hook.afterSync(store, signal)
      : descriptor.id === 'va_birls'
        ? await collapseBirls(store)
        : undefined;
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
    const verify = hook?.verifyStore ?? verifyStore;
    await verify(store, descriptor.id, total, true);
    const asOf = [...files, ...auxiliaryFiles]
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
      ...(auxiliaryFiles.length > 0 && { auxiliaryFiles: [...auxiliaryFiles] }),
      fileCounts,
      total,
      asOf,
      nameIndexVersion,
      sourceVersion: sourceVersion(descriptor.id),
      ...(sourceCutoff !== undefined && { cutoff: sourceCutoff }),
      ...(parentCutoff !== undefined && { parentCutoff }),
      ...(overlap && { overlap }),
    };
  } finally {
    await store.close();
  }
  await syncPath(path);
  return result;
}

function sameFiles(
  left: SourceSnapshot['files'] | undefined,
  right: readonly MirrorFile[],
  compareBytes = true,
): boolean {
  const actual = left ?? [];
  return (
    actual.length === right.length &&
    right.every((file, index) => {
      const prior = actual[index];
      return (
        prior?.item === file.item &&
        prior.name === file.name &&
        prior.date === file.date &&
        (!compareBytes ||
          (prior.md5 === file.md5 && prior.sha256 === file.sha256 && prior.bytes === file.bytes)) &&
        prior.layout === file.layout
      );
    })
  );
}

function sourceMatches(
  id: string,
  previous: SourceSnapshot | undefined,
  manifestCutoff: number | undefined,
  expectedCutoff: number | undefined,
  expectedParentCutoff: number | undefined,
  files: readonly MirrorFile[],
  auxiliaryFiles: readonly MirrorFile[],
  compareBytes: boolean,
): boolean {
  if (!previous) return false;
  const previousCutoff = protectedSource(id)
    ? (previous.cutoff ?? manifestCutoff)
    : previous.cutoff;
  return (
    previous.nameIndexVersion === nameIndexVersion &&
    (previous.sourceVersion ?? 1) === sourceVersion(id) &&
    previousCutoff === expectedCutoff &&
    previous.parentCutoff === expectedParentCutoff &&
    sameFiles(previous.files, files, compareBytes) &&
    sameFiles(previous.auxiliaryFiles, auxiliaryFiles, compareBytes)
  );
}

/** Whether a published generation was built under these cutoffs, versions, and files for every source. */
function snapshotMatches(
  snapshot: Snapshot,
  cutoff: number | undefined,
  cutoffFor: (id: string) => number | undefined,
  parentCutoffFor: (id: string) => number | undefined,
  files: readonly MirrorFile[],
  auxBySource: ReadonlyMap<string, readonly MirrorFile[]>,
  compareBytes: boolean,
): boolean {
  return (
    snapshot.cutoff === cutoff &&
    mirrorSources.every(({ id }) =>
      sourceMatches(
        id,
        snapshot.sources[id],
        snapshot.cutoff,
        cutoffFor(id),
        parentCutoffFor(id),
        files.filter((file) => file.source === id),
        auxBySource.get(id) ?? [],
        compareBytes,
      ),
    )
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
    const now = new Date();
    const cutoff = withholdLiving ? historicalCutoffYear('birth', now) + 1 : undefined;
    const cutoffFor = (id: string) => sourceMirrorCutoff(id, withholdLiving, now);
    const parentCutoffFor = (id: string) => sourceParentCutoff(id, withholdLiving, now);
    const selected = selectMirrorFiles(cutoffFor);
    const selectedAux = new Map<string, readonly MirrorFile[]>();
    const flatAux: MirrorFile[] = [];
    for (const { id } of mirrorSources) {
      const aux = getSourceHook(id)?.auxiliaryFiles?.(cutoffFor(id)) ?? [];
      if (aux.length > 0) {
        selectedAux.set(id, aux);
        flatAux.push(...aux);
      }
    }
    if (
      mode === 'init' &&
      active &&
      snapshotMatches(
        active.manifest,
        cutoff,
        cutoffFor,
        parentCutoffFor,
        selected,
        selectedAux,
        false,
      )
    ) {
      await reclaimRetiredStores(root, withholdLiving, signal);
      return active.manifest;
    }

    const verifiedAll = await verifySourceFiles(
      [...selected, ...flatAux],
      signal,
      mode === 'refresh' || active !== undefined,
    );
    const mirrorFiles = verifiedAll.slice(0, selected.length);
    const verifiedAuxBySource = new Map<string, MirrorFile[]>();
    let auxOffset = selected.length;
    for (const [id, aux] of selectedAux) {
      verifiedAuxBySource.set(id, verifiedAll.slice(auxOffset, auxOffset + aux.length));
      auxOffset += aux.length;
    }
    if (
      active &&
      snapshotMatches(
        active.manifest,
        cutoff,
        cutoffFor,
        parentCutoffFor,
        mirrorFiles,
        verifiedAuxBySource,
        true,
      )
    ) {
      await reclaimRetiredStores(root, withholdLiving, signal);
      return active.manifest;
    }
    const selectedLayouts = new Set<string>(verifiedAll.map(({ layout }) => layout));
    const plan = createHash('sha256')
      .update(
        JSON.stringify({
          schemaVersion,
          policyVersion,
          nameIndexVersion,
          withholdLiving,
          cutoff,
          sourceVersions: Object.fromEntries(
            mirrorSources.map(({ id }) => [id, sourceVersion(id)]),
          ),
          sourceCutoffs: Object.fromEntries(
            mirrorSources.map(({ id }) => [id, cutoffFor(id) ?? null]),
          ),
          parentCutoffs: Object.fromEntries(
            mirrorSources.map(({ id }) => [id, parentCutoffFor(id) ?? null]),
          ),
          layoutSignatures: Object.fromEntries(
            Object.entries(layoutSignatures).filter(([layout]) => selectedLayouts.has(layout)),
          ),
          mirrorFiles,
          auxiliaryFiles: Object.fromEntries(verifiedAuxBySource),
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
        const auxFiles = verifiedAuxBySource.get(descriptor.id) ?? [];
        const previous = active?.manifest.sources[descriptor.id];
        const expectedCutoff = cutoffFor(descriptor.id);
        const expectedParentCutoff = parentCutoffFor(descriptor.id);
        if (
          sourceMatches(
            descriptor.id,
            previous,
            active?.manifest.cutoff,
            expectedCutoff,
            expectedParentCutoff,
            files,
            auxFiles,
            true,
          ) &&
          previous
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
          auxFiles,
          signal,
          expectedCutoff,
          expectedParentCutoff,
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
    const hook = getSourceHook(id);
    const store = openSourceStore(join(root, source.storage, `${id}.sqlite`), hook);
    try {
      const verify = hook?.verifyStore ?? verifyStore;
      await verify(store, id, source.total, false);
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
