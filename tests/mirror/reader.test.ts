/** @fileoverview Serving searches against disposable published mirrors. */
import { ChildProcess, spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { searchRecordsTool } from '../../src/mcp-server/tools/definitions/search-records.tool.js';
import { buildMirror } from '../../src/services/mirror/mirror-build.js';
import { readMirrorCaseRecord } from '../../src/services/mirror/mirror-reader.js';
import { searchMirror } from '../../src/services/mirror/mirror-service.js';
import { mirrorRoot } from '../../src/services/mirror/mirror-snapshot.js';
import { expectParity, resultText } from '../records/fixtures.js';
import { fixtureArchive, installFixtureSignatures } from './archive-fixture.js';

vi.mock(import('node:child_process'), { spy: true });

let directory: string;
let restoreSignatures: () => unknown;
const query = { source: 'oh_births', last_name: "O'North" };

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'genealogy-reader-test-'));
  vi.stubEnv('GENEALOGY_MIRROR_PATH', directory);
  vi.stubEnv('GENEALOGY_MIRROR_ENABLED', 'true');
  vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
  vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
  restoreSignatures = installFixtureSignatures();
  fixtureArchive('oh_births');
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(spawn).mockRestore();
  restoreSignatures();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

it('uses the published FTS index and leaves its database and sidecars untouched', async () => {
  vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
  const manifest = await buildMirror('refresh', new AbortController().signal);
  const storage = manifest.sources.oh_births?.storage;
  if (!storage) throw new Error('Missing synthetic source.');
  const generation = join(mirrorRoot(), storage);
  const file = join(generation, 'oh_births.sqlite');
  const original = await readFile(file);
  const paths = (await readdir(generation)).sort();

  const valid = await runToolContract(searchRecordsTool, { ...query, limit: 1, offset: 1 });
  expectParity(valid);
  expect(valid.structuredContent).toMatchObject({
    total: 6,
    offset: 1,
    has_more: true,
    next_offset: 2,
    records: [{ persons: [{ name: 'Marie Éva O’North', role: 'child' }] }],
  });
  expect(await readFile(file)).toEqual(original);
  expect((await readdir(generation)).sort()).toEqual(paths);

  {
    using damaged = new DatabaseSync(file);
    damaged.exec('DROP TABLE records_fts');
  }
  const before = await readFile(file);
  const damagedPaths = (await readdir(generation)).sort();
  const rejected = await runToolContract(searchRecordsTool, query);
  const recovery = 'Try again later or ask the operator to verify the mirror.';
  expect(rejected).toMatchObject({
    isError: true,
    structuredContent: {
      error: { code: JsonRpcErrorCode.DatabaseError, data: { recovery: { hint: recovery } } },
    },
  });
  expect(resultText(rejected)).toContain('Could not query the published mirror store');
  expect(resultText(rejected)).toContain(recovery);
  expect(resultText(rejected)).not.toContain(directory);
  expect(await readFile(file)).toEqual(before);
  expect((await readdir(generation)).sort()).toEqual(damagedPaths);
}, 15_000);

it('queues excess readers and keeps cancelled children pinned until they close', async () => {
  await buildMirror('refresh', new AbortController().signal);
  const children: ChildProcess[] = [];
  vi.mocked(spawn).mockImplementation((_command, _args, options) => {
    const child = Object.defineProperties(new ChildProcess(), {
      stdin: { value: new PassThrough() },
      stdout: { value: new PassThrough() },
    });
    expect(options?.killSignal).toBe('SIGKILL');
    options?.signal?.addEventListener('abort', () => child.emit('error', options.signal?.reason), {
      once: true,
    });
    children.push(child);
    return child;
  });

  const input = { ...query, limit: 1, offset: 0 };
  const active = new AbortController();
  const pending = new AbortController();
  const cleanup = new AbortController();
  const first = runToolContract(searchRecordsTool, input, { context: { signal: active.signal } });
  const second = searchMirror(input, cleanup.signal);
  const cancelled = searchMirror(input, pending.signal);
  const fourth = searchMirror(input, cleanup.signal);
  const results = Promise.allSettled([first, second, cancelled, fourth]);
  const finish = (child: ChildProcess | undefined) => {
    child?.stdout?.emit('data', Buffer.from('{"total":0,"rows":[]}'));
    child?.emit('close', 0);
  };
  try {
    await setImmediate();
    expect(children).toHaveLength(2);
    const queuedReason = new DOMException('Cancelled while queued', 'AbortError');
    const cancelledCheck = expect(cancelled).rejects.toBe(queuedReason);
    pending.abort(queuedReason);
    await cancelledCheck;
    expect(children).toHaveLength(2);

    const runningReason = new DOMException('Cancelled while running', 'AbortError');
    active.abort(runningReason);
    await setImmediate();
    expect(children).toHaveLength(2);
    finish(children[1]);
    await second;
    // The successor receives the second reader's slot, while the aborted child
    // keeps the first slot and its snapshot pin until its close event.
    await setImmediate();
    expect(children).toHaveLength(3);
    finish(children[2]);
    await fourth;
    using lock = new DatabaseSync(join(mirrorRoot(), 'snapshot-lock.sqlite'));
    expect(() => lock.exec('BEGIN EXCLUSIVE')).toThrow();
    children[0]?.emit('close', null, 'SIGKILL');
    const result = await first;
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
    });
    expect(resultText(result)).toMatch(/cancelled/i);
    expect(() => lock.exec('BEGIN EXCLUSIVE')).not.toThrow();
  } finally {
    active.abort();
    pending.abort();
    cleanup.abort();
    for (const child of children) finish(child);
    await results;
  }
}, 15_000);

