/** @fileoverview Shared search, date and provenance contracts for archival and index records. */
import { z } from '@cyanheads/mcp-ts-core';

export const dateSchema = z
  .object({
    raw: z.string().describe('Date as recorded by the source.'),
    year: z.number().int().optional().describe('Known year.'),
    month: z.number().int().optional().describe('Known calendar month.'),
    day: z.number().int().optional().describe('Known day of month.'),
    status: z.string().optional().describe('Source qualification such as an approximate date.'),
  })
  .describe('Source date with its available precision.');

export const recordSchema = z
  .object({
    record_type: z.string().describe('Kind of document or index entry.'),
    persons: z
      .array(
        z
          .object({
            name: z.string().describe('Recorded name.'),
            role: z.string().describe('Role in this record.'),
          })
          .describe('Person named in the indexed event.'),
      )
      .describe('People appearing in the record.'),
    event_date: dateSchema.optional().describe('Date of the indexed event.'),
    event_place: z.string().optional().describe('Place named by the source.'),
    details: z
      .record(z.string(), z.json())
      .describe('Source-specific citation, identifying fields and event metadata.'),
    url: z.string().optional().describe('Source record or index URL.'),
    record_id: z
      .string()
      .optional()
      .describe('Archival identifier accepted by genealogy_get_record.'),
  })
  .describe('One cited record. A match does not establish identity.');

export const recordPageSchema = z.object({
  source: z.string().describe('Record source identifier.'),
  total: z.number().int().nonnegative().describe('Number of matches under the applied filters.'),
  offset: z.number().int().describe('First requested upstream position.'),
  limit: z.number().int().describe('Effective page size.'),
  has_more: z.boolean().describe('Whether another accessible page follows.'),
  next_offset: z.number().int().optional().describe('Pass as offset to read the next page.'),
  as_of: z.string().optional().describe('Publication or update date of the source snapshot.'),
  records: z.array(recordSchema).describe('Matching records in source order.'),
  notices: z
    .array(z.string())
    .optional()
    .describe('Coverage, empty-match and pagination guidance.'),
});
export type RecordPage = z.infer<typeof recordPageSchema>;
export type GenealogyRecord = z.infer<typeof recordSchema>;
export type GenealogyDate = z.infer<typeof dateSchema>;

export type RecordQuery = {
  archive_code?: string | undefined;
  birth_place?: string | undefined;
  birth_year_from?: number | undefined;
  birth_year_to?: number | undefined;
  certificate_number?: string | undefined;
  country?: string | undefined;
  event_place?: string | undefined;
  first_name?: string | undefined;
  last_name?: string | undefined;
  limit: number;
  manifest_id?: string | undefined;
  offset: number;
  place?: string | undefined;
  query?: string | undefined;
  relation_type?: string | undefined;
  ship?: string | undefined;
  sort?: number | undefined;
  soundex?: string | undefined;
  source: string;
  source_type?: string | undefined;
  voyage_id?: string | undefined;
  year_from?: number | undefined;
  year_to?: number | undefined;
};

export interface SourceDescriptor {
  access: 'live' | 'mirror';
  as_of?: string | undefined;
  count_date?: string;
  country: string[];
  description: string;
  filters: string[];
  id: string;
  kind: string;
  metadata_url?: string;
  place_filter?: string;
  place_values?: string[];
  publisher: string;
  searchable_year_from?: number;
  searchable_year_to?: number;
  source_rows?: number;
  url: string;
  year_from?: number;
  year_to?: number;
}

/**
 * When a source's events fall in a person's life, which decides the event years genealogy_find_person
 * searches for an approximate birth or death year.
 *
 * - `birth`: the event is the birth.
 * - `death`: the event is the death or burial.
 * - `marriage`: the event is a marriage or divorce, from age 12 to death.
 * - `lifetime`: the event can fall anywhere in the person's life, such as an arrival or a court case.
 * - `estate`: the event follows the death by an unknown time, such as a grant of probate.
 */
type EventWindow = 'birth' | 'death' | 'marriage' | 'lifetime' | 'estate';

const windowByKind = new Map<string, EventWindow>([
  ['birth', 'birth'],
  ['death', 'death'],
  ['burial', 'death'],
  ['marriage', 'marriage'],
  ['divorce', 'marriage'],
]);

