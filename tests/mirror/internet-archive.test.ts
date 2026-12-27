/** @fileoverview Internet Archive metadata verification, per-item public-domain exemptions, and redirect safety. */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import { openArchiveFile, verifyArchiveItem } from '../../src/services/mirror/internet-archive.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';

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
