/** @fileoverview Files read from a publisher's own site: current identity, zip members and resume. */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  readExactBuffer,
  request,
  SourceIdentityError,
} from '../../src/services/mirror/download.js';
import {
  policyVersion,
  publishJson,
  readSnapshot,
  schemaVersion,
} from '../../src/services/mirror/mirror-snapshot.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import {
  checkedBytes,
  mirrorSync,
  verifySourceFiles,
} from '../../src/services/mirror/mirror-sync.js';
import {
  isHuggingFaceResolveUrl,
  isPinnedWaybackUrl,
  openPublisherFile,
  parseContentMd5,
  parseLinkedSha256,
  publisherFileUrl,
  verifyPublisherFile,
} from '../../src/services/mirror/publisher-files.js';
import { installFixtureSignatures, swedishCsv, zip } from './archive-fixture.js';
import { collectBytes, failingStream, partialResponse } from './stream-helpers.js';

let restoreSignatures: () => unknown;
const signal = () => new AbortController().signal;

beforeEach(() => {
  restoreSignatures = installFixtureSignatures();
});
afterEach(() => {
  vi.useRealTimers();
  restoreSignatures();
  vi.unstubAllGlobals();
});

const soldier = (name: string) => [name, 'Sven', 'Persson', '16720403', 'Jämtland'];
const members = {
  'one.csv': swedishCsv('se_soldier', [soldier('Skytt'), soldier('Berg')]),
  'skipped.csv': Buffer.from('anything'),
  'two.csv': swedishCsv('se_soldier', [soldier('Ström')]),
};
const archive = zip(members);
const md5 = (body: Uint8Array) => createHash('md5').update(body).digest('hex');
const file: MirrorFile = {
  source: 'se_soldiers',
  item: 'https://files.example/F%C3%A4lt/',
  name: 'soldiers 1.zip',
  date: '2024-11-28',
  bytes: archive.length,
  md5: md5(archive),
  layout: 'se_soldier',
  members: ['one.csv', 'two.csv'],
};

/** Serve one body for every request and list the requests made. */
function serve(body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}, status = 200) {
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: URL, { method = 'GET' }: RequestInit) => {
      requests.push(`${method} ${url}`);
      return new Response(method === 'HEAD' || status !== 200 ? null : body, {
        status,
        headers: { 'content-length': String(body.length), ...headers },
      });
    }),
  );
  return requests;
}
const address = 'https://files.example/F%C3%A4lt/soldiers%201.zip';
const modified = { 'last-modified': 'Thu, 28 Nov 2024 10:00:00 GMT' };

it('keeps a publisher filename that differs from the download route', () => {
  const item = 'https://ldf.fi/siso/data?graph=http://ldf.fi/siso/war-victims/';
  expect(publisherFileUrl({ item, name: 'victims.ttl' }).href).toBe(item);
});

it.each([
  [
    'https://ndownloader.figshare.com/files/10019434',
    'https://s3-eu-west-1.amazonaws.com/pstorage-sheffield-5641355/10019434/dp_btr_20171218.csv',
  ],
  [
    'https://catalogue.data.wa.gov.au/dataset/id/resource/03fca146-01e3-472b-a6f9-30ff5c0cdb45/download/wabi-a-z-zipped.zip',
    'https://datawa-prod-storage.s3.ap-southeast-2.amazonaws.com/resources/03fca146-01e3-472b-a6f9-30ff5c0cdb45/wabi-a-z-zipped.zip',
  ],
])('uses the signed GET from %s without saving its redirect', async (item, destination) => {
  const calls: string[] = [];
  vi.stubGlobal('fetch', (url: URL, init: RequestInit) => {
    calls.push(`${init.method} ${url.origin}`);
    return url.href === item
      ? Response.redirect(`${destination}?signature=temporary`)
      : new Response(archive, { headers: modified });
  });
  const source = { ...file, item };
  expect(await verifyPublisherFile(source, signal())).toEqual(source);
  expect(await collectBytes(await openPublisherFile(source, signal()))).toEqual(archive);
  expect(calls).toEqual([
    `GET ${new URL(item).origin}`,
    `GET ${new URL(destination).origin}`,
    `GET ${new URL(item).origin}`,
    `GET ${new URL(destination).origin}`,
  ]);
});

it('accepts a pending Galway export followed by the two reviewed storage hops', async () => {
  vi.useFakeTimers();
  const item =
    'https://opendata-galwaycoco.hub.arcgis.com/api/download/v1/items/f5cb737ae5c0414586be03579672bbda/csv?layers=0';
  const replica =
    'https://services1.arcgis.com/mJI7JYqAOKXPG7Hh/arcgis/rest/services/GCC_Burial_Download_View/FeatureServer/replicafilescache/GCC_Burial_Download_View_42.csv';
  const storage =
    'https://stg-arcgisazurecdataprod1.az.arcgis.com/exportfiles-10509-1838/GCC_Burial_Download_View_42.csv';
  const calls: string[] = [];
  vi.stubGlobal('fetch', (url: URL) => {
    calls.push(url.href);
    if (calls.length === 1)
      return new Response(null, { status: 202, headers: { 'retry-after': '0' } });
    if (url.href === item) return Response.redirect(replica);
    if (url.href === replica) return Response.redirect(storage);
    return new Response(archive, { headers: modified });
  });
  const pending = openPublisherFile({ ...file, item }, signal());
  await vi.advanceTimersByTimeAsync(1000);
  expect(await collectBytes(await pending)).toEqual(archive);
  expect(calls).toEqual([item, item, replica, storage]);
});

