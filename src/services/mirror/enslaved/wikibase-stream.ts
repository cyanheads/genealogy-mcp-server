/**
 * @fileoverview Streaming MediaWiki Wikibase `.json.gz` reader and compact claim extraction helpers.
 * @module services/mirror/enslaved/wikibase-stream
 */
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import type { GenealogyDate } from '../../genealogy/records.js';
import { SourceIdentityError, TransientSourceError } from '../download.js';
import type { MirrorFile } from '../mirror-sources.js';
import { checkedBytes } from '../mirror-sync.js';

export interface WikibaseSnak {
  datatype?: string | undefined;
  datavalue?:
    | {
        type?: string | undefined;
        value?: unknown;
      }
    | undefined;
  property?: string | undefined;
  snaktype?: string | undefined;
}

export interface WikibaseReference {
  snaks?: Record<string, WikibaseSnak[] | undefined> | undefined;
}

export interface WikibaseStatement {
  mainsnak?: WikibaseSnak | undefined;
  qualifiers?: Record<string, WikibaseSnak[] | undefined> | undefined;
  rank?: string | undefined;
  references?: WikibaseReference[] | undefined;
}

export interface WikibaseEntity {
  aliases?: Record<string, Array<{ value?: string | undefined }> | undefined> | undefined;
  claims?: Record<string, WikibaseStatement[] | undefined> | undefined;
  datatype?: string | undefined;
  descriptions?: Record<string, { value?: string | undefined } | undefined> | undefined;
  id: string;
  labels?: Record<string, { value?: string | undefined } | undefined> | undefined;
  type: 'item' | 'property';
}

export interface StreamWikibaseOptions {
  /** Optional fast filter applied to raw trimmed JSON object lines before `JSON.parse`. */
  shouldParseLine?: ((line: string) => boolean) | undefined;
}

