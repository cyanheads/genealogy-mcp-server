/**
 * @fileoverview Paced reads of the Swedish National Archives search API and its register entries.
 * @module services/riksarkivet/client
 */
import { z } from '@cyanheads/mcp-ts-core';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { requestJson } from '../genealogy/upstream.js';

const host = 'data.riksarkivet.se';
const pacer = createPacer({ name: host, maxConcurrent: 3, minStartGapMs: 100, maxQueueDepth: 100 });

/** The most rows the API returns at once. */
export const maximumRows = 1000;

const itemSchema = z.object({
  id: z.string(),
  metadata: z.record(z.string(), z.string()),
  _links: z.object({ image: z.array(z.string()).optional() }),
});
export type RegisterItem = z.infer<typeof itemSchema>;

const replySchema = z.object({
  totalHits: z.number().int().nonnegative(),
  items: z.array(itemSchema),
});

/** Every named filter must match, and every word within it. */
export async function searchRegister(
  register: 'birthrecords' | 'marriagerecords',
  filters: Record<string, string | number | undefined>,
  { limit, offset }: { limit: number; offset: number },
  signal: AbortSignal,
) {
  const url = new URL(`https://${host}/api/records/${register}`);
  for (const [name, value] of Object.entries({ ...filters, limit, offset, sort: 'date' }))
    if (value !== undefined) url.searchParams.set(name, String(value));
  return replySchema.parse(await requestJson(url, pacer, signal, host));
}

const entrySchema = z.record(z.string(), z.string());

/** One full register entry. An unknown ID rejects with NotFound. */
export async function readRegisterEntry(id: string, signal: AbortSignal) {
  return entrySchema.parse(await requestJson(new URL(registerUrl(id)), pacer, signal, host));
}

export const registerUrl = (id: string) => `https://${host}/register/${id}`;

/** The public viewer page of a digitized volume, from the address of its IIIF manifest. */
export function volumeUrl(manifest: string | undefined) {
  const volume = /\/arkis!([A-Za-z0-9_]+)\/manifest$/u.exec(manifest ?? '')?.[1];
  return volume && `https://sok.riksarkivet.se/bildvisning/${volume}`;
}