it('stops polling an unfinished Galway export without mistaking it for a redirect', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(() => new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', fetch);
  const item =
    'https://opendata-galwaycoco.hub.arcgis.com/api/download/v1/items/f5cb737ae5c0414586be03579672bbda/csv?layers=0';
  const pending = expect(openPublisherFile({ ...file, item }, signal())).rejects.toThrow(
    'still pending',
  );
  await vi.advanceTimersByTimeAsync(31_000);
  await pending;
  expect(fetch).toHaveBeenCalledTimes(6);
});

it.each(['HEAD', 'GET'])(
  'retries WarSampo %s on the public file route after the API rate limit',
  async (method) => {
    vi.useFakeTimers();
    const item = 'https://zenodo.org/api/records/3611322/files/warsampo.zip/content';
    const source = { ...file, item, name: 'warsampo.zip' };
    const calls: string[] = [];
    vi.stubGlobal('fetch', (url: URL, init: RequestInit) => {
      calls.push(`${init.method} ${url.href}`);
      if (url.href === item)
        return new Response(null, { status: 429, headers: { 'retry-after': '2' } });
      return new Response(method === 'HEAD' ? null : archive, {
        headers: { ...modified, 'content-length': String(archive.length) },
      });
    });
    const pending =
      method === 'HEAD'
        ? expect(verifyPublisherFile(source, signal())).resolves.toEqual(source)
        : expect(openPublisherFile(source, signal()).then(collectBytes)).resolves.toEqual(archive);
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toEqual([`${method} ${item}`]);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(calls).toEqual([
      `${method} ${item}`,
      `${method} https://zenodo.org/records/3611322/files/warsampo.zip`,
    ]);
  },
);

