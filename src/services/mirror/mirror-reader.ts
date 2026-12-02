/** @fileoverview Limit isolated published-mirror queries and reap each subprocess before unpinning. */
import { spawn } from 'node:child_process';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { databaseError, timeout } from '@cyanheads/mcp-ts-core/errors';
import { z } from 'zod';
import type { MirrorQuery } from './mirror-query-worker.js';

const maxReaders = 2;
const extension = extname(fileURLToPath(import.meta.url));
const workerPath = fileURLToPath(new URL(`./mirror-query-worker${extension}`, import.meta.url));
const resultSchema = z.object({
  total: z.number().int().nonnegative(),
  rows: z.array(
    z.object({
      body: z.string(),
      file_index: z.number().int(),
      duplicate_file_index: z.number().int().nullable(),
    }),
  ),
});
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

/** Run the SQL off the serving thread; even aborted children are reaped before returning. */
export async function readMirrorRows(input: MirrorQuery, signal: AbortSignal) {
  signal.throwIfAborted();
  const child = spawn(process.execPath, [workerPath], {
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
  child.stdin.end(JSON.stringify(input));
  const code = await closed;
  if (signal.aborted && signal.reason?.name === 'TimeoutError') {
    throw timeout('The local mirror query timed out. Narrow the name or year range and retry.');
  }
  signal.throwIfAborted();
  if (code !== 0) {
    throw databaseError('Could not query the published mirror store.', {
      recovery: { hint: 'Try again later or ask the operator to verify the mirror.' },
    });
  }
  return resultSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}
