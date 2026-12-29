/** @fileoverview Internet Archive metadata verification, per-item public-domain exemptions, and redirect safety. */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceIdentityError, TransientSourceError } from '../../src/services/mirror/download.js';
import { openArchiveFile, verifyArchiveItem } from '../../src/services/mirror/internet-archive.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { openSourceFile, verifySourceFiles } from '../../src/services/mirror/mirror-sync.js';
import { collectBytes, failingStream, partialResponse } from './stream-helpers.js';

const signal = () => new AbortController().signal;

afterEach(() => {
  vi.unstubAllGlobals();
});

const normalBody = Buffer.from('fixture-archive-body');
const normalFile: MirrorFile = {
  source: 'va_birls',
  item: 'synthetic-pdm-item',
  name: 'records.csv',
  date: '2024-12-24',
  bytes: normalBody.length,
  md5: createHash('md5').update(normalBody).digest('hex'),
  layout: 'birls_main',
};

const ssdmFiles: MirrorFile[] = [
  {
    source: 'va_birls',
    item: 'DeathMasterFile',
    name: 'Death Master File 31 May 2013 ssdm1.zip',
    date: '2013-05-31',
    bytes: 559_932_513,
    md5: 'b3eb4a1f67aef4134edab3be4f3cdc2b',
    layout: 'birls_main',
  },
  {
    source: 'va_birls',
    item: 'DeathMasterFile',
    name: 'Death Master File 31 May 2013 ssdm2.zip',
    date: '2013-05-31',
    bytes: 555_695_951,
    md5: 'ac1c3d04af2431266a7111de8bddd194',
    layout: 'birls_main',
  },
  {
    source: 'va_birls',
    item: 'DeathMasterFile',
    name: 'Death Master File 31 May 2013 ssdm3.zip',
    date: '2013-05-31',
    bytes: 563_345_526,
    md5: 'fe8115d3e946f5374d8d7a8d5089d24b',
    layout: 'birls_main',
  },
];

function stubMetadata(payload: unknown) {
  const seenUrls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL | string) => {
      const url = input instanceof URL ? input : new URL(input);
      seenUrls.push(url.href);
      if (url.origin !== 'https://archive.org') {
        return new Response(null, { status: 404 });
      }
      return Response.json(payload);
    }),
  );
  return seenUrls;
}

describe('verifyArchiveItem — standard PDM items', () => {
  it('accepts a normal item with CC Public Domain Mark 1.0 and records storage routes', async () => {
    const urls = stubMetadata({
      d1: 'ia601234.us.archive.org',
      d2: 'ia801234.us.archive.org',
      dir: '/12/items/synthetic-pdm-item',
      metadata: {
        identifier: normalFile.item,
        publicdate: '2024-12-24 09:00:00',
        licenseurl: 'https://creativecommons.org/publicdomain/mark/1.0/',
      },
      files: [{ name: normalFile.name, size: String(normalFile.bytes), md5: normalFile.md5 }],
    });

    const verified = await verifyArchiveItem(normalFile.item, [normalFile], signal(), false);
    expect(verified).toEqual([normalFile]);
    expect(urls).toEqual(['https://archive.org/metadata/synthetic-pdm-item']);
  });

  it.each([
    ['null licenseurl', null],
    ['missing licenseurl', undefined],
    ['empty licenseurl', ''],
    ['CC-BY-NC licenseurl', 'https://creativecommons.org/licenses/by-nc/4.0/'],
  ])('rejects a normal item with %s', async (_, licenseurl) => {
    const metadata: Record<string, unknown> = {
      identifier: normalFile.item,
      publicdate: '2024-12-24 09:00:00',
    };
    if (licenseurl !== undefined) metadata.licenseurl = licenseurl;

    stubMetadata({
      metadata,
      files: [{ name: normalFile.name, size: String(normalFile.bytes), md5: normalFile.md5 }],
    });

    await expect(verifyArchiveItem(normalFile.item, [normalFile], signal(), false)).rejects.toThrow(
      SourceIdentityError,
    );
  });
});

