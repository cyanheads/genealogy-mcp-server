/**
 * @fileoverview Read one reviewed UTF-8 JSON array in memory, validating every key against a reviewed schema.
 * @module services/mirror/json-rows
 */
import { createHash } from 'node:crypto';
import { SourceIdentityError } from './download.js';

/** Accepted in-memory or streaming UTF-8 JSON array inputs. */
export type JsonRowsInput = Buffer | Uint8Array | string | AsyncIterable<Uint8Array>;

/** Schema and verification options for reading a reviewed JSON array. */
export interface JsonRowsOptions {
  /** Reviewed keys projected onto yielded rows. */
  allowedKeys: ReadonlySet<string>;
  /** Optional expected SHA-256 hex digest over sorted unique observed keys (`jsonLayoutSignature`). */
  expectedSignature?: string | undefined;
  /** Reviewed keys known in the source but hard-excluded before rows leave the reader. */
  ignoredKeys?: ReadonlySet<string> | undefined;
  /** Optional byte ceiling when collecting from a stream, throwing `SourceIdentityError` if exceeded. */
  maxBytes?: number | undefined;
  /** Source label included in error messages (never leaks record content). */
  name: string;
  /** Optional observer invoked once after schema validation with the computed signature and sorted keys. */
  onSignature?: ((signature: string, observedKeys: readonly string[]) => void) | undefined;
  /** Optional cancellation signal checked while reading input and yielding rows. */
  signal?: AbortSignal | undefined;
}

const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

/** Compute the stable SHA-256 hex layout signature over a sorted set of unique object keys. */
export function jsonLayoutSignature(keys: Iterable<string>): string {
  const unique = [...new Set(keys)].sort();
  return createHash('sha256').update(JSON.stringify(unique)).digest('hex');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readUtf8Text(
  input: JsonRowsInput,
  name: string,
  maxBytes: number | undefined,
  signal: AbortSignal | undefined,
): Promise<string> {
  signal?.throwIfAborted();
  if (typeof input === 'string') {
    if (maxBytes !== undefined && Buffer.byteLength(input, 'utf8') > maxBytes) {
      throw new SourceIdentityError(`JSON payload exceeds reviewed size for ${name}.`);
    }
    return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  }

  let bytes: Uint8Array;
  if (input instanceof Uint8Array) {
    if (maxBytes !== undefined && input.byteLength > maxBytes) {
      throw new SourceIdentityError(`JSON payload exceeds reviewed size for ${name}.`);
    }
    bytes = input;
  } else {
    const parts: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of input) {
      signal?.throwIfAborted();
      total += chunk.byteLength;
      if (maxBytes !== undefined && total > maxBytes) {
        throw new SourceIdentityError(`JSON payload exceeds reviewed size for ${name}.`);
      }
      if (chunk.byteLength > 0) parts.push(chunk);
    }
    signal?.throwIfAborted();
    bytes = Buffer.concat(parts, total);
  }

  try {
    const text = utf8Fatal.decode(bytes);
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    throw new SourceIdentityError(`Invalid text encoding in ${name}.`);
  }
}

/**
 * Parse a reviewed UTF-8 JSON array of flat objects entirely in memory, validate every observed key
 * against `allowedKeys` and `ignoredKeys` before yielding any row, and yield objects containing only
 * `allowedKeys`. Hard-excluded keys never leave the reader and raw values never appear in errors.
 */
export async function* jsonRows(
  input: JsonRowsInput,
  options: JsonRowsOptions,
): AsyncGenerator<Record<string, string>> {
  const { allowedKeys, ignoredKeys, expectedSignature, maxBytes, name, onSignature, signal } =
    options;
  const text = await readUtf8Text(input, name, maxBytes, signal);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // JSON parse errors can embed source fragments; preserve neither message nor cause.
    throw new SourceIdentityError(`Could not decode reviewed JSON rows for ${name}.`);
  }

  if (!Array.isArray(parsed)) {
    throw new SourceIdentityError(`Expected top-level JSON array for ${name}.`);
  }

  const observedKeys = new Set<string>();
  for (let i = 0; i < parsed.length; i++) {
    signal?.throwIfAborted();
    const element: unknown = parsed[i];
    if (!isPlainRecord(element)) {
      throw new SourceIdentityError(`Expected plain JSON object row in ${name}.`);
    }
    for (const key of Object.keys(element)) {
      if (allowedKeys.has(key)) {
        if (typeof element[key] !== 'string') {
          throw new SourceIdentityError(`Unexpected JSON value type in ${name}.`);
        }
        observedKeys.add(key);
      } else if (ignoredKeys?.has(key)) {
        observedKeys.add(key);
      } else {
        throw new SourceIdentityError(`Unexpected JSON key in ${name}.`);
      }
    }
  }

  const sortedObserved = [...observedKeys].sort();
  const signature = jsonLayoutSignature(sortedObserved);
  if (expectedSignature !== undefined && signature !== expectedSignature) {
    throw new SourceIdentityError(`JSON layout changed for ${name}.`);
  }
  onSignature?.(signature, sortedObserved);

  for (let i = 0; i < parsed.length; i++) {
    signal?.throwIfAborted();
    const element = parsed[i] as Record<string, unknown>;
    const projected: Record<string, string> = Object.create(null);
    for (const key of Object.keys(element)) {
      if (allowedKeys.has(key)) {
        projected[key] = element[key] as string;
      }
    }
    // Release raw object immediately so excluded fields are not retained across iteration.
    parsed[i] = null;
    yield projected;
  }
}
