/** @fileoverview Shared streaming response helpers for mirror Range-resume tests. */

/** Stream one chunk and then fail mid-body with `err` to simulate a dropped download. */
export function failingStream(
  chunk: Uint8Array,
  err: Error = new TypeError('terminated'),
): ReadableStream<Uint8Array> {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(chunk);
        return;
      }
      controller.error(err);
    },
  });
}

/** Build an HTTP 206 Partial Content response for `payload.subarray(start, end)`. */
export function partialResponse(
  payload: Uint8Array,
  start: number,
  end: number = payload.length,
): Response {
  const slice = payload.subarray(start, end);
  return new Response(new Uint8Array(slice), {
    status: 206,
    headers: {
      'content-range': `bytes ${start}-${end - 1}/${payload.length}`,
      'content-length': String(slice.length),
    },
  });
}

/** Collect all byte chunks from an async iterable into a single `Buffer`. */
export async function collectBytes(chunks: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const out: Uint8Array[] = [];
  for await (const chunk of chunks) out.push(chunk);
  return Buffer.concat(out);
}
