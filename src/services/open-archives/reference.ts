/** @fileoverview Verified archive and source vocabularies with last-good reference data during outages. */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidParams, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { archiveJson, publicUrl } from './client.js';

const relationPairs = [
  ['Begravene', 'Buried'],
  ['Bruid', 'Bride'],
  ['Bruidegom', 'Groom'],
  ['Dopeling', 'Baptized'],
  ['Echtgenote', 'Wife'],
  ['Eerdere vrouw', 'Previous wife'],
  ['Genoemd', 'Mentioned'],
  ['Geregistreerde', 'Registered'],
  ['Getuige', 'Witness'],
  ['Kind', 'Child'],
  ['Militair', 'Military'],
  ['Moeder', 'Mother'],
  ['Overledene', 'Deceased'],
  ['Partner', 'Partner'],
  ['Passagier', 'Passagier'],
  ['Reiziger', 'Travelers'],
  ['Relatie', 'Relation'],
  ['Tewerkgestelde', 'Tewerkgestelde'],
  ['Vader', 'Father'],
] as const;
export const relations = relationPairs.map(([value, label_en]) => ({ value, label_en }));
export const relationLabels = new Map<string, string>(relationPairs);

/** Translated event types from the Open Archives Stats/Event types catalog. */
export const eventLabels = new Map([
  ['Aanstelling', 'Appointment'],
  ['Begraafinschrijving', 'Burial enrollment'],
  ['Begraven', 'Burial'],
  ['Bidprentje', 'Deceased'],
  ['Doop', 'Baptism'],
  ['Echtscheiding', 'Divorce'],
  ['Emigratie', 'Emigration'],
  ['Geboorte', 'Birth'],
  ['Gezinskaarten', 'Family card'],
  ['Handtekening', 'Signature'],
  ['Huwelijk', 'Marriage'],
  ['Inschrijving', 'Enrollment'],
  ['Kadastrale registratie', 'Land registration'],
  ['Kamer van koophandel inschrijving', 'Chamber of Commerce registration'],
  ['Loting', 'Draw'],
  ['Memorie van successie', 'Death duties file'],
  ['Militieregisters', 'Military registers'],
  ['Onderscheiding', 'Decoration'],
  ['Ondertrouw', 'Notice of marriage'],
  ['Overlijden', 'Death'],
  ['Proces', 'Judicial process'],
  ['Proclamatie', 'Proclamation'],
  ['Rechterlijke akte', 'Registration'],
  ['Registratie', 'Registration'],
  ['Trouwen', 'Marriage'],
  ['Verkoop', 'Sale'],
  ['Vertrek', 'Departure'],
  ['bidprentje', 'Prayer card'],
  ['registratie militieregister', 'Militia register registration'],
]);

const archiveList = z.array(
  z.object({
    archive_code: z.string(),
    name: z.string(),
    isilcode: z.string().nullish(),
    homepage: z.string().nullish(),
  }),
);
const sourceList = z.array(
  z.object({
    sourcetype: z.string(),
    sourcetypeenglish: z.string().nullish(),
    count: z.coerce.number().int().nonnegative(),
  }),
);
type Entry = {
  value: string;
  label_en?: string | undefined;
  count?: number | undefined;
  name?: string | undefined;
  isil?: string | undefined;
  homepage?: string | undefined;
};
const cache = new Map<'archives' | 'source_types', { fetched: number; entries: Entry[] }>();
export async function archiveReference(topic: 'archives' | 'source_types', signal: AbortSignal) {
  const last = cache.get(topic);
  if (last && Date.now() - last.fetched < 86_400_000)
    return { entries: last.entries, as_of: new Date(last.fetched).toISOString(), stale: false };
  try {
    const entries: Entry[] =
      topic === 'archives'
        ? archiveList.parse(await archiveJson('stats/archives', {}, signal)).map((x) => ({
            value: x.archive_code,
            name: x.name,
            isil: x.isilcode ?? undefined,
            homepage: publicUrl(x.homepage),
          }))
        : sourceList.parse(await archiveJson('stats/sources', {}, signal)).map((x) => ({
            value: x.sourcetype,
            label_en: x.sourcetypeenglish ?? undefined,
            count: x.count,
          }));
    const fetched = Date.now();
    cache.set(topic, { fetched, entries });
    return { entries, as_of: new Date(fetched).toISOString(), stale: false };
  } catch (e) {
    signal.throwIfAborted();
    if (
      last &&
      e instanceof McpError &&
      [
        JsonRpcErrorCode.ServiceUnavailable,
        JsonRpcErrorCode.RateLimited,
        JsonRpcErrorCode.Timeout,
      ].includes(e.code)
    )
      return { entries: last.entries, as_of: new Date(last.fetched).toISOString(), stale: true };
    throw e;
  }
}
/** Open Archives accepts exact Dutch roles beyond the aliases this server can translate. */
export function resolveLabel(
  term: string,
  entries: readonly Entry[],
  topic: 'source_types' | 'relation_types',
) {
  const match = term.toLocaleLowerCase('nl');
  const exact = entries.find((e) => e.value.toLocaleLowerCase('nl') === match);
  if (exact) return exact.value;
  const candidates = entries.filter((e) => e.label_en?.toLocaleLowerCase('nl') === match);
  if (candidates.length === 1 && candidates[0]) return candidates[0].value;
  if (candidates.length === 0 && topic === 'relation_types') return term;
  throw invalidParams(
    `Unknown or ambiguous label. Consult genealogy_list_reference with topic=${topic}.`,
    { reason: 'unknown_reference_value' },
  );
}
