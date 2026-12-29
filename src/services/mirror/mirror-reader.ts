/**
 * @fileoverview Limit isolated published-mirror queries and reap each subprocess before unpinning.
 * @module services/mirror/mirror-reader
 */
import { spawn } from 'node:child_process';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { databaseError, timeout } from '@cyanheads/mcp-ts-core/errors';
import { z } from 'zod';
import type { MirrorQuery, MirrorRecordResult, MirrorSearchResult } from './mirror-query-worker.js';

const maxReaders = 2;
const extension = extname(fileURLToPath(import.meta.url));
const workerPath = fileURLToPath(new URL(`./mirror-query-worker${extension}`, import.meta.url));
const resultSchema = z.object({
  undated: z.number().int().positive().optional(),
  total: z.number().int().nonnegative(),
  rows: z.array(
    z.object({
      body: z.string(),
      file_index: z.number().int(),
      duplicate_file_index: z.number().int().nullable(),
    }),
  ),
});
const recordResultSchema = z.discriminatedUnion('found', [
  z.object({ found: z.literal(true), body: z.string() }),
  z.object({ found: z.literal(false) }),
]);
const waiting = new Set<() => void>();
let activeReaders = 0;

/** Reserve capacity before pinning a snapshot, giving the next waiter a released slot. */
export async function reserveMirrorReader(signal: AbortSignal): Promise<Disposable> {
  signal.throwIfAborted();
  if (activeReaders < maxReaders) {
    activeReaders++;
  } else {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const abort = () => {
      waiting.delete(resolve);
      reject(signal.reason);
    };
    waiting.add(resolve);
    signal.addEventListener('abort', abort, { once: true });
    try {
      await promise;
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }
  return {
    [Symbol.dispose]() {
      const next = waiting.values().next().value;
      if (next) {
        waiting.delete(next);
        next();
      } else {
        activeReaders--;
      }
    },
  };
}

/** Run one SQLite query subprocess off the serving thread; even aborted children are reaped before returning. */
async function runMirrorWorker(
  payload: unknown,
  signal: AbortSignal,
  scriptPath = workerPath,
): Promise<unknown> {
  signal.throwIfAborted();
  const child = spawn(process.execPath, [scriptPath], {
    signal,
    killSignal: 'SIGKILL',
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const chunks: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
  // A failed or cancelled child may exit before it reads the submitted request.
  child.stdin.on('error', () => {});
  const closed = new Promise<number | null>((resolve) => {
    // With a spawn error, Node still emits close once the streams are gone.
    child.on('error', () => {});
    child.once('close', resolve);
  });
  child.stdin.end(JSON.stringify(payload));
  const code = await closed;
  if (
    signal.aborted &&
    signal.reason instanceof DOMException &&
    signal.reason.name === 'TimeoutError'
  ) {
    throw timeout(
      'The local mirror query timed out. Narrow the name or year range and retry.',
      {
        reason: 'mirror_timeout',
        retryable: true,
        recovery: { hint: 'Narrow the name or year range and retry.' },
      },
      { cause: signal.reason },
    );
  }
  signal.throwIfAborted();
  if (code !== 0) {
    throw databaseError('Could not query the published mirror store.', {
      recovery: { hint: 'Try again later or ask the operator to verify the mirror.' },
    });
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

/** Run a paginated FTS or custom-store search off the serving thread. */
export async function readMirrorRows(
  input: MirrorQuery,
  signal: AbortSignal,
  customWorkerPath?: string,
): Promise<MirrorSearchResult> {
  return resultSchema.parse(await runMirrorWorker(input, signal, customWorkerPath));
}

/** Read one full case record by primary key from a published store's `case_records` table. */
export async function readMirrorCaseRecord(
  dbPath: string,
  recordId: string,
  signal: AbortSignal,
): Promise<MirrorRecordResult> {
  return recordResultSchema.parse(
    await runMirrorWorker({ mode: 'record', dbPath, recordId }, signal),
  );
}