it.each([
  'https://s3-eu-west-1.amazonaws.com/other/10019434/file',
  'https://s3-eu-west-1.amazonaws.com/pstorage-sheffield-5641355/99999/file',
  'https://s3-eu-west-1.amazonaws.com.example.org/pstorage-sheffield-5641355/10019434/file',
  'http://s3-eu-west-1.amazonaws.com/pstorage-sheffield-5641355/10019434/file',
])('rejects a changed download destination %s', async (target) => {
  const fetch = vi.fn(() => Response.redirect(target));
  vi.stubGlobal('fetch', fetch);
  await expect(
    openPublisherFile(
      { ...file, item: 'https://ndownloader.figshare.com/files/10019434' },
      signal(),
    ),
  ).rejects.toThrow(SourceIdentityError);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('keeps the reviewed identity of an unchanged file without downloading it', async () => {
  const requests = serve(archive, modified);
  expect(await verifySourceFiles([file], signal())).toEqual([file]);
  expect(requests).toEqual([`HEAD ${address}`]);
});

it('downloads a replaced file once to hash it, even when two layouts read from it', async () => {
  const replaced = zip({ 'one.csv': members['one.csv'] });
  const requests = serve(replaced, { 'last-modified': 'Sun, 01 Mar 2026 10:00:00 GMT' });
  const other = { ...file, members: ['two.csv'] };
  const current = { bytes: replaced.length, md5: md5(replaced), date: '2026-03-01' };
  expect(await verifySourceFiles([file, other], signal())).toEqual([
    { ...file, ...current },
    { ...other, ...current },
  ]);
  expect(requests).toEqual([`HEAD ${address}`, `GET ${address}`]);
});

it('keeps the reviewed date when the site states the Unix epoch', async () => {
  serve(archive, { 'last-modified': 'Thu, 01 Jan 1970 00:00:00 GMT' });
  expect(await verifySourceFiles([file], signal())).toEqual([file]);
});

it.each([
  ['a missing size', { 'content-length': '' }, 200, 'stated no size'],
  ['a redirect', { location: 'https://elsewhere.example/' }, 302, 'returned HTTP 302'],
  ['a missing file', {}, 404, 'returned HTTP 404'],
])('fails on %s', async (_, headers, status, message) => {
  const requests = serve(archive, headers, status);
  await expect(verifySourceFiles([file], signal())).rejects.toThrow(message);
  expect(requests).toHaveLength(1);
});

async function importAll(cursor?: string) {
  const pages = [];
  const sync = mirrorSync([file], 'military service');
  for await (const page of sync({ mode: 'init', signal: signal(), ...(cursor && { cursor }) }))
    pages.push(page);
  return pages;
}
const imported = (pages: Awaited<ReturnType<typeof importAll>>) =>
  pages.flatMap(({ records }) =>
    records.map(({ id, body }) => [id, JSON.parse(String(body)).details.soldier_name]),
  );

it('reads the listed members in order as one run of rows, and resumes inside the second', async () => {
  serve(archive);
  const pages = await importAll();
  expect(imported(pages)).toEqual([
    ['0:000000000001', 'Skytt'],
    ['0:000000000002', 'Berg'],
    ['0:000000000003', 'Ström'],
  ]);
  expect(pages.at(-1)?.checkpoint).toBe('01/[{"input":3,"accepted":3}]');
  const resumed = await importAll('{"file":0,"ordinal":2,"accepted":2}');
  expect(imported(resumed)).toEqual([['0:000000000003', 'Ström']]);
  expect(resumed.at(-1)?.checkpoint).toBe('01/[{"input":3,"accepted":3}]');
});

it.each([
  ['altered bytes', Buffer.concat([archive.subarray(0, -1), Buffer.from('x')]), 'did not match'],
  ['a file that grew', Buffer.concat([archive, Buffer.from('x')]), 'exceeds reviewed size'],
])('rejects %s before reading a member', async (_, body, message) => {
  serve(body);
  await expect(importAll()).rejects.toThrow(message);
});

it.each([
  ['a missing member', zip({ 'one.csv': members['one.csv'] }), 'no readable member two.csv'],
  ['a file that is no archive', Buffer.from('<html>moved</html>'), 'no readable member one.csv'],
  [
    'a changed header in a later member',
    zip({ 'one.csv': members['one.csv'], 'two.csv': Buffer.from('Namn;Datum\r\nA;1\r\n') }),
    'CSV header changed',
  ],
])('rejects %s', async (_, body, message) => {
  serve(body);
  const current = { ...file, bytes: body.length, md5: md5(body) };
  const pages = mirrorSync([current], 'military service')({ mode: 'init', signal: signal() });
  const drained = (async () => {
    for await (const _page of pages);
  })();
  await expect(drained).rejects.toThrow(SourceIdentityError);
  await expect(drained).rejects.toThrow(message);
});

it('skips GET when HEAD Content-MD5 (base64) matches even if Last-Modified changed (#70)', async () => {
  const base64Md5 = createHash('md5').update(archive).digest('base64');
  const requests = serve(archive, {
    'last-modified': 'Tue, 31 Mar 2026 18:12:43 GMT',
    'content-md5': base64Md5,
  });
  expect(await verifyPublisherFile(file, signal())).toEqual({ ...file, date: '2026-03-31' });
  expect(requests).toEqual([`HEAD ${address}`]);
});

it('detects changed content when HEAD Content-MD5 differs even if size and date match (#70)', async () => {
  const altered = Buffer.from(archive);
  altered[0] = (altered[0] ?? 0) ^ 0xff;
  const alteredHex = md5(altered);
  const alteredBase64 = createHash('md5').update(altered).digest('base64');
  const requests = serve(altered, { ...modified, 'content-md5': alteredBase64 });
  expect(await verifyPublisherFile(file, signal())).toEqual({ ...file, md5: alteredHex });
  expect(requests).toEqual([`HEAD ${address}`]);
});

it('accepts a pinned Wayback HEAD response without Content-Length while keeping strict checks for ordinary hosts (#67)', async () => {
  const waybackFile: MirrorFile = {
    source: 'se_soldiers',
    item: 'https://web.archive.org/web/20250429162101id_/https://data.gov.ro/dataset/test/download/',
    name: '2017eroi-romani-inhumati-judetul-is.xls',
    date: '2018-06-01',
    bytes: archive.length,
    md5: md5(archive),
    layout: 'se_soldier',
  };
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL | string, init?: RequestInit) => {
      const url = input instanceof URL ? input : new URL(input);
      const method = init?.method ?? 'GET';
      requests.push(`${method} ${url.href}`);
      if (url.hostname !== 'web.archive.org') return new Response(null, { status: 404 });
      return new Response(method === 'HEAD' ? null : archive, {
        status: 200,
        headers: {
          'x-archive-orig-transfer-encoding': 'chunked',
          'x-archive-orig-last-modified': 'Fri, 01 Jun 2018 03:33:01 GMT',
        },
      });
    }),
  );

  expect(await verifyPublisherFile(waybackFile, signal())).toEqual(waybackFile);
  expect(requests).toEqual([
    'HEAD https://web.archive.org/web/20250429162101id_/https://data.gov.ro/dataset/test/download/2017eroi-romani-inhumati-judetul-is.xls',
  ]);
});