describe('verifyArchiveItem — reviewed public-domain exemption (DeathMasterFile)', () => {
  const dmfMetadataFixture: {
    d1: string;
    d2: string;
    dir: string;
    metadata: Record<string, unknown>;
    files: Array<Record<string, unknown>>;
  } = {
    d1: 'ia601604.us.archive.org',
    d2: 'ia801604.us.archive.org',
    dir: '/10/items/DeathMasterFile',
    metadata: {
      identifier: 'DeathMasterFile',
      title: 'SSDI Death Master File - Updated 31 May 2013 - A Vital Resource for Research',
      publicdate: '2014-02-13 07:22:34',
      date: '2013-05-31',
      creator: 'american taxpayer',
      licenseurl: null,
      rights: null,
    },
    files: [
      {
        name: 'Death Master File 31 May 2013 ssdm1.zip',
        source: 'original',
        format: 'ZIP',
        size: '559932513',
        md5: 'b3eb4a1f67aef4134edab3be4f3cdc2b',
      },
      {
        name: 'Death Master File 31 May 2013 ssdm2.zip',
        source: 'original',
        format: 'ZIP',
        size: '555695951',
        md5: 'ac1c3d04af2431266a7111de8bddd194',
      },
      {
        name: 'Death Master File 31 May 2013 ssdm3.zip',
        source: 'original',
        format: 'ZIP',
        size: '563345526',
        md5: 'fe8115d3e946f5374d8d7a8d5089d24b',
      },
      {
        name: 'DeathMasterFile_files.xml',
        source: 'original',
        format: 'Metadata',
        size: null,
        md5: 'c145fffe45873aaae2b1d2de3e459093',
      },
    ],
  };

  it('accepts DeathMasterFile metadata with licenseurl: null and preserves as_of date 2013-05-31', async () => {
    stubMetadata(dmfMetadataFixture);

    const verified = await verifyArchiveItem('DeathMasterFile', ssdmFiles, signal(), false);
    expect(verified).toEqual(ssdmFiles);
    expect(verified.every((entry) => entry.date === '2013-05-31')).toBe(true);
  });

  it('also accepts DeathMasterFile when licenseurl is omitted or set to PDM 1.0', async () => {
    for (const licenseurl of [undefined, 'https://creativecommons.org/publicdomain/mark/1.0/']) {
      const metadata = { ...dmfMetadataFixture.metadata };
      if (licenseurl === undefined) {
        delete metadata.licenseurl;
      } else {
        metadata.licenseurl = licenseurl;
      }
      stubMetadata({ ...dmfMetadataFixture, metadata });
      const verified = await verifyArchiveItem('DeathMasterFile', [ssdmFiles[0]!], signal(), false);
      expect(verified[0]?.date).toBe('2013-05-31');
    }
  });

  it.each([
    ['restrictive licenseurl', { licenseurl: 'https://creativecommons.org/licenses/by-nc/4.0/' }],
    ['non-PDM empty string licenseurl', { licenseurl: '' }],
    ['shifted publicdate', { publicdate: '2014-02-14 07:22:34' }],
    ['changed identifier', { identifier: 'OtherItem' }],
  ])('rejects DeathMasterFile with %s', async (_, overrides) => {
    stubMetadata({
      ...dmfMetadataFixture,
      metadata: { ...dmfMetadataFixture.metadata, ...overrides },
    });

    await expect(
      verifyArchiveItem('DeathMasterFile', [ssdmFiles[0]!], signal(), false),
    ).rejects.toThrow(SourceIdentityError);
  });
});