const fastItemPrefix = /^\{"type":"item","id":"Q(\d+)"/u;

/** Extract numeric QID from the start of a canonical MediaWiki dumpJson item line, if present. */
export function peekItemNumericId(line: string): number | undefined {
  const match = fastItemPrefix.exec(line);
  if (!match?.[1]) return undefined;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** Parse a `Q<digits>` item identifier into its positive integer id, or `undefined`. */
export function parseQid(id: string | undefined): number | undefined {
  if (id?.[0] !== 'Q') return undefined;
  const num = Number(id.slice(1));
  return Number.isSafeInteger(num) && num > 0 && `Q${num}` === id ? num : undefined;
}

/** Format a numeric item id back into its canonical `Q<id>` string. */
export function formatQid(id: number): string {
  return `Q${id}`;
}

/** Return the English label (or first available label) of a Wikibase entity. */
export function entityLabel(entity: WikibaseEntity): string {
  const en = entity.labels?.en?.value?.trim();
  if (en) return en;
  if (!entity.labels) return '';
  for (const entry of Object.values(entity.labels)) {
    const value = entry?.value?.trim();
    if (value) return value;
  }
  return '';
}

/** Extract a numeric QID from a `wikibase-entityid` snak value. */
export function snakItemId(snak: WikibaseSnak | undefined): number | undefined {
  if (snak?.snaktype !== 'value' || snak.datavalue?.type !== 'wikibase-entityid') return undefined;
  const value = snak.datavalue.value as
    | {
        'entity-type'?: string | undefined;
        id?: string | undefined;
        'numeric-id'?: number | undefined;
      }
    | undefined;
  if (!value || value['entity-type'] === 'property') return undefined;
  if (typeof value.id === 'string') return parseQid(value.id);
  if (
    typeof value['numeric-id'] === 'number' &&
    Number.isSafeInteger(value['numeric-id']) &&
    value['numeric-id'] > 0
  ) {
    return value['numeric-id'];
  }
  return undefined;
}

/** Extract a trimmed non-empty string value from a `string` or `url` snak. */
export function snakString(snak: WikibaseSnak | undefined): string | undefined {
  if (snak?.snaktype !== 'value') return undefined;
  const value = snak.datavalue?.value;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Extract a finite numeric amount from a Wikibase `quantity` snak (`"+30"` -> `30`). */
export function snakQuantity(snak: WikibaseSnak | undefined): number | undefined {
  if (snak?.snaktype !== 'value' || snak.datavalue?.type !== 'quantity') return undefined;
  const value = snak.datavalue.value as { amount?: string | undefined } | undefined;
  if (typeof value?.amount !== 'string') return undefined;
  const num = Number(value.amount);
  return Number.isFinite(num) ? num : undefined;
}

const wikibaseTimePattern = /^([+-]?)(\d{4,})-(\d{2})-(\d{2})T/u;

/**
 * Parse a Wikibase `time` snak into a lossless `GenealogyDate` honoring `precision`
 * (9=year, 10=month, 11=day, <9=approximate). Dummy `-01-01` month/day suffixes at year
 * precision are never promoted to month/day facts.
 */
export function snakDate(
  snak: WikibaseSnak | undefined,
  status?: string,
): GenealogyDate | undefined {
  if (snak?.snaktype !== 'value' || snak.datavalue?.type !== 'time') return undefined;
  const value = snak.datavalue.value as
    | { precision?: number | undefined; time?: string | undefined }
    | undefined;
  if (typeof value?.time !== 'string') return undefined;
  const match = wikibaseTimePattern.exec(value.time);
  if (!match?.[2] || !match[3] || !match[4]) return undefined;
  if (match[1] === '-') return { raw: value.time, ...(status && { status }) };
  const year = Number(match[2]);
  if (!Number.isSafeInteger(year) || year < 1 || year > 9999) {
    return { raw: value.time, ...(status && { status }) };
  }
  const precision = typeof value.precision === 'number' ? value.precision : 9;
  const yearText = String(year).padStart(4, '0');
  if (precision < 9) {
    return {
      raw: yearText,
      year,
      status: status ?? (precision === 8 ? 'decade' : 'approximate'),
    };
  }
  const month = Number(match[3]);
  const day = Number(match[4]);
  if (precision === 9 || month < 1 || month > 12) {
    return { raw: yearText, year, ...(status && { status }) };
  }
  const monthText = String(month).padStart(2, '0');
  if (precision === 10 || day < 1 || day > 31) {
    return { raw: `${yearText}-${monthText}`, year, month, ...(status && { status }) };
  }
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return { raw: `${yearText}-${monthText}`, year, month, ...(status && { status }) };
  }
  const dayText = String(day).padStart(2, '0');
  return {
    raw: `${yearText}-${monthText}-${dayText}`,
    year,
    month,
    day,
    ...(status && { status }),
  };
}

/** Non-deprecated statements for a property on an entity. */
export function activeStatements(
  entity: WikibaseEntity,
  property: string,
): readonly WikibaseStatement[] {
  const list = entity.claims?.[property];
  if (!list || list.length === 0) return [];
  return list.filter((stmt) => stmt.rank !== 'deprecated');
}

/** Collect all unique item QIDs referenced in a statement's `references[].snaks.P6`. */
export function statementReferenceIds(stmt: WikibaseStatement): number[] {
  const refs = stmt.references;
  if (!refs || refs.length === 0) return [];
  const out: number[] = [];
  for (const ref of refs) {
    const p6 = ref.snaks?.P6;
    if (!p6) continue;
    for (const snak of p6) {
      const id = snakItemId(snak);
      if (id !== undefined) out.push(id);
    }
  }
  return out;
}

/** Collect all unique item QIDs from a qualifier property on a statement. */
export function qualifierItemIds(stmt: WikibaseStatement, property: string): number[] {
  const snaks = stmt.qualifiers?.[property];
  if (!snaks || snaks.length === 0) return [];
  const out: number[] = [];
  for (const snak of snaks) {
    const id = snakItemId(snak);
    if (id !== undefined) out.push(id);
  }
  return out;
}

function parseEntityLine(rawLine: string, name: string): WikibaseEntity | undefined {
  let line = rawLine.trim();
  if (!line || line === '[' || line === ']') return undefined;
  if (line.endsWith(',')) line = line.slice(0, -1).trimEnd();
  if (!line) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new SourceIdentityError(`Could not parse Wikibase entity JSON in ${name}.`);
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    !('id' in parsed) ||
    !('type' in parsed)
  ) {
    throw new SourceIdentityError(`Unexpected Wikibase entity structure in ${name}.`);
  }
  const record = parsed as { id?: unknown; type?: unknown };
  if (typeof record.id !== 'string' || (record.type !== 'item' && record.type !== 'property')) {
    throw new SourceIdentityError(`Unexpected Wikibase entity header in ${name}.`);
  }
  return parsed as WikibaseEntity;
}

/**
 * Stream a verified gzipped MediaWiki Wikibase dump (`.json.gz`) entity-by-entity using Node's
 * `Readable.from` + `createGunzip()`, verifying exact compressed `bytes` and `md5` without
 * buffering the archive or writing any raw bytes to disk.
 */
export async function* streamWikibaseDump(
  file: MirrorFile,
  chunks: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
  options?: StreamWikibaseOptions,
): AsyncGenerator<WikibaseEntity | null> {
  const gunzip = createGunzip();
  const source = Readable.from(checkedBytes(file, chunks));
  const transfer = pipeline(source, gunzip, { signal }).then(
    () => ({}),
    (error: unknown) => ({ error }),
  );
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const shouldParse = options?.shouldParseLine;
  let carry = '';
  let sawEntityLine = false;
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      signal.throwIfAborted();
      carry += decoder.decode(chunk, { stream: true });
      let start = 0;
      for (;;) {
        const nl = carry.indexOf('\n', start);
        if (nl === -1) break;
        const rawLine = carry.slice(start, nl);
        start = nl + 1;
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed === '[' || trimmed === ']') continue;
        sawEntityLine = true;
        if (shouldParse && !shouldParse(trimmed)) {
          yield null;
          continue;
        }
        const entity = parseEntityLine(trimmed, file.name);
        if (entity) yield entity;
      }
      carry = start > 0 ? carry.slice(start) : carry;
    }
    carry += decoder.decode();
    const tail = carry.trim();
    if (tail && tail !== '[' && tail !== ']') {
      sawEntityLine = true;
      if (shouldParse && !shouldParse(tail)) {
        yield null;
      } else {
        const entity = parseEntityLine(tail, file.name);
        if (entity) yield entity;
      }
    }
    const outcome = await transfer;
    if ('error' in outcome) throw outcome.error;
    if (!sawEntityLine) {
      throw new SourceIdentityError(`Wikibase dump contained no entities in ${file.name}.`);
    }
  } catch (err) {
    signal.throwIfAborted();
    if (err instanceof SourceIdentityError || err instanceof TransientSourceError) throw err;
    throw new SourceIdentityError(`Could not decode Wikibase dump stream for ${file.name}.`);
  } finally {
    gunzip.destroy();
    source.destroy();
    await transfer;
  }
}
