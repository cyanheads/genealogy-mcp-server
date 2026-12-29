/** @fileoverview Cross-generation storage retention and reclamation. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm, watch } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { buildMirror } from '../../src/services/mirror/mirror-build.js';
import { mirrorRoot, readJson, readSnapshot } from '../../src/services/mirror/mirror-snapshot.js';
import { expectParity } from '../records/fixtures.js';
import { csv, fixtureArchive, installFixtureSignatures } from './archive-fixture.js';

let volume: string;
let restore: () => unknown;

beforeEach(async () => {
  volume = await mkdtemp(join(tmpdir(), 'genealogy-mirror-reclaim-'));
  vi.stubEnv('GENEALOGY_MIRROR_PATH', volume);
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
  restore = installFixtureSignatures();
});

it.each(['finishes', 'exits abruptly'])(
  'reclaims a retired generation after a pinned reader %s',
  async (exit) => {
    const archive = fixtureArchive('va_birls');
    const signal = AbortSignal.timeout(15_000);
    const original = await buildMirror('refresh', signal);
    const updatedFile = archive.files.find(({ layout }) => layout === 'birls_update');
    if (!updatedFile || !original.sources.va_birls) throw new Error('Missing synthetic source');
    const root = mirrorRoot();
    const oldFile = join(root, original.sources.va_birls.storage, 'va_birls.sqlite');
    const child = spawn(
      'bun',
      [
        '-e',
        `
    import { once } from 'node:events';
    import { join } from 'node:path';
    import { lockSnapshot } from './src/services/mirror/snapshot-lock.ts';
    import { readSnapshot } from './src/services/mirror/mirror-snapshot.ts';
    import { sourceStore } from './src/services/mirror/mirror-store.ts';
    const root = process.argv[1];
    using pin = await lockSnapshot(root, 'read', AbortSignal.timeout(5000));
    const snapshot = readSnapshot(root, true);
    const entry = snapshot?.manifest.sources.va_birls;
    if (!entry) throw new Error('Missing pinned source.');
    console.log(snapshot.generation);
    await once(process.stdin, 'data');
    process.stdin.destroy();
    const store = sourceStore(join(root, entry.storage, 'va_birls.sqlite'));
    try { console.log(await store.count()); } finally { await store.close(); }
  `,
        root,
      ],
      { stdio: ['pipe', 'pipe', 'inherit'], signal },
    );
    const lines = createInterface({ input: child.stdout });
    const done = once(child, 'close');
    try {
      const [generation] = await once(lines, 'line', { signal });
      expect(generation).toBe(original.sources.va_birls.storage);
      const db = new DatabaseSync(join(root, 'snapshot-lock.sqlite'));
      try {
        expect(() => db.exec('BEGIN EXCLUSIVE')).toThrow();
      } finally {
        db.close();
      }
      archive.bytes.set(
        updatedFile.name,
        csv('birls_update', [['Fixture', 'Changed', '', '1880', '1950', '', 'F']]),
      );
      const events = watch(root, { signal })[Symbol.asyncIterator]();
      try {
        const next = events.next();
        const replacement = buildMirror('refresh', signal).then(
          () => ({}),
          (error: unknown) => ({ error }),
        );
        await next;
        while (readSnapshot(root, true)?.generation === generation) {
          if ((await events.next()).done)
            throw new Error('Snapshot watch ended before publication.');
        }
        await access(oldFile);
        if (exit === 'finishes') {
          const count = once(lines, 'line', { signal });
          child.stdin.end('\n');
          expect(await count).toEqual(['8']);
          expect((await done)[0]).toBe(0);
        } else {
          child.kill('SIGKILL');
          expect((await done)[1]).toBe('SIGKILL');
        }
        const outcome = await replacement;
        if ('error' in outcome) throw outcome.error;
        await expect(access(oldFile)).rejects.toHaveProperty('code', 'ENOENT');
      } finally {
        await events.return?.(undefined);
      }
      const result = await runToolContract(searchRecordsTool, {
        source: 'va_birls',
        last_name: 'Changed',
      });
      expectParity(result);
      expect(result.structuredContent).toMatchObject({
        total: 1,
        records: [{ persons: [{ name: 'Fixture Changed' }] }],
      });
    } finally {
      lines.close();
      child.kill();
      await done;
    }
  },
  20_000,
);

it('keeps resumable staging files during a no-op refresh', async () => {
  const archive = fixtureArchive('va_birls');
  const signal = new AbortController().signal;
  const original = await buildMirror('refresh', signal);
  const updatedFile = archive.files.find(({ layout }) => layout === 'birls_update');
  const bytes = updatedFile && archive.bytes.get(updatedFile.name);
  if (!updatedFile || !bytes) throw new Error('Missing synthetic file');
  const controller = new AbortController();
  archive.bytes.set(
    updatedFile.name,
    csv('birls_update', [['Fixture', 'Changed', '', '1880', '1950', '', 'F']]),
  );
  archive.setIntercept(() => {
    controller.abort();
    return new Response(null, { status: 503 });
  });
  await expect(buildMirror('refresh', controller.signal)).rejects.toHaveProperty(
    'name',
    'AbortError',
  );
  const marker = readJson(join(mirrorRoot(), 'building.json'));
  if (typeof marker !== 'string') throw new Error('Missing staged generation marker');
  const store = join(mirrorRoot(), marker, 'va_birls.sqlite');
  await access(store);
  archive.bytes.set(updatedFile.name, bytes);
  archive.setIntercept();
  const reused = await buildMirror('refresh', signal);
  expect(reused.publishedAt).toBe(original.publishedAt);
  await access(store);
});

afterEach(async () => {
  restore();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(volume, { recursive: true, force: true });
});

it('removes the replaced source store and retains reused stores from the same generation', async () => {
  const archive = fixtureArchive('va_birls', 'ny_deaths_pre1957');
  const signal = new AbortController().signal;
  const original = await buildMirror('refresh', signal);
  const updatedFile = archive.files.find(({ layout }) => layout === 'birls_update');
  if (!updatedFile || !original.sources.va_birls || !original.sources.ny_deaths_pre1957) {
    throw new Error('Missing synthetic source');
  }
  const prior = join(mirrorRoot(), original.sources.va_birls.storage, 'va_birls.sqlite');
  const reused = join(
    mirrorRoot(),
    original.sources.ny_deaths_pre1957.storage,
    'ny_deaths_pre1957.sqlite',
  );
  archive.bytes.set(
    updatedFile.name,
    csv('birls_update', [['Fixture', 'Changed', '', '1880', '1950', '', 'F']]),
  );
  const replacement = await buildMirror('refresh', signal);
  expect(replacement.sources.va_birls?.storage).not.toBe(original.sources.va_birls.storage);
  expect(replacement.sources.ny_deaths_pre1957?.storage).toBe(
    original.sources.ny_deaths_pre1957.storage,
  );
  await access(reused);
  await expect(access(prior)).rejects.toHaveProperty('code', 'ENOENT');
});
