/**
 * @fileoverview Files a publisher serves from its own site and replaces in place, read over HTTPS.
 * @module services/mirror/publisher-files
 */
import { createHash } from 'node:crypto';
import {
  bodyChunks,
  request,
  retryPause,
  SourceIdentityError,
  statusError,
  TransientSourceError,
} from './download.js';
import type { MirrorFile } from './mirror-sources.js';

const fileUrl = ({ item, name }: MirrorFile) => new URL(encodeURIComponent(name), item);

async function open(url: URL, signal: AbortSignal, method?: 'HEAD'): Promise<Response> {
  const response = await request(url, signal, { host: url.hostname, ...(method && { method }) });
  if (response.status === 200) return response;
  await response.body?.cancel();
  throw statusError(response, url.hostname);
}

/** Open a file's bytes. */
export async function openPublisherFile(
  file: MirrorFile,
  signal: AbortSignal,
): Promise<AsyncIterable<Uint8Array>> {
  const idle = new AbortController();
  const response = await open(fileUrl(file), AbortSignal.any([signal, idle.signal]));
  return bodyChunks(response, file.name, signal, idle);
}

async function readIdentity(file: MirrorFile, signal: AbortSignal): Promise<MirrorFile> {
  const { headers } = await open(fileUrl(file), signal, 'HEAD');
  const bytes = Number(headers.get('content-length'));
  if (!Number.isSafeInteger(bytes) || bytes <= 0)
    throw new SourceIdentityError(`${fileUrl(file).hostname} stated no size for ${file.name}.`);
  const modified = new Date(headers.get('last-modified') ?? Number.NaN);
  // Some publishers send the Unix epoch when they have no date.
  const date = modified.getUTCFullYear() > 1970 ? modified.toISOString().slice(0, 10) : file.date;
  if (bytes === file.bytes && date === file.date) return file;
  const hash = createHash('md5');
  let received = 0;
  for await (const chunk of await openPublisherFile(file, signal)) {
    received += chunk.length;
    hash.update(chunk);
  }
  if (received !== bytes) throw new TransientSourceError(`Download incomplete for ${file.name}.`);
  return { ...file, bytes, date, md5: hash.digest('hex') };
}

/**
 * Resolve a file's current size, date and digest. The site publishes no digest, so a file that no longer
 * matches the reviewed size and date is downloaded once to hash it. Its header is still checked on import.
 */
export async function verifyPublisherFile(
  file: MirrorFile,
  callerSignal: AbortSignal,
): Promise<MirrorFile> {
  const deadline = AbortSignal.any([callerSignal, AbortSignal.timeout(1_800_000)]);
  for (let attempt = 0; ; attempt++) {
    try {
      return await readIdentity(file, AbortSignal.any([deadline, AbortSignal.timeout(600_000)]));
    } catch (err) {
      await retryPause(err, attempt, deadline);
    }
  }
}