describe('openArchiveFile — storage routing and redirect allowlist', () => {
  it('follows valid archive.org storage redirects and tries distinct storage hosts across attempts', async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string) => {
        const url = input instanceof URL ? input : new URL(input);
        requestedUrls.push(url.href);
        if (url.hostname === 'archive.org' && url.pathname === '/metadata/synthetic-pdm-item') {
          return Response.json({
            d1: 'ia601234.us.archive.org',
            d2: 'ia801234.us.archive.org',
            dir: '/12/items/synthetic-pdm-item',
            metadata: {
              identifier: normalFile.item,
              publicdate: '2024-12-24 09:00:00',
              licenseurl: 'https://creativecommons.org/publicdomain/mark/1.0/',
            },
            files: [{ name: normalFile.name, size: String(normalFile.bytes), md5: normalFile.md5 }],
          });
        }
        if (url.hostname === 'ia601234.us.archive.org') {
          return new Response(normalBody, { status: 200 });
        }
        if (url.hostname === 'ia801234.us.archive.org') {
          return new Response(normalBody, { status: 200 });
        }
        return new Response(null, { status: 404 });
      }),
    );

    const [verified] = await verifyArchiveItem(normalFile.item, [normalFile], signal(), false);
    expect(verified).toBeDefined();
    const chunks0: Uint8Array[] = [];
    for await (const c of await openArchiveFile(verified!, signal(), 0)) chunks0.push(c);
    const chunks1: Uint8Array[] = [];
    for await (const c of await openArchiveFile(verified!, signal(), 1)) chunks1.push(c);

    expect(Buffer.concat(chunks0).equals(normalBody)).toBe(true);
    expect(Buffer.concat(chunks1).equals(normalBody)).toBe(true);
    expect(requestedUrls).toEqual([
      'https://archive.org/metadata/synthetic-pdm-item',
      'https://ia601234.us.archive.org/12/items/synthetic-pdm-item/records.csv',
      'https://ia801234.us.archive.org/12/items/synthetic-pdm-item/records.csv',
    ]);
  });

  it.each([
    'https://evil.example/12/items/synthetic-pdm-item/records.csv',
    'http://ia601234.us.archive.org/12/items/synthetic-pdm-item/records.csv',
    'https://ia601234.us.archive.org:8443/12/items/synthetic-pdm-item/records.csv',
    'https://ia601234.us.archive.org/12/items/synthetic-pdm-item/other.csv',
    'https://ia601234.us.archive.org/12/items/other-item/records.csv',
    'https://ia601234.us.archive.org/12/items/synthetic-pdm-item/records.csv?sig=1',
  ])('rejects disallowed redirect target %s', async (location) => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string) => {
        const url = input instanceof URL ? input : new URL(input);
        requestedUrls.push(url.href);
        return new Response(null, { status: 302, headers: { location } });
      }),
    );

    await expect(openArchiveFile(normalFile, signal(), 0)).rejects.toThrow(SourceIdentityError);
    expect(requestedUrls).toHaveLength(1);
  });
});

