/** @fileoverview Read image metadata from WikiTree without downloading the images. */
import { z } from '@cyanheads/mcp-ts-core';
import { parseWikiTree, sourceId, wikiTreeFailure } from './profile.js';
import { wikiRequest } from './wiki-request.js';

/** Photo and document fields shared by the profile schema and gallery reader. */
export const photoSchema = z
  .object({
    title: z.string().optional().describe('Image title.'),
    date: z
      .string()
      .optional()
      .describe('Recorded date, including partial dates with zero components.'),
    location: z.string().optional().describe('Recorded location.'),
    type: z.string().optional().describe('WikiTree image type. A source marks a document scan.'),
    width: z.int().nonnegative().optional().describe('Original width in pixels.'),
    height: z.int().nonnegative().optional().describe('Original height in pixels.'),
    size_bytes: z.int().nonnegative().optional().describe('File size in bytes.'),
    url: z.string().optional().describe('WikiTree image page.'),
    image_url: z.string().optional().describe('Full-size image on WikiTree.'),
  })
  .describe('WikiTree photograph or document scan.');

const text = z.string().nullish();
const size = sourceId.pipe(z.int().nonnegative()).nullish();
const pageSize = 100;
const envelope = z.tuple([
  z.object({
    status: z.literal([0, 'Invalid WikiTree ID', 'Permission denied']),
    start: sourceId.optional(),
    photos: z
      .array(
        z.object({
          PageId: sourceId.nullish(),
          Title: text,
          Location: text,
          Type: text,
          Date: text,
          Width: size,
          Height: size,
          Size: size,
          URL: text,
          URL_300: text,
        }),
      )
      .optional(),
  }),
]);

function photoLink(path: string | null | undefined, prefix: string) {
  if (!path?.startsWith(prefix)) return;
  const url = URL.parse(path, 'https://www.wikitree.com');
  return url?.origin === 'https://www.wikitree.com' &&
    url.pathname.startsWith(prefix) &&
    url.pathname.length > prefix.length
    ? url.href
    : undefined;
}

/** URL_300 is either the original or a thumbnail with the original path embedded in it. */
export function originalPhotoUrl(path: string | null | undefined) {
  if (path?.startsWith('/photo.php/thumb/')) {
    const parts = path.split('/');
    if (parts.length !== 7 || !parts[3] || !parts[4] || !parts[5] || !parts[6]) return;
    return photoLink(`/photo.php/${parts[3]}/${parts[4]}/${parts[5]}`, '/photo.php/');
  }
  return photoLink(path, '/photo.php/');
}

/** Only an explicit empty page confirms that a profile has no photos. */
export async function readPhotos(key: string, signal: AbortSignal) {
  const photos: z.infer<typeof photoSchema>[] = [];
  const seen = new Set<number>();
  for (;;) {
    const [page] = parseWikiTree(
      envelope,
      await wikiRequest(
        'getPhotos',
        { key, limit: String(pageSize), start: String(photos.length) },
        signal,
      ),
    );
    if (page.status === 'Permission denied') return page.status;
    if (page.status !== 0 || !page.photos) {
      if (photos.length) throw wikiTreeFailure();
      return;
    }
    if (page.photos.length > pageSize || (page.start !== undefined && page.start !== photos.length))
      throw wikiTreeFailure();
    for (const entry of page.photos) {
      if (entry.PageId != null) {
        if (seen.has(entry.PageId)) throw wikiTreeFailure();
        seen.add(entry.PageId);
      }
      const location = entry.Location?.trim();
      const date = entry.Date?.trim();
      photos.push({
        title: entry.Title?.trim() || undefined,
        type: entry.Type?.trim() || undefined,
        location: location && location !== '0' ? location : undefined,
        date: date && date !== '0000-00-00' ? date : undefined,
        width: entry.Width ?? undefined,
        height: entry.Height ?? undefined,
        size_bytes: entry.Size ?? undefined,
        url: photoLink(entry.URL, '/photo/'),
        image_url: originalPhotoUrl(entry.URL_300),
      });
    }
    if (page.photos.length < pageSize) return photos;
  }
}