/** The event window of a vital record kind. Throws for a kind whose source must state its own. */
export function vitalWindow(kind: string): EventWindow {
  const window = windowByKind.get(kind);
  if (!window) throw new Error(`Record kind ${kind} needs an explicit event window.`);
  return window;
}

/**
 * Broad record categories used to filter `genealogy_find_person` and group `topic=sources`.
 * Distinct from `EventWindow` (which controls life-year clamping) and fine-grained `descriptor.kind`.
 */
export const recordGroups = [
  'birth',
  'marriage',
  'death',
  'probate',
  'census',
  'migration',
  'court',
  'military',
  'other',
] as const;
export type RecordGroup = (typeof recordGroups)[number];

const groupByKind = new Map<string, RecordGroup>([
  ['birth', 'birth'],
  ['marriage', 'marriage'],
  ['divorce', 'marriage'],
  ['death', 'death'],
  ['burial', 'death'],
  ['inquest', 'death'],
  ['probate', 'probate'],
  ['will', 'probate'],
]);

/** The discovery group of a vital or probate record kind. Throws for a kind whose source must state its own. */
export function vitalGroup(kind: string): RecordGroup {
  const group = groupByKind.get(kind);
  if (!group) throw new Error(`Record kind ${kind} needs an explicit record group.`);
  return group;
}

/**
 * Inclusive latest event year visible under the default historical privacy policy.
 * Marriages and divorces use an 85-year window (`year - 85`, 1942 in 2027);
 * births and all other protected records use 100 years (`year - 101`, 1926 in 2027).
 */
export function historicalCutoffYear(kind: string, now = new Date()): number {
  return now.getUTCFullYear() - (kind === 'marriage' || kind === 'divorce' ? 85 : 101);
}

/** One searchable source with the rules the shared search and discovery apply to it. */
export interface RecordSource {
  descriptor: SourceDescriptor;
  /** Broad discovery category used by `genealogy_find_person` `kinds` and `topic=sources`. */
  group: RecordGroup;
  /**
   * Set when recent event years are withheld under the historical privacy policy (100 years for
   * births and other protected sources; 85 years for marriages and divorces). The provider receives
   * the cutoff and also drops rows with no known year.
   */
  historical?: boolean | undefined;
  /**
   * Rows per page. A full page stays near 1 MB of `content[]` text, the larger MCP result surface: use
   * 1 MiB divided by the measured `content[]` bytes per row, rounded down to the hundred and never
   * above 2,000, or the upstream maximum when that is lower.
   */
  pageLimit: number;
  /**
   * Uppercase, unaccented names of places in `region` that the source also literally indexes as
   * place values (for example `['NEW YORK']` for New York City in a New York State death index).
   * Given alone, these still filter as a place and emit a notice explaining how to search the whole
   * region, whereas other region/country names (such as `NY` or `USA`) run unfiltered.
   */
  recordedPlaces?: readonly string[] | undefined;
  /**
   * Uppercase, unaccented names of the state, province, or city the source covers. A caller can append
   * them to a place (`Hartford, CT`). Given alone they mean the whole source, so no place filter runs.
   * The source's country is recognized without listing it.
   */
  region?: readonly string[] | undefined;
  /**
   * Set when too few rows carry a birth year for genealogy_find_person to filter on one. A caller can
   * still filter with birth_year_from and birth_year_to.
   */
  sparseBirthYears?: boolean | undefined;
  window: EventWindow;
}

/** A client that answers searches for one or more sources behind the same upstream. */
export interface RecordProvider {
  /** Publication or update date of a source, when the upstream states one cheaply. Never throws for an outage. */
  asOf?(sourceId: string, signal: AbortSignal): Promise<string | undefined>;
  /** How callers obtain identifiers from these sources, for genealogy_list_reference topic=identifiers. */
  identifiers?: string;
  /** Name-matching rules for genealogy_list_reference topic=search_syntax. */
  nameSyntax?: string;
  /** Provider name used in reference topics. */
  provider: string;
  /**
   * Search one of this provider's sources. Filters arrive validated against the source's descriptor,
   * `place` resolved and `limit` capped. `cutoff` is the latest visible event year of a historical source.
   */
  search(input: RecordQuery, signal: AbortSignal, cutoff: number | undefined): Promise<RecordPage>;
  sources: readonly RecordSource[];
}
