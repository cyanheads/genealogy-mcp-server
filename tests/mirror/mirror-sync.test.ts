/** @fileoverview Archive metadata trust, byte-level parsing and durable within-file resume. */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineMirror } from '@cyanheads/mcp-ts-core/mirror';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sourceStore } from '../../src/services/mirror/mirror-store.js';
import {
  mirrorSync,
  verifiedFileStats,
  verifySourceFiles,
} from '../../src/services/mirror/mirror-sync.js';
import {
  RO_WAYBACK_MIN_GAP_MS,
  roWarDeadFiles,
} from '../../src/services/mirror/romania/manifest.js';
import { csv, installFixtureSignatures, swedishCsv, zip } from './archive-fixture.js';
import { failingStream, partialResponse } from './stream-helpers.js';

let restoreSignatures: () => unknown;
const signal = () => new AbortController().signal;

beforeEach(() => {
  restoreSignatures = installFixtureSignatures();
});

afterEach(() => {
  restoreSignatures();
  vi.unstubAllGlobals();
});

function identity(body: string) {
  return {
    source: 'va_birls',
    item: 'synthetic-BIRLS',
    name: 'fixture main.csv',
    date: '2024-12-24',
    layout: 'birls_main' as const,
    bytes: Buffer.byteLength(body),
    md5: createHash('md5').update(body).digest('hex'),
  };
}

function metadata(file: ReturnType<typeof identity>) {
  return {
    metadata: {
      identifier: file.item,
      publicdate: `${file.date}T00:00:00Z`,
      licenseurl: 'https://creativecommons.org/publicdomain/mark/1.0/',
    },
    files: [{ name: file.name, size: String(file.bytes), md5: file.md5 }],
  };
}

const oneRow = csv('birls_main', [['SSN-NEVER-PERSIST', 'Fixture', 'Person', '1880', '1950', 'F']]);

it.each([
  ['identity', 'synthetic-other'],
  ['license', 'https://example.test/terms'],
  ['date', '2024-12-25T00:00:00Z'],
  ['digest', 'a'.repeat(32)],
  ['duplicate', ''],
] as const)('rejects changed metadata %s before downloading', async (change, value) => {
  const file = identity(oneRow);
  const response = metadata(file);
  const candidate = response.files[0];
  if (!candidate) throw new Error('Synthetic metadata fixture missing');
  switch (change) {
    case 'identity':
      response.metadata.identifier = value;
      break;
    case 'license':
      response.metadata.licenseurl = value;
      break;
    case 'date':
      response.metadata.publicdate = value;
      break;
    case 'digest':
      candidate.md5 = value;
      break;
    case 'duplicate':
      response.files.push(candidate);
      break;
  }
  const fetch = vi.fn(() => Response.json(response));
  vi.stubGlobal('fetch', fetch);
  await expect(verifySourceFiles([file], signal())).rejects.toThrow(/identity|terms|file metadata/);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  'https://example.test/0/items/synthetic-BIRLS/fixture%20main.csv',
  'http://ia123456.us.archive.org/0/items/synthetic-BIRLS/fixture%20main.csv',
  'https://ia123456.us.archive.org/0/items/synthetic-BIRLS/other.csv',
  'https://ia123456.us.archive.org/0/items/synthetic-BIRLS/fixture%20main.csv?token=excluded',
])('rejects an unreviewed redirect without contacting it', async (location) => {
  const fetch = vi.fn(() => new Response(null, { status: 302, headers: { location } }));
  vi.stubGlobal('fetch', fetch);
  const generator = mirrorSync([identity(oneRow)], 'death')({ mode: 'init', signal: signal() });
  await expect(generator.next()).rejects.toThrow(/redirected/);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('follows an exact HTTPS storage redirect and recognizes a split BOM', async () => {
  const body = csv(
    'birls_main',
    [['SSN-NEVER-PERSIST', 'Fixture', 'Person', '1880', '1950', 'F']],
    true,
  );
  const bytes = Buffer.from(body);
  const fetch = vi.fn((url: URL) => {
    if (url.hostname === 'archive.org')
      return new Response(null, {
        status: 302,
        headers: {
          location: 'https://ia123456.us.archive.org/0/items/synthetic-BIRLS/fixture%20main.csv',
        },
      });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of [bytes.subarray(0, 1), bytes.subarray(1, 2), bytes.subarray(2)])
          controller.enqueue(chunk);
        controller.close();
      },
    });
    return new Response(stream);
  });
  vi.stubGlobal('fetch', fetch);
  const gen = mirrorSync([identity(body)], 'death')({ mode: 'init', signal: signal() });
  const first = await gen.next();
  expect(first.value).toMatchObject({
    records: [{ id: '0:000000000001', body: expect.stringContaining('Fixture Person') }],
    checkpoint: '01/[{"input":1,"accepted":1}]',
  });
  expect(JSON.stringify(first.value)).not.toContain('SSN-NEVER-PERSIST');
  expect((await gen.next()).done).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('rejects a reordered reviewed header and never reports row data from parse errors', async () => {
  const wrongHeader = oneRow.replace('SSN,FIRST_NM', 'FIRST_NM,SSN');
  const malformedRow = oneRow.replace('"SSN-NEVER-PERSIST"', 'SSN-NEVER-PERSIST"');
  for (const [body, message] of [
    [wrongHeader, 'CSV header changed'],
    [malformedRow, 'Could not decode reviewed CSV rows'],
  ] as const) {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Response(body)),
    );
    const gen = mirrorSync([identity(body)], 'death')({ mode: 'init', signal: signal() });
    const result = gen.next();
    await expect(result).rejects.toHaveProperty('message', `${message} for fixture main.csv.`);
    await expect(result).rejects.not.toHaveProperty('cause');
    await expect(gen.next()).resolves.toEqual({ done: true, value: undefined });
  }
});