it('parses base64 (Manta) and hex (Zenodo) Content-MD5 headers and ignores malformed values (#70)', () => {
  // Real Manta Content-MD5 captured from latest.wikibase.dump.json.gz
  expect(parseContentMd5('g7rZL5JrI4jkcH/S70MjXQ==')).toBe('83bad92f926b2388e4707fd2ef43235d');
  // Real Zenodo hex Content-MD5
  expect(parseContentMd5('55B4797EABBEB1478D694FB52517487B')).toBe(
    '55b4797eabbeb1478d694fb52517487b',
  );
  expect(parseContentMd5(null)).toBeUndefined();
  expect(parseContentMd5('')).toBeUndefined();
  expect(parseContentMd5('not-valid-md5')).toBeUndefined();
  expect(parseContentMd5('g7rZL5JrI4jkcH/S70MjXR==')).toBeUndefined(); // non-canonical padding bits
});

it('supports hex Content-MD5 on HEAD and falls back safely when Content-MD5 is malformed (#70)', async () => {
  const requests = serve(archive, {
    'last-modified': 'Sun, 01 Mar 2026 10:00:00 GMT',
    'content-md5': md5(archive).toUpperCase(),
  });
  expect(await verifyPublisherFile(file, signal())).toEqual({ ...file, date: '2026-03-01' });
  expect(requests).toEqual([`HEAD ${address}`]);

  const fallbackReqs = serve(archive, { ...modified, 'content-md5': 'corrupt-value' });
  expect(await verifyPublisherFile(file, signal())).toEqual(file);
  expect(fallbackReqs).toEqual([`HEAD ${address}`]);
});

it('resolves folder URLs, direct URLs, and pinned Wayback URLs without mangling encoded colons (#67)', () => {
  const wbDir =
    'https://web.archive.org/web/20250610032017id_/https://data.gov.ro/storage/f/2013-11-04T05%3A50%3A43.564Z/';
  const wbFull = `${wbDir}lista-morti-tiganca.xls`;

  expect(isPinnedWaybackUrl(wbFull)).toBe(true);
  expect(isPinnedWaybackUrl('https://files.example/F%C3%A4lt/')).toBe(false);
  expect(publisherFileUrl({ item: wbDir, name: 'lista-morti-tiganca.xls' }).href).toBe(wbFull);
  expect(publisherFileUrl({ item: wbFull, name: 'lista-morti-tiganca.xls' }).href).toBe(wbFull);
  expect(publisherFileUrl({ item: file.item, name: file.name }).href).toBe(address);
});

it('streams GET to hash when allowMissingContentLength is explicitly enabled for a non-Wayback host', async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL | string, init?: RequestInit) => {
      const url = input instanceof URL ? input : new URL(input);
      const method = init?.method ?? 'GET';
      requests.push(`${method} ${url.href}`);
      if (url.hostname !== 'files.example') return new Response(null, { status: 404 });
      return new Response(method === 'HEAD' ? null : archive, {
        status: 200,
        headers: modified,
      });
    }),
  );

  await expect(verifyPublisherFile(file, signal())).rejects.toThrow('stated no size');
  requests.length = 0;

  expect(await verifyPublisherFile(file, signal(), { allowMissingContentLength: true })).toEqual(
    file,
  );
  expect(requests).toEqual([`HEAD ${address}`, `GET ${address}`]);
});

it('enforces sequential per-host pacing when minGapMs is set and honors cancellation (#67)', async () => {
  vi.useFakeTimers();
  try {
    const timestamps: number[] = [];
    const pacedFile: MirrorFile = {
      ...file,
      item: 'https://paced-host.example/files/',
      name: 'one.zip',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string, init?: RequestInit) => {
        const url = input instanceof URL ? input : new URL(input);
        if (url.hostname !== 'paced-host.example') return new Response(null, { status: 404 });
        timestamps.push(Date.now());
        return new Response(init?.method === 'HEAD' ? null : archive, {
          status: 200,
          headers: { 'content-length': String(archive.length), ...modified },
        });
      }),
    );

    const first = verifyPublisherFile(pacedFile, signal(), { minGapMs: 2_500 });
    const second = verifyPublisherFile(pacedFile, signal(), { minGapMs: 2_500 });
    const cancelled = new AbortController();
    const third = verifyPublisherFile(pacedFile, cancelled.signal, { minGapMs: 2_500 });
    cancelled.abort(new Error('abort-wait'));

    await expect(third).rejects.toThrow('abort-wait');
    await vi.advanceTimersByTimeAsync(2_500);
    await expect(first).resolves.toEqual(pacedFile);
    await expect(second).resolves.toEqual(pacedFile);

    expect(timestamps).toHaveLength(2);
    expect(timestamps[1]! - timestamps[0]!).toBeGreaterThanOrEqual(2_500);
  } finally {
    vi.useRealTimers();
  }
});