it('reports typed mirror_timeout with retryable and recovery hint when a worker query times out (#88)', async () => {
  await buildMirror('refresh', new AbortController().signal);
  vi.mocked(spawn).mockImplementation((_command, _args, options) => {
    const child = Object.defineProperties(new ChildProcess(), {
      stdin: { value: new PassThrough() },
      stdout: { value: new PassThrough() },
    });
    options?.signal?.addEventListener(
      'abort',
      () => {
        child.emit('error', options.signal?.reason);
        child.emit('close', null, 'SIGKILL');
      },
      { once: true },
    );
    return child;
  });
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 48_000 ? realTimeout(20) : realTimeout(ms),
  );
  const timedOut = await runToolContract(searchRecordsTool, query);
  expect(timedOut).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: JsonRpcErrorCode.Timeout,
        data: {
          reason: 'mirror_timeout',
          retryable: true,
          recovery: { hint: 'Narrow the name or year range and retry.' },
        },
      },
    },
  });
  expect(resultText(timedOut)).toContain('mirror_timeout');
  expect(resultText(timedOut)).toContain('Narrow the name or year range and retry.');

  // Case record worker lookup also surfaces typed mirror_timeout on timeout and preserves caller abort.
  await expect(
    readMirrorCaseRecord('/nonexistent/case.sqlite', 'case:1', realTimeout(20)),
  ).rejects.toMatchObject({
    code: JsonRpcErrorCode.Timeout,
    data: {
      reason: 'mirror_timeout',
      retryable: true,
      recovery: { hint: 'Narrow the name or year range and retry.' },
    },
  });

  const cancelled = new AbortController();
  const reason = new DOMException('Caller cancelled case lookup', 'AbortError');
  cancelled.abort(reason);
  await expect(
    readMirrorCaseRecord('/nonexistent/case.sqlite', 'case:1', cancelled.signal),
  ).rejects.toBe(reason);
}, 15_000);

it('types deadline expiry while queued in reserveMirrorReader as upstream_timeout while preserving caller cancellation (#88)', async () => {
  await buildMirror('refresh', new AbortController().signal);
  const children: ChildProcess[] = [];
  vi.mocked(spawn).mockImplementation((_command, _args, options) => {
    const child = Object.defineProperties(new ChildProcess(), {
      stdin: { value: new PassThrough() },
      stdout: { value: new PassThrough() },
    });
    options?.signal?.addEventListener(
      'abort',
      () => {
        child.emit('error', options.signal?.reason);
        child.emit('close', null, 'SIGKILL');
      },
      { once: true },
    );
    children.push(child);
    return child;
  });

  const hold = new AbortController();
  const input = { ...query, limit: 1, offset: 0 };
  const s1 = searchMirror(input, hold.signal);
  const s2 = searchMirror(input, hold.signal);
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  try {
    await setImmediate();
    expect(children).toHaveLength(2);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
      ms === 48_000 ? realTimeout(25) : realTimeout(ms),
    );
    const queuedTimeout = await runToolContract(searchRecordsTool, input);
    expect(queuedTimeout).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: JsonRpcErrorCode.Timeout,
          data: {
            reason: 'upstream_timeout',
            retryable: true,
            recovery: { hint: 'The source did not answer. Retry in a minute.' },
          },
        },
      },
    });
  } finally {
    hold.abort();
    await Promise.allSettled([s1, s2]);
  }
}, 15_000);