it('retains the row cursor across an interruption and rehashes the entire file before completion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'genealogy-ingest-test-'));
  const store = sourceStore(join(root, 'resume.sqlite'));
  try {
    const rows = Array.from({ length: 1002 }, (_, index) => [
      'SSN-NEVER-PERSIST',
      'Fixture',
      `Row${index + 1}`,
      '1880',
      '1950',
      'F',
    ]);
    const body = csv('birls_main', rows);
    const file = identity(body);
    const fetch = vi.fn(() => new Response(body));
    vi.stubGlobal('fetch', fetch);
    const interruption = new AbortController();
    const sourceSync = mirrorSync([file], 'death');
    const first = defineMirror({
      name: 'va_birls',
      store,
      async *sync(context) {
        for await (const page of sourceSync(context)) {
          yield page;
          interruption.abort();
        }
      },
    });
    await expect(
      first.runSync({ mode: 'init', signal: interruption.signal }),
    ).rejects.toHaveProperty('name', 'AbortError');
    expect(await store.count()).toBe(1000);
    const partial = await store.readState();
    expect(partial.cursor).toBe('{"file":0,"ordinal":1000,"accepted":1000}');
    expect(partial.checkpoint).toBeUndefined();
    expect(await first.ready()).toBe(false);

    const resumed = defineMirror({ name: 'va_birls', store, sync: sourceSync });
    fetch.mockReturnValueOnce(new Response(body.replace('"Row1"', '"Edit"')));
    await expect(resumed.runSync({ mode: 'init', signal: signal() })).rejects.toThrow(
      'Download size, digest or resume position did not match',
    );
    expect(await resumed.ready()).toBe(false);
    expect(await store.count()).toBe(1000);
    await resumed.runSync({ mode: 'init', signal: signal() });
    expect(await store.count()).toBe(1002);
    expect(await resumed.ready()).toBe(true);
    expect(verifiedFileStats((await store.readState()).checkpoint)).toEqual([
      { input: 1002, accepted: 1002 },
    ]);
    const db = await store.raw();
    expect(db.prepare('SELECT ordinal, id FROM records ORDER BY rowid DESC LIMIT 2').all()).toEqual(
      [
        { ordinal: 1002, id: '0:000000001002' },
        { ordinal: 1001, id: '0:000000001001' },
      ],
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('checks the row count an African Names file states on its last line (#69)', async () => {
  const person = ['1', 'Ojoe', '', '3012', 'Vingador', '1828', 'Lagos, Onim', 'Freetown'];
  const load = async (lastLine: string) => {
    const body = csv('african_names', [person, ['2', ...person.slice(1)]]) + lastLine;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Response(body)),
    );
    const file = {
      ...identity(body),
      source: 'african_names',
      item: 'https://publisher.test/files/',
      layout: 'african_names' as const,
    };
    const pages = mirrorSync([file], 'slave ship register')({ mode: 'init', signal: signal() });
    return (await pages.next()).value;
  };
  expect(await load('"The number of total records: 2"\r\n')).toMatchObject({
    checkpoint: '01/[{"input":2,"accepted":2}]',
  });
  const mismatch = 'The stated row count did not match for fixture main.csv.';
  await expect(load('"The number of total records: 3"\r\n')).rejects.toThrow(mismatch);
  await expect(load('')).rejects.toThrow(mismatch);
  await expect(load('"Anything else"\r\n')).rejects.toThrow('Unexpected CSV column count');
});

it('verifies pinned Wayback files sequentially with RO_WAYBACK_MIN_GAP_MS pacing and allows missing Content-Length (#67)', async () => {
  vi.useFakeTimers();
  try {
    const sample = roWarDeadFiles.slice(0, 3);
    const events: Array<{ at: number; method: string; url: string }> = [];
    let inFlight = 0;
    let maxConcurrent = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string, init?: RequestInit) => {
        const url = input instanceof URL ? input.href : input;
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        events.push({ at: Date.now(), method: init?.method ?? 'GET', url });
        inFlight--;
        return new Response(null, {
          status: 200,
          headers: {
            'x-archive-orig-transfer-encoding': 'chunked',
            'x-archive-orig-last-modified': 'Fri, 01 Jun 2018 03:33:01 GMT',
          },
        });
      }),
    );

    const promise = verifySourceFiles(sample, signal());
    await vi.advanceTimersByTimeAsync(RO_WAYBACK_MIN_GAP_MS * 4);
    const verified = await promise;

    expect(maxConcurrent).toBe(1);
    expect(events).toHaveLength(3);
    expect(events.every((e) => e.method === 'HEAD')).toBe(true);
    expect(events[1]!.at - events[0]!.at).toBeGreaterThanOrEqual(RO_WAYBACK_MIN_GAP_MS);
    expect(events[2]!.at - events[1]!.at).toBeGreaterThanOrEqual(RO_WAYBACK_MIN_GAP_MS);
    expect(verified.map((f) => f.md5)).toEqual(sample.map((f) => f.md5));
    expect(verified.map((f) => f.bytes)).toEqual(sample.map((f) => f.bytes));
  } finally {
    vi.useRealTimers();
  }
});

