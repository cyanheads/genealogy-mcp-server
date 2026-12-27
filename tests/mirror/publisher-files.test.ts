/** @fileoverview Files read from a publisher's own site: current identity, zip members and resume. */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { mirrorSync, verifySourceFiles } from '../../src/services/mirror/mirror-sync.js';
import { installFixtureSignatures, swedishCsv, zip } from './archive-fixture.js';

let restoreSignatures: () => unknown;
const signal = () => new AbortController().signal;

beforeEach(() => {
  restoreSignatures = installFixtureSignatures();
});
afterEach(() => {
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