it('follows same-origin HTTPS redirects when acceptRedirects is enabled and rejects cross-origin redirects', async () => {
  const target = 'https://redirect-host.example/final/soldiers%201.zip';
  const redirectFile: MirrorFile = { ...file, item: 'https://redirect-host.example/start/' };
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL | string, init?: RequestInit) => {
      const url = input instanceof URL ? input : new URL(input);
      requests.push(`${init?.method ?? 'GET'} ${url.href}`);
      if (url.hostname !== 'redirect-host.example') return new Response(null, { status: 404 });
      if (url.pathname.startsWith('/start/')) {
        return new Response(null, { status: 302, headers: { location: target } });
      }
      return new Response(init?.method === 'HEAD' ? null : archive, {
        status: 200,
        headers: { 'content-length': String(archive.length), ...modified },
      });
    }),
  );

  expect(await verifyPublisherFile(redirectFile, signal(), { acceptRedirects: true })).toEqual(
    redirectFile,
  );
  expect(requests).toEqual([
    'HEAD https://redirect-host.example/start/soldiers%201.zip',
    `HEAD ${target}`,
  ]);

  const chunks: Uint8Array[] = [];
  for await (const c of await openPublisherFile(redirectFile, signal(), {
    acceptRedirects: true,
  })) {
    chunks.push(c);
  }
  expect(Buffer.concat(chunks).equals(archive)).toBe(true);

  // Cross-origin redirect must still fail with SourceIdentityError.
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () => new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } }),
    ),
  );
  await expect(
    verifyPublisherFile(redirectFile, signal(), { acceptRedirects: true }),
  ).rejects.toThrow(SourceIdentityError);
});

it('pre-allocates and verifies exact byte length and MD5 in readExactBuffer (#55)', async () => {
  async function* chunksOf(buf: Buffer, step: number) {
    for (let i = 0; i < buf.length; i += step) yield buf.subarray(i, i + step);
  }

  const result = await readExactBuffer(
    chunksOf(archive, 37),
    archive.length,
    'soldiers.zip',
    signal(),
  );
  expect(result.buffer.equals(archive)).toBe(true);
  expect(result.md5).toBe(md5(archive));

  const empty = await readExactBuffer(chunksOf(Buffer.alloc(0), 1), 0, 'empty.bin', signal());
  expect(empty.buffer.length).toBe(0);
  expect(empty.md5).toBe('d41d8cd98f00b204e9800998ecf8427e');

  await expect(
    readExactBuffer(chunksOf(archive, 64), archive.length - 1, 'too-big.zip', signal()),
  ).rejects.toThrow('exceeds reviewed size');

  await expect(
    readExactBuffer(chunksOf(archive, 64), archive.length + 1, 'too-short.zip', signal()),
  ).rejects.toThrow('size did not match');

  const aborted = new AbortController();
  aborted.abort(new Error('stopped'));
  await expect(
    readExactBuffer(chunksOf(archive, 64), archive.length, 'aborted.zip', aborted.signal),
  ).rejects.toThrow('stopped');
});

it('accepts absent, blank, and case-insensitive identity Content-Encoding on HEAD (#90)', async () => {
  for (const encoding of [undefined, '', '   ', 'identity', ' Identity ']) {
    const headers: Record<string, string> = { ...modified };
    if (encoding !== undefined) headers['content-encoding'] = encoding;
    serve(archive, headers);
    expect(await verifyPublisherFile(file, signal()), String(encoding)).toEqual(file);
  }
});

it('sends Accept-Encoding: identity on HEAD and GET and recovers NARA CloudFront Content-Length (#90)', async () => {
  const naraBody = Buffer.from('"MID","SHIP","PORT","ARR_DATE"\r\n"1","PLATA","902",8/14/1892\r\n');
  const naraFile: MirrorFile = {
    source: 'us_german_arrivals',
    item: 'https://catalog.archives.gov/medialz/electronic-records/rg-CIR/GerAm/',
    name: 'CIR0603.HDRSDAT.csv',
    date: '2024-02-09',
    bytes: 1_880_620,
    md5: '517ee43d72c9b89c1f1be6543400832e',
    layout: 'nara_manifest',
  };
  const vilcodFile: MirrorFile = {
    source: 'us_german_arrivals',
    item: 'https://catalog.archives.gov/medialz/electronic-records/rg-CIR/GerAm/',
    name: 'CIR0603.GVILCOD.csv',
    date: '2024-02-09',
    bytes: 424_092,
    md5: 'bb54bfc7e39e49fa54e68bbe012e061a',
    layout: 'nara_village',
  };
  const sizesByName = new Map([
    [naraFile.name, naraFile.bytes],
    [vilcodFile.name, vilcodFile.bytes],
  ]);
  const seen: Array<{ acceptEncoding: string | null; method: string; userAgent: string | null }> =
    [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL | string, init?: RequestInit) => {
      const url = input instanceof URL ? input : new URL(input);
      const name = url.pathname.split('/').at(-1) ?? '';
      const hdrs = new Headers(init?.headers);
      const method = init?.method ?? 'GET';
      const acceptEncoding = hdrs.get('accept-encoding');
      seen.push({ acceptEncoding, method, userAgent: hdrs.get('user-agent') });
      // Mirror real CloudFront behavior captured from catalog.archives.gov:
      // without Accept-Encoding: identity, CloudFront gzips and omits Content-Length.
      if (acceptEncoding?.toLowerCase() !== 'identity') {
        return new Response(method === 'HEAD' ? null : naraBody, {
          status: 200,
          headers: {
            'content-encoding': 'gzip',
            'content-type': 'text/csv',
            'last-modified': 'Fri, 09 Feb 2024 20:04:00 GMT',
            vary: 'Accept-Encoding',
            via: '1.1 34a95ff6629dd0f462325bca6ae702c6.cloudfront.net (CloudFront)',
          },
        });
      }
      const length =
        method === 'HEAD' ? (sizesByName.get(name) ?? naraBody.length) : naraBody.length;
      return new Response(method === 'HEAD' ? null : naraBody, {
        status: 200,
        headers: {
          'accept-ranges': 'bytes',
          'content-length': String(length),
          'content-type': 'text/csv',
          etag: '"517ee43d72c9b89c1f1be6543400832e"',
          'last-modified': 'Fri, 09 Feb 2024 20:04:00 GMT',
        },
      });
    }),
  );

  expect(await verifyPublisherFile(naraFile, signal())).toEqual(naraFile);
  // Sibling *VILCOD.csv file under the same CloudFront origin also resolves cleanly.
  expect(await verifyPublisherFile(vilcodFile, signal())).toEqual(vilcodFile);
  expect((await collectBytes(await openPublisherFile(naraFile, signal()))).equals(naraBody)).toBe(
    true,
  );

  const expectedUa = 'genealogy-mcp-server (https://github.com/cyanheads/genealogy-mcp-server)';
  expect(seen).toEqual([
    { method: 'HEAD', acceptEncoding: 'identity', userAgent: expectedUa },
    { method: 'HEAD', acceptEncoding: 'identity', userAgent: expectedUa },
    { method: 'GET', acceptEncoding: 'identity', userAgent: expectedUa },
  ]);
});