describe('openArchiveFile — verified route persistence and mid-stream Range resume (#92)', () => {
  function makeFile(item: string, name: string, payload: Buffer): MirrorFile {
    return {
      source: 'va_birls',
      item,
      name,
      date: '2024-12-24',
      bytes: payload.length,
      md5: createHash('md5').update(payload).digest('hex'),
      layout: 'birls_main',
    };
  }

  function metadataResponse(
    file: MirrorFile,
    routes?: { d1?: string; d2?: string; dir?: string },
  ): Response {
    return Response.json({
      ...(routes?.d1 !== undefined && { d1: routes.d1 }),
      ...(routes?.d2 !== undefined && { d2: routes.d2 }),
      ...(routes?.dir !== undefined && { dir: routes.dir }),
      metadata: {
        identifier: file.item,
        publicdate: `${file.date} 09:00:00`,
        licenseurl: 'https://creativecommons.org/publicdomain/mark/1.0/',
      },
      files: [{ name: file.name, size: String(file.bytes), md5: file.md5 }],
    });
  }

  it('preserves verified d1/d2 routes across verifySourceFiles cloning and clears them when metadata drops storage hosts', async () => {
    const payload = Buffer.from('route-persistence-payload');
    const file = makeFile('route-persist-item', 'data.csv', payload);
    const seenUrls: string[] = [];
    let includeRoutes = true;

    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string) => {
        const url = input instanceof URL ? input : new URL(input);
        seenUrls.push(url.href);
        if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file.item}`) {
          return metadataResponse(
            file,
            includeRoutes
              ? {
                  d1: 'ia601604.us.archive.org',
                  d2: 'ia801604.us.archive.org',
                  dir: `/10/items/${file.item}`,
                }
              : undefined,
          );
        }
        return new Response(new Uint8Array(payload), {
          status: 200,
          headers: { 'content-length': String(payload.length) },
        });
      }),
    );

    const [verified] = await verifySourceFiles([file], signal());
    expect(verified).toBeDefined();
    expect((await collectBytes(await openSourceFile(verified!, signal(), 0))).equals(payload)).toBe(
      true,
    );
    expect(seenUrls).toEqual([
      `https://archive.org/metadata/${file.item}`,
      `https://ia601604.us.archive.org/10/items/${file.item}/${file.name}`,
    ]);

    // Re-verifying without d1/d2/dir clears cached routes and falls back to archive.org/download/.
    includeRoutes = false;
    seenUrls.length = 0;
    const [cleared] = await verifySourceFiles([file], signal());
    expect((await collectBytes(await openSourceFile(cleared!, signal(), 0))).equals(payload)).toBe(
      true,
    );
    expect(seenUrls).toEqual([
      `https://archive.org/metadata/${file.item}`,
      `https://archive.org/download/${file.item}/${file.name}`,
    ]);
  });

  it('resumes mid-stream disconnects across alternating d1/d2 hosts via Range: bytes=<offset>-', async () => {
    vi.useFakeTimers();
    try {
      const payload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ');
      const file = makeFile('range-resume-item', 'archive.csv', payload);
      const calls: Array<{ acceptEncoding: string | null; host: string; range: string | null }> =
        [];

      vi.stubGlobal(
        'fetch',
        vi.fn((input: URL | string, init?: RequestInit) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file.item}`) {
            return metadataResponse(file, {
              d1: 'ia903207.us.archive.org',
              d2: 'ia803207.us.archive.org',
              dir: `/9/items/${file.item}`,
            });
          }
          const hdrs = new Headers(init?.headers);
          calls.push({
            host: url.hostname,
            range: hdrs.get('range'),
            acceptEncoding: hdrs.get('accept-encoding'),
          });
          const callIndex = calls.length;
          if (callIndex === 1) {
            // d1 streams first 20 bytes then errors mid-stream.
            return new Response(failingStream(payload.subarray(0, 20)), {
              status: 200,
              headers: { 'content-length': String(payload.length), 'accept-ranges': 'bytes' },
            });
          }
          if (callIndex === 2) {
            // d2 serves a valid short 206 slice (bytes 20-39) and completes cleanly.
            return partialResponse(payload, 20, 40);
          }
          // d1 serves the final remainder (bytes 40-end).
          return partialResponse(payload, 40);
        }),
      );

      const [verified] = await verifySourceFiles([file], signal());
      const streamPromise = openSourceFile(verified!, signal(), 0).then(collectBytes);

      await vi.advanceTimersByTimeAsync(5_000);
      const assembled = await streamPromise;

      expect(assembled.equals(payload)).toBe(true);
      expect(calls).toEqual([
        { host: 'ia903207.us.archive.org', range: null, acceptEncoding: 'identity' },
        { host: 'ia803207.us.archive.org', range: 'bytes=20-', acceptEncoding: 'identity' },
        { host: 'ia903207.us.archive.org', range: 'bytes=40-', acceptEncoding: 'identity' },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails over on HTTP 200 ignoring Range at offset > 0 and rejects HTTP 416 with SourceIdentityError', async () => {
    vi.useFakeTimers();
    try {
      const payload = Buffer.from('abcdefghijklmnopqrstuvwxyz0123456789');
      const file = makeFile('range-200-failover-item', 'failover.csv', payload);
      let cancelledIgnored200 = false;
      const hosts: string[] = [];

      vi.stubGlobal(
        'fetch',
        vi.fn((input: URL | string) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file.item}`) {
            return metadataResponse(file, {
              d1: 'ia601604.us.archive.org',
              d2: 'ia801604.us.archive.org',
              dir: `/10/items/${file.item}`,
            });
          }
          hosts.push(url.hostname);
          if (hosts.length === 1) {
            return new Response(failingStream(payload.subarray(0, 10)), {
              status: 200,
              headers: { 'content-length': String(payload.length) },
            });
          }
          if (hosts.length === 2) {
            // d2 ignores Range and sends 200 -> must cancel body and fail over to d1.
            return new Response(
              new ReadableStream<Uint8Array>({
                cancel() {
                  cancelledIgnored200 = true;
                },
              }),
              { status: 200, headers: { 'content-length': String(payload.length) } },
            );
          }
          return partialResponse(payload, 10);
        }),
      );

      const [verified] = await verifySourceFiles([file], signal());
      const readPromise = openSourceFile(verified!, signal(), 0).then(collectBytes);

      await vi.advanceTimersByTimeAsync(10_000);
      expect((await readPromise).equals(payload)).toBe(true);
      expect(cancelledIgnored200).toBe(true);
      expect(hosts).toEqual([
        'ia601604.us.archive.org',
        'ia801604.us.archive.org',
        'ia601604.us.archive.org',
      ]);

      // HTTP 416 at offset > 0 throws SourceIdentityError without retrying.
      const file416 = makeFile('range-416-item', 'shrunk.csv', payload);
      let reqCount = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((input: URL | string) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file416.item}`) {
            return metadataResponse(file416, {
              d1: 'ia601604.us.archive.org',
              d2: 'ia801604.us.archive.org',
              dir: `/10/items/${file416.item}`,
            });
          }
          reqCount++;
          if (reqCount === 1) {
            return new Response(failingStream(payload.subarray(0, 10)), {
              status: 200,
              headers: { 'content-length': String(payload.length) },
            });
          }
          return new Response(null, {
            status: 416,
            headers: { 'content-range': `bytes */${payload.length}` },
          });
        }),
      );
      const [verified416] = await verifySourceFiles([file416], signal());
      const errPromise = (async () => {
        for await (const _ of await openSourceFile(verified416!, signal(), 0));
      })().catch((e: unknown) => e);

      await vi.advanceTimersByTimeAsync(5_000);
      const err = await errPromise;
      expect(err).toBeInstanceOf(SourceIdentityError);
      expect((err as Error).message).toContain('ia801604.us.archive.org');
      expect((err as Error).message).toContain(file416.name);
      expect(reqCount).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('names both resolved storage hostname and filename on transport, timeout, idle-stall, and HTTP errors', async () => {
    const payload = Buffer.from('error-context-payload');
    const file = makeFile('error-context-item', 'records-check.csv', payload);

    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string) => {
        const url = input instanceof URL ? input : new URL(input);
        if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file.item}`) {
          return metadataResponse(file, {
            d1: 'ia601604.us.archive.org',
            dir: `/10/items/${file.item}`,
          });
        }
        return new Response(null, { status: 404 });
      }),
    );

    const [verified] = await verifySourceFiles([file], signal());
    const statusErr = await openSourceFile(verified!, signal(), 0).catch((e: unknown) => e);
    expect(statusErr).toBeInstanceOf(Error);
    expect((statusErr as Error).message).toContain('ia601604.us.archive.org');
    expect((statusErr as Error).message).toContain(file.name);
    expect((statusErr as Error).message).toContain('404');

    // Transport failure names resolved host + filename and stops after bounded retries.
    vi.useFakeTimers();
    try {
      let attempts = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          attempts++;
          return Promise.reject(new TypeError('fetch failed'));
        }),
      );
      const connErrPromise = openSourceFile(verified!, signal(), 0).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(10_000);
      const connErr = await connErrPromise;
      expect(connErr).toBeInstanceOf(TransientSourceError);
      expect((connErr as Error).message).toContain('ia601604.us.archive.org');
      expect((connErr as Error).message).toContain(file.name);
      expect(attempts).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cycles single valid storage host without falling back to archive.org/download/ and deduplicates identical d1/d2', async () => {
    vi.useFakeTimers();
    try {
      const payload = Buffer.from('single-host-cycle-payload-data');
      const file = makeFile('single-host-item', 'single.csv', payload);
      const hosts: string[] = [];

      vi.stubGlobal(
        'fetch',
        vi.fn((input: URL | string) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file.item}`) {
            return metadataResponse(file, {
              d1: 'ia601604.us.archive.org',
              d2: 'ia601604.us.archive.org', // duplicate d2 deduplicated
              dir: `/10/items/${file.item}`,
            });
          }
          hosts.push(url.hostname);
          if (hosts.length === 1) {
            return new Response(failingStream(payload.subarray(0, 12)), {
              status: 200,
              headers: { 'content-length': String(payload.length) },
            });
          }
          return partialResponse(payload, 12);
        }),
      );

      const [verified] = await verifySourceFiles([file], signal());
      const readPromise = openSourceFile(verified!, signal(), 0).then(collectBytes);

      await vi.advanceTimersByTimeAsync(5_000);
      expect((await readPromise).equals(payload)).toBe(true);
      expect(hosts).toEqual(['ia601604.us.archive.org', 'ia601604.us.archive.org']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resets consecutive no-progress failure count on byte progress and stops on bounded zero-progress failures', async () => {
    vi.useFakeTimers();
    try {
      const payload = Buffer.from('progress-resets-retry-budget-0123456789');
      const file = makeFile('progress-reset-item', 'reset.csv', payload);
      let call = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn((input: URL | string) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file.item}`) {
            return metadataResponse(file, {
              d1: 'ia601604.us.archive.org',
              d2: 'ia801604.us.archive.org',
              dir: `/10/items/${file.item}`,
            });
          }
          call++;
          // Calls 1–2: transient 503 at offset 0 (2 no-progress failures).
          if (call === 1 || call === 2) {
            return new Response(null, { status: 503, headers: { 'retry-after': '1' } });
          }
          // Call 3: yields 15 bytes then prematurely closes cleanly -> resets noProgressFailures to 0!
          if (call === 3) {
            return new Response(new Uint8Array(payload.subarray(0, 15)), {
              status: 200,
            });
          }
          // Calls 4–5: 2 consecutive no-progress failures at offset 15 (503 + ignored 200).
          if (call === 4) {
            return new Response(null, { status: 503, headers: { 'retry-after': '1' } });
          }
          if (call === 5) {
            return new Response(new Uint8Array(payload), { status: 200 });
          }
          // Call 6: succeeds with 206 remainder!
          return partialResponse(payload, 15);
        }),
      );

      const [verified] = await verifySourceFiles([file], signal());
      const readPromise = openSourceFile(verified!, signal(), 0).then(collectBytes);

      await vi.advanceTimersByTimeAsync(20_000);
      expect((await readPromise).equals(payload)).toBe(true);
      expect(call).toBe(6);

      // Zero-progress premature clean EOF must terminate after 3 consecutive failures (no infinite loop).
      let emptyCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          emptyCalls++;
          return new Response(new Uint8Array(0), { status: 200 });
        }),
      );
      const zeroProgressErrPromise = (async () => {
        for await (const _ of await openSourceFile(verified!, signal(), 0));
      })().catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(20_000);
      const zeroProgressErr = await zeroProgressErrPromise;
      expect(zeroProgressErr).toBeInstanceOf(TransientSourceError);
      expect((zeroProgressErr as Error).message).toContain(file.name);
      expect(emptyCalls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each<readonly [string, Record<string, string>]>([
    ['missing Content-Range', {}],
    ['wrong start offset', { 'content-range': 'bytes 5-35/36' }],
    ['inverted range end < offset', { 'content-range': 'bytes 10-9/36' }],
    ['end >= file.bytes', { 'content-range': 'bytes 10-36/36' }],
    ['mismatched total', { 'content-range': 'bytes 10-35/99' }],
    ['unknown total *', { 'content-range': 'bytes 10-35/*' }],
    ['non-bytes unit', { 'content-range': 'items 10-35/36' }],
    [
      'mismatched Content-Length on 206',
      { 'content-range': 'bytes 10-35/36', 'content-length': '10' },
    ],
    [
      'gzip Content-Encoding on 206',
      { 'content-range': 'bytes 10-35/36', 'content-encoding': 'gzip' },
    ],
  ])(
    'rejects invalid 206 response (%s) with SourceIdentityError without retrying',
    async (label, badHeaders) => {
      vi.useFakeTimers();
      try {
        const payload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz'); // 36 bytes
        const file = makeFile(
          `bad-206-${label.replaceAll(/[^a-z0-9]+/gi, '-')}`,
          'range-bad.csv',
          payload,
        );
        let reqCount = 0;
        let cancelledBad = false;

        vi.stubGlobal(
          'fetch',
          vi.fn((input: URL | string) => {
            const url = input instanceof URL ? input : new URL(input);
            if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file.item}`) {
              return metadataResponse(file, {
                d1: 'ia601604.us.archive.org',
                d2: 'ia801604.us.archive.org',
                dir: `/10/items/${file.item}`,
              });
            }
            reqCount++;
            if (reqCount === 1) {
              return new Response(failingStream(payload.subarray(0, 10)), {
                status: 200,
                headers: { 'content-length': String(payload.length) },
              });
            }
            return new Response(
              new ReadableStream<Uint8Array>({
                cancel() {
                  cancelledBad = true;
                },
              }),
              { status: 206, headers: badHeaders },
            );
          }),
        );

        const [verified] = await verifySourceFiles([file], signal());
        const errPromise = (async () => {
          for await (const _ of await openSourceFile(verified!, signal(), 0));
        })().catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(5_000);
        const err = await errPromise;
        expect(err).toBeInstanceOf(SourceIdentityError);
        expect((err as Error).message).toContain('ia801604.us.archive.org');
        expect((err as Error).message).toContain(file.name);
        expect(cancelledBad).toBe(true);
        expect(reqCount).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('rejects initial 200 with mismatched Content-Length, non-identity Content-Encoding, or mid-stream size overflow', async () => {
    const payload = Buffer.from('0123456789abcdefghij'); // 20 bytes
    const file = makeFile('initial-200-checks', 'check200.csv', payload);

    // 1. Mismatched Content-Length on offset=0 fails fast on await openArchiveFile.
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        calls++;
        return new Response(new Uint8Array(payload), {
          status: 200,
          headers: { 'content-length': '19' },
        });
      }),
    );
    await expect(openArchiveFile(file, signal(), 0)).rejects.toThrow(SourceIdentityError);
    expect(calls).toBe(1);

    // 2. Non-identity Content-Encoding on offset=0 fails fast on await openArchiveFile.
    calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        calls++;
        return new Response(new Uint8Array(payload), {
          status: 200,
          headers: { 'content-encoding': 'gzip' },
        });
      }),
    );
    await expect(openArchiveFile(file, signal(), 0)).rejects.toThrow(SourceIdentityError);
    expect(calls).toBe(1);

    // 3. Mid-stream size overflow (body larger than file.bytes without Content-Length) fails with SourceIdentityError.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Response(Buffer.concat([payload, Buffer.from('EXTRA')]), { status: 200 })),
    );
    const stream = await openArchiveFile(file, signal(), 0);
    await expect(
      (async () => {
        for await (const _ of stream);
      })(),
    ).rejects.toThrow('Download exceeds reviewed size');
  });

  it('recovers from 45s idle stalls across d1/d2 and names redirected dn* host on timeout/stall/HTTP errors', async () => {
    vi.useFakeTimers();
    try {
      const payload = Buffer.from('idle-stall-recovery-payload-bytes');
      const file = makeFile('idle-stall-item', 'stalled.csv', payload);
      let req = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn((input: URL | string) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file.item}`) {
            return metadataResponse(file, {
              d1: 'ia601604.us.archive.org',
              d2: 'ia801604.us.archive.org',
              dir: `/10/items/${file.item}`,
            });
          }
          req++;
          if (req === 1) {
            // d1 emits 10 bytes then hangs forever without closing -> 45s idle stall triggers!
            let sent = false;
            return new Response(
              new ReadableStream<Uint8Array>({
                pull(controller) {
                  if (!sent) {
                    sent = true;
                    controller.enqueue(payload.subarray(0, 10));
                    return;
                  }
                  return new Promise(() => {});
                },
              }),
              { status: 200, headers: { 'content-length': String(payload.length) } },
            );
          }
          // d2 resumes cleanly from byte 10.
          return partialResponse(payload, 10);
        }),
      );

      const [verified] = await verifySourceFiles([file], signal());
      const recoveredPromise = openSourceFile(verified!, signal(), 0).then(collectBytes);

      // Advance past the 45s idle timeout + 1s retry pause.
      await vi.advanceTimersByTimeAsync(50_000);
      expect((await recoveredPromise).equals(payload)).toBe(true);
      expect(req).toBe(2);

      // Verify redirected dn* hostname appears in header-timeout and idle-stall errors.
      const redirectedFile = makeFile('redirect-error-item', 'dn-check.csv', payload);
      vi.stubGlobal(
        'fetch',
        vi.fn((input: URL | string, init?: RequestInit) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.hostname === 'archive.org') {
            return new Response(null, {
              status: 302,
              headers: {
                location: `https://dn721507.ca.archive.org/0/items/${redirectedFile.item}/${redirectedFile.name}`,
              },
            });
          }
          // Hang waiting for headers until the 25s headers timeout aborts init.signal.
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true,
            });
          });
        }),
      );

      const timeoutErrPromise = openArchiveFile(redirectedFile, signal(), 0).catch(
        (e: unknown) => e,
      );
      await vi.advanceTimersByTimeAsync(90_000);
      const timeoutErr = await timeoutErrPromise;
      expect(timeoutErr).toBeInstanceOf(TransientSourceError);
      expect((timeoutErr as Error).message).toContain('dn721507.ca.archive.org');
      expect((timeoutErr as Error).message).toContain(redirectedFile.name);
      expect((timeoutErr as Error).message).toContain('timed out');

      // Exhausted idle-stall error also names redirected dn* host and filename.
      vi.stubGlobal(
        'fetch',
        vi.fn((input: URL | string) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.hostname === 'archive.org') {
            return new Response(null, {
              status: 302,
              headers: {
                location: `https://dn721507.ca.archive.org/0/items/${redirectedFile.item}/${redirectedFile.name}`,
              },
            });
          }
          return new Response(
            new ReadableStream<Uint8Array>({
              pull() {
                return new Promise(() => {});
              },
            }),
            { status: 200, headers: { 'content-length': String(payload.length) } },
          );
        }),
      );
      const stallErrPromise = (async () => {
        for await (const _ of await openArchiveFile(redirectedFile, signal(), 0));
      })().catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(180_000);
      const stallErr = await stallErrPromise;
      expect(stallErr).toBeInstanceOf(TransientSourceError);
      expect((stallErr as Error).message).toContain('dn721507.ca.archive.org');
      expect((stallErr as Error).message).toContain(redirectedFile.name);
      expect((stallErr as Error).message).toContain('Download stalled');
    } finally {
      vi.useRealTimers();
    }
  });

  it('normalizes non-finite attempt values instead of bypassing verified d1/d2 routes', async () => {
    const payload = Buffer.from('non-finite-attempt-payload');
    const file = makeFile('non-finite-attempt-item', 'finite.csv', payload);
    const hosts: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string) => {
        const url = input instanceof URL ? input : new URL(input);
        if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file.item}`) {
          return metadataResponse(file, {
            d1: 'ia601604.us.archive.org',
            d2: 'ia801604.us.archive.org',
            dir: `/10/items/${file.item}`,
          });
        }
        hosts.push(url.hostname);
        return new Response(new Uint8Array(payload), {
          status: 200,
          headers: { 'content-length': String(payload.length) },
        });
      }),
    );

    const [verified] = await verifySourceFiles([file], signal());
    for (const badAttempt of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -3]) {
      hosts.length = 0;
      const assembled = await collectBytes(await openArchiveFile(verified!, signal(), badAttempt));
      expect(assembled.equals(payload)).toBe(true);
      expect(hosts).toEqual(['ia601604.us.archive.org']);
    }
  });

  it('preserves SourceIdentityError and TransientSourceError when response.body.cancel() rejects on rejected segments', async () => {
    const payload = Buffer.from('cancel-rejection-payload');
    const file = makeFile('cancel-reject-item', 'cancel-reject.csv', payload);

    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string) => {
        const url = input instanceof URL ? input : new URL(input);
        if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file.item}`) {
          return metadataResponse(file, {
            d1: 'ia601604.us.archive.org',
            d2: 'ia801604.us.archive.org',
            dir: `/10/items/${file.item}`,
          });
        }
        const brokenBody = new ReadableStream<Uint8Array>({
          cancel() {
            return Promise.reject(new TypeError('ECONNRESET'));
          },
        });
        return new Response(brokenBody, {
          status: 200,
          headers: { 'content-encoding': 'gzip', 'content-length': String(payload.length) },
        });
      }),
    );

    const [verified] = await verifySourceFiles([file], signal());
    await expect(openSourceFile(verified!, signal(), 0)).rejects.toThrow(SourceIdentityError);
  });

  it('triggers the 45s idle stall timeout even when a stream repeatedly emits 0-byte chunks', async () => {
    vi.useFakeTimers();
    try {
      const payload = Buffer.from('zero-byte-stall-payload');
      const file = makeFile('zero-byte-stall-item', 'zero-chunks.csv', payload);

      vi.stubGlobal(
        'fetch',
        vi.fn((input: URL | string) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.hostname === 'archive.org' && url.pathname === `/metadata/${file.item}`) {
            return metadataResponse(file, {
              d1: 'ia601604.us.archive.org',
              dir: `/10/items/${file.item}`,
            });
          }
          let timer: ReturnType<typeof setTimeout> | undefined;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              return new Promise<void>((resolve) => {
                timer = setTimeout(() => {
                  timer = undefined;
                  try {
                    controller.enqueue(new Uint8Array(0));
                  } catch {
                    // Stream already cancelled.
                  }
                  resolve();
                }, 10_000);
              });
            },
            cancel() {
              if (timer !== undefined) clearTimeout(timer);
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'content-length': String(payload.length) },
          });
        }),
      );

      const [verified] = await verifySourceFiles([file], signal());
      const errPromise = (async () => {
        for await (const _ of await openSourceFile(verified!, signal(), 0));
      })().catch((e: unknown) => e);

      await vi.advanceTimersByTimeAsync(180_000);
      const err = await errPromise;
      expect(err).toBeInstanceOf(TransientSourceError);
      expect((err as Error).message).toContain('Download stalled');
      expect((err as Error).message).toContain(file.name);
    } finally {
      vi.useRealTimers();
    }
  });
});
