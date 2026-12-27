/**
 * @fileoverview Read one member of a zip archive held in memory.
 * @module services/mirror/zip-member
 */
import { Readable } from 'node:stream';
import { createInflateRaw } from 'node:zlib';
import { SourceIdentityError } from './download.js';

const endOfDirectory = Buffer.from('PK\x05\x06', 'latin1');
const directoryEntry = 0x02014b50;
const localHeader = 0x04034b50;

/** The compressed bytes and method of a member, found through the archive's central directory. */
function findMember(archive: Buffer, name: string): { data: Buffer; method: number } | undefined {
  const end = archive.lastIndexOf(endOfDirectory);
  if (end < 0) return;
  let at = archive.readUInt32LE(end + 16);
  for (let left = archive.readUInt16LE(end + 10); left > 0; left--) {
    if (archive.readUInt32LE(at) !== directoryEntry) return;
    const nameLength = archive.readUInt16LE(at + 28);
    if (archive.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const header = archive.readUInt32LE(at + 42);
      if (archive.readUInt32LE(header) !== localHeader) return;
      // The local header has its own extra field, so its lengths can differ from the directory's.
      const start =
        header + 30 + archive.readUInt16LE(header + 26) + archive.readUInt16LE(header + 28);
      return {
        method: archive.readUInt16LE(at + 10),
        data: archive.subarray(start, start + archive.readUInt32LE(at + 20)),
      };
    }
    at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return;
}

/** Inflate a member as a stream. Throws when the archive doesn't hold it in a supported form. */
export function zipMember(archive: Buffer, name: string): AsyncIterable<Uint8Array> {
  let member: ReturnType<typeof findMember>;
  try {
    member = findMember(archive, name);
  } catch (err) {
    // An offset outside the archive means its directory is damaged.
    if (!(err instanceof RangeError)) throw err;
  }
  if (member?.method === 0) return Readable.from([member.data]);
  if (member?.method !== 8)
    throw new SourceIdentityError(`Zip archive has no readable member ${name}.`);
  return Readable.from([member.data]).pipe(createInflateRaw());
}