it('preserves Accept-Encoding: identity and User-Agent when request() receives extra headers (#90)', async () => {
  let captured: Headers | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn((_input: URL | string, init?: RequestInit) => {
      captured = new Headers(init?.headers);
      return new Response(null, { status: 206 });
    }),
  );

  const res = await request(new URL('https://files.example/archive.csv'), signal(), {
    host: 'files.example',
    fileName: 'archive.csv',
    headers: {
      Range: 'bytes=1024-',
      'accept-encoding': 'gzip, br',
      'user-agent': 'overridden',
    },
  });
  expect(res.status).toBe(206);
  expect(captured?.get('range')).toBe('bytes=1024-');
  expect(captured?.get('accept-encoding')).toBe('identity');
  expect(captured?.get('user-agent')).toBe(
    'genealogy-mcp-server (https://github.com/cyanheads/genealogy-mcp-server)',
  );
});

it('rejects non-identity Content-Encoding even on a pinned Wayback HEAD response (#90)', async () => {
  const waybackFile: MirrorFile = {
    source: 'se_soldiers',
    item: 'https://web.archive.org/web/20250429162101id_/https://data.gov.ro/dataset/test/download/',
    name: '2017eroi-romani-inhumati-judetul-is.xls',
    date: '2018-06-01',
    bytes: archive.length,
    md5: md5(archive),
    layout: 'se_soldier',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Response(null, {
          status: 200,
          headers: {
            'content-encoding': 'gzip',
            'x-archive-orig-last-modified': 'Fri, 01 Jun 2018 03:33:01 GMT',
          },
        }),
    ),
  );
  await expect(verifyPublisherFile(waybackFile, signal())).rejects.toThrow(SourceIdentityError);
});

it.each([
  [
    'gzip with Content-Length',
    { 'content-encoding': 'gzip', 'content-length': String(archive.length) },
  ],
  ['gzip without Content-Length', { 'content-encoding': 'gzip', 'content-length': '' }],
  ['br encoding', { 'content-encoding': 'br', 'content-length': String(archive.length) }],
  ['uppercase GZIP', { 'content-encoding': ' GZIP ', 'content-length': String(archive.length) }],
  [
    'multi-value gzip, identity',
    { 'content-encoding': 'gzip, identity', 'content-length': String(archive.length) },
  ],
])('rejects HEAD response with non-identity Content-Encoding (%s) (#90)', async (_, headers) => {
  const requests = serve(archive, { ...modified, ...headers });
  const err = await verifyPublisherFile(file, signal()).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(SourceIdentityError);
  expect((err as Error).message).toContain('files.example');
  expect((err as Error).message).toContain(file.name);
  expect(requests).toHaveLength(1);
});

it('preserves SourceIdentityError when response.body.cancel() rejects on non-identity HEAD (#90)', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              return Promise.reject(new TypeError('ECONNRESET'));
            },
          }),
          {
            status: 200,
            headers: { ...modified, 'content-encoding': 'gzip', 'content-length': '10' },
          },
        ),
    ),
  );
  await expect(verifyPublisherFile(file, signal())).rejects.toThrow(SourceIdentityError);
});