it('resumes an interrupted archive.org CSV mid-stream inside mirrorSync without duplicating outer retries (#92)', async () => {
  vi.useFakeTimers();
  try {
    const collectPages = async (target: Parameters<typeof mirrorSync>[0][number], kind: string) => {
      const out = [];
      for await (const page of mirrorSync([target], kind)({ mode: 'init', signal: signal() })) {
        out.push(page);
      }
      return out;
    };

    const body = csv('birls_main', [
      ['SSN-NEVER-PERSIST', 'Fixture', 'Alpha', '1880', '1950', 'F'],
      ['SSN-NEVER-PERSIST', 'Fixture', 'Beta', '1881', '1951', 'M'],
    ]);
    const buf = Buffer.from(body);
    const file = { ...identity(body), item: 'mirror-sync-resume-item' };
    const splitAt = Math.floor(buf.length / 2);
    const rangeHeaders: Array<string | null> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string, init?: RequestInit) => {
        const url = input instanceof URL ? input : new URL(input);
        if (url.pathname.startsWith('/metadata/')) {
          return Response.json({
            d1: 'ia601604.us.archive.org',
            d2: 'ia801604.us.archive.org',
            dir: `/10/items/${file.item}`,
            ...metadata(file),
          });
        }
        const range = new Headers(init?.headers).get('range');
        rangeHeaders.push(range);
        if (rangeHeaders.length === 1) {
          return new Response(failingStream(buf.subarray(0, splitAt)), {
            status: 200,
            headers: { 'content-length': String(buf.length) },
          });
        }
        return partialResponse(buf, splitAt);
      }),
    );

    const [verified] = await verifySourceFiles([file], signal());
    const runPromise = collectPages(verified!, 'death');

    await vi.advanceTimersByTimeAsync(5_000);
    const pages = await runPromise;
    expect(rangeHeaders).toEqual([null, `bytes=${splitAt}-`]);
    expect(pages.at(-1)?.checkpoint).toBe('01/[{"input":2,"accepted":2}]');

    // No duplicated outer retries: persistent 503 on archive.org stops at 3 attempts, not 9.
    let failCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        failCount++;
        return new Response(null, { status: 503, headers: { 'retry-after': '0' } });
      }),
    );
    const failPromise = collectPages(verified!, 'death').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    const failErr = await failPromise;
    expect(failErr).toBeInstanceOf(Error);
    expect(failCount).toBe(3);

    // Opposite side: publisher files keep outer retryPause loop in mirrorSync.
    const pubFile = {
      ...identity(body),
      source: 'african_names',
      item: 'https://publisher.test/files/',
    };
    let pubCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        pubCalls++;
        if (pubCalls === 1) {
          return new Response(null, { status: 503, headers: { 'retry-after': '0' } });
        }
        return new Response(body, { status: 200 });
      }),
    );
    const pubPagesPromise = collectPages(pubFile, 'death');
    await vi.advanceTimersByTimeAsync(5_000);
    const pubPages = await pubPagesPromise;
    expect(pubCalls).toBe(2);
    expect(pubPages.at(-1)?.checkpoint).toBe('01/[{"input":2,"accepted":2}]');

    // Buffered ZIP archive on archive.org also resumes mid-stream via Range without restarting from byte 0.
    const zipBody = zip({
      'one.csv': swedishCsv('se_soldier', [['Skytt', 'Sven', 'Persson', '16720403', 'Jämtland']]),
    });
    const zipFile = {
      source: 'se_soldiers',
      item: 'mirror-sync-zip-resume-item',
      name: 'soldiers-archive.zip',
      date: '2024-12-24',
      layout: 'se_soldier' as const,
      bytes: zipBody.length,
      md5: createHash('md5').update(zipBody).digest('hex'),
      members: ['one.csv'],
    };
    const zipCut = Math.floor(zipBody.length / 2);
    const zipRanges: Array<string | null> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string, init?: RequestInit) => {
        const url = input instanceof URL ? input : new URL(input);
        if (url.pathname.startsWith('/metadata/')) {
          return Response.json({
            d1: 'ia601604.us.archive.org',
            d2: 'ia801604.us.archive.org',
            dir: `/10/items/${zipFile.item}`,
            metadata: {
              identifier: zipFile.item,
              publicdate: `${zipFile.date}T00:00:00Z`,
              licenseurl: 'https://creativecommons.org/publicdomain/mark/1.0/',
            },
            files: [{ name: zipFile.name, size: String(zipFile.bytes), md5: zipFile.md5 }],
          });
        }
        zipRanges.push(new Headers(init?.headers).get('range'));
        if (zipRanges.length === 1) {
          return new Response(failingStream(zipBody.subarray(0, zipCut)), {
            status: 200,
            headers: { 'content-length': String(zipBody.length) },
          });
        }
        return partialResponse(zipBody, zipCut);
      }),
    );
    const [verifiedZip] = await verifySourceFiles([zipFile], signal());
    const zipPagesPromise = collectPages(verifiedZip!, 'military service');
    await vi.advanceTimersByTimeAsync(5_000);
    const zipPages = await zipPagesPromise;
    expect(zipRanges).toEqual([null, `bytes=${zipCut}-`]);
    expect(zipPages.at(-1)?.checkpoint).toBe('01/[{"input":1,"accepted":1}]');
  } finally {
    vi.useRealTimers();
  }
});