it('keeps an unchanged S3-style multipart file on HEAD without Content-MD5 or GET', async () => {
  const s3File: MirrorFile = {
    source: 'se_soldiers',
    item: 'https://bucket.s3.us-east-2.amazonaws.com/metadata/json/',
    name: 'al.json',
    date: '2021-03-17',
    bytes: archive.length,
    md5: md5(archive),
    layout: 'se_soldier',
  };
  const requests = serve(archive, {
    'last-modified': 'Wed, 17 Mar 2021 21:25:00 GMT',
    etag: '"6193f73811ee1a4bfab14dee144787fe-2"',
  });
  expect(await verifyPublisherFile(s3File, signal())).toEqual(s3File);
  expect(requests).toEqual([
    'HEAD https://bucket.s3.us-east-2.amazonaws.com/metadata/json/al.json',
  ]);
});

const sha256 = (body: Uint8Array) => createHash('sha256').update(body).digest('hex');

it('verifies Hugging Face commit-pinned resolve URLs via HEAD 302 X-Linked-Size and X-Linked-ETag without GET (#166)', async () => {
  const commit = '434801100e6a77369f44a8c981a488fb9977cdd1';
  const hfFile: MirrorFile = {
    source: 'us_census_1940',
    item: `https://huggingface.co/datasets/trans-co/us-census/resolve/${commit}/1940/people/`,
    page: 'https://huggingface.co/datasets/trans-co/us-census',
    name: 'de.parquet',
    date: '2027-01-02',
    bytes: archive.length,
    sha256: sha256(archive),
    layout: 'us_census_1940',
  };
  const resolveUrl = publisherFileUrl(hfFile).href;
  const cdnUrl = 'https://us.aws.cdn.hf.co/xet-bridge-us/abc123/de.parquet?Expires=9999999999';
  expect(isHuggingFaceResolveUrl(resolveUrl)).toBe(true);
  expect(isHuggingFaceResolveUrl('https://huggingface.co/datasets/trans-co/us-census')).toBe(false);
  expect(parseLinkedSha256(`"${hfFile.sha256}"`)).toBe(hfFile.sha256);
  expect(parseLinkedSha256('not-a-sha256')).toBeUndefined();

  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL | string, init?: RequestInit) => {
      const url = input instanceof URL ? input : new URL(input);
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${url.hostname}`);
      if (url.hostname === 'huggingface.co') {
        return new Response(null, {
          status: 302,
          headers: {
            location: cdnUrl,
            'x-repo-commit': commit,
            'x-linked-size': String(archive.length),
            'x-linked-etag': `"${hfFile.sha256}"`,
          },
        });
      }
      if (url.hostname === 'us.aws.cdn.hf.co') {
        return new Response(archive, {
          status: 200,
          headers: { 'content-length': String(archive.length) },
        });
      }
      return new Response(null, { status: 404 });
    }),
  );

  // HEAD verifies without following 302 or downloading body!
  expect(await verifySourceFiles([hfFile], signal())).toEqual([hfFile]);
  expect(calls).toEqual(['HEAD huggingface.co']);

  // GET follows allowlisted huggingface.co -> *.hf.co redirect and checks SHA-256!
  calls.length = 0;
  const downloaded = await collectBytes(
    checkedBytes(hfFile, await openPublisherFile(hfFile, signal())),
  );
  expect(downloaded.equals(archive)).toBe(true);
  expect(calls).toEqual(['GET huggingface.co', 'GET us.aws.cdn.hf.co']);
});

it.each([
  [
    'non-hf.co redirect',
    'https://evil.example/de.parquet',
    '434801100e6a77369f44a8c981a488fb9977cdd1',
    archive.length,
    sha256(archive),
  ],
  [
    'spoofed suffix host',
    'https://evil-hf.co/de.parquet',
    '434801100e6a77369f44a8c981a488fb9977cdd1',
    archive.length,
    sha256(archive),
  ],
  [
    'insecure http redirect',
    'http://us.aws.cdn.hf.co/de.parquet',
    '434801100e6a77369f44a8c981a488fb9977cdd1',
    archive.length,
    sha256(archive),
  ],
  [
    'wrong x-repo-commit',
    'https://us.aws.cdn.hf.co/de.parquet',
    '0000000000000000000000000000000000000000',
    archive.length,
    sha256(archive),
  ],
  [
    'wrong x-linked-size',
    'https://us.aws.cdn.hf.co/de.parquet',
    '434801100e6a77369f44a8c981a488fb9977cdd1',
    archive.length + 1,
    sha256(archive),
  ],
  [
    'wrong x-linked-etag',
    'https://us.aws.cdn.hf.co/de.parquet',
    '434801100e6a77369f44a8c981a488fb9977cdd1',
    archive.length,
    '0'.repeat(64),
  ],
])(
  'rejects invalid Hugging Face HEAD metadata (%s) (#166)',
  async (_label, location, commitHeader, size, etag) => {
    const commit = '434801100e6a77369f44a8c981a488fb9977cdd1';
    const hfFile: MirrorFile = {
      source: 'us_census_1940',
      item: `https://huggingface.co/datasets/trans-co/us-census/resolve/${commit}/1940/people/`,
      name: 'de.parquet',
      date: '2027-01-02',
      bytes: archive.length,
      sha256: sha256(archive),
      layout: 'us_census_1940',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Response(null, {
            status: 302,
            headers: {
              location,
              'x-repo-commit': commitHeader,
              'x-linked-size': String(size),
              'x-linked-etag': `"${etag}"`,
            },
          }),
      ),
    );
    await expect(verifyPublisherFile(hfFile, signal())).rejects.toThrow(SourceIdentityError);
  },
);

it('resumes Hugging Face CDN downloads via Range after a mid-stream disconnect (#166)', async () => {
  vi.useFakeTimers();
  const commit = '434801100e6a77369f44a8c981a488fb9977cdd1';
  const hfFile: MirrorFile = {
    source: 'us_census_1940',
    item: `https://huggingface.co/datasets/trans-co/us-census/resolve/${commit}/1940/people/`,
    name: 'de.parquet',
    date: '2027-01-02',
    bytes: archive.length,
    sha256: sha256(archive),
    layout: 'us_census_1940',
  };
  const cut = Math.floor(archive.length / 2);
  const ranges: Array<string | null> = [];
  let cdnHits = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL | string, init?: RequestInit) => {
      const url = input instanceof URL ? input : new URL(input);
      if (url.hostname === 'huggingface.co') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://us.aws.cdn.hf.co/xet-bridge-us/de.parquet' },
        });
      }
      if (url.hostname !== 'us.aws.cdn.hf.co') return new Response(null, { status: 404 });
      const range = new Headers(init?.headers).get('range');
      ranges.push(range);
      cdnHits++;
      if (cdnHits === 1) {
        return new Response(failingStream(archive.subarray(0, cut)), {
          status: 200,
          headers: { 'content-length': String(archive.length) },
        });
      }
      return partialResponse(archive, cut);
    }),
  );

  const pending = collectBytes(checkedBytes(hfFile, await openPublisherFile(hfFile, signal())));
  await vi.advanceTimersByTimeAsync(1_000);
  const body = await pending;
  expect(body.equals(archive)).toBe(true);
  expect(ranges).toEqual([null, `bytes=${cut}-`]);
});

it('accepts both v0.7.1 md5-only manifests and sha256-only manifests in readSnapshot while rejecting digest-less files (#166)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'genealogy-snapshot-sha256-'));
  try {
    const gen = 'generation-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const genDir = join(root, gen);
    await mkdir(genDir, { recursive: true });
    await publishJson(join(genDir, 'va_birls.sqlite'), {});
    await publishJson(join(genDir, 'us_census_1940.sqlite'), {});
    await publishJson(join(root, 'active.json'), gen);

    await publishJson(join(genDir, 'manifest.json'), {
      version: schemaVersion,
      policyVersion,
      withholdLiving: false,
      publishedAt: '2027-01-02T00:00:00.000Z',
      sources: {
        va_birls: {
          storage: gen,
          total: 1,
          asOf: '2024-12-24',
          files: [
            {
              source: 'va_birls',
              item: 'BIRLS_database',
              date: '2024-12-24',
              name: 'legacy.csv',
              bytes: 100,
              md5: 'a'.repeat(32),
              layout: 'birls_main',
            },
          ],
          fileCounts: [{ input: 1, accepted: 1, excluded: 0 }],
        },
        us_census_1940: {
          storage: gen,
          total: 1,
          asOf: '2027-01-02',
          files: [
            {
              source: 'us_census_1940',
              item: 'https://huggingface.co/datasets/trans-co/us-census/resolve/434801100e6a77369f44a8c981a488fb9977cdd1/1940/people/',
              date: '2027-01-02',
              name: 'de.parquet',
              bytes: 100,
              sha256: 'b'.repeat(64),
              layout: 'us_census_1940',
            },
          ],
          fileCounts: [{ input: 1, accepted: 1, excluded: 0 }],
        },
      },
    });
    const loaded = readSnapshot(root, false);
    expect(loaded?.manifest.sources.va_birls?.files[0]?.md5).toBe('a'.repeat(32));
    expect(loaded?.manifest.sources.us_census_1940?.files[0]?.sha256).toBe('b'.repeat(64));

    // A manifest entry with neither md5 nor sha256 must be rejected.
    await publishJson(join(genDir, 'manifest.json'), {
      version: schemaVersion,
      policyVersion,
      withholdLiving: false,
      publishedAt: '2027-01-02T00:00:00.000Z',
      sources: {
        us_census_1940: {
          storage: gen,
          total: 1,
          asOf: '2027-01-02',
          files: [
            {
              source: 'us_census_1940',
              item: 'https://huggingface.co/datasets/trans-co/us-census/resolve/434801100e6a77369f44a8c981a488fb9977cdd1/1940/people/',
              date: '2027-01-02',
              name: 'de.parquet',
              bytes: 100,
              layout: 'us_census_1940',
            },
          ],
          fileCounts: [{ input: 1, accepted: 1, excluded: 0 }],
        },
      },
    });
    expect(readSnapshot(root, false)).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
