/** @fileoverview Federated discovery with separate profile and documentary results. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  birthYearSources,
  discover,
  perSourceDefault,
  perSourceMaximum,
} from '../../../services/genealogy/discovery.js';
import { recordGroups } from '../../../services/genealogy/records.js';
import { profileSource, recordSources } from '../../../services/genealogy/search-records.js';
import {
  blankAsUnset,
  formatData,
  optionalText,
  pageLimit,
  readOnly,
  year,
} from '../../../services/genealogy/tool-fields.js';

const discoverySourceIds = [profileSource.id, ...recordSources.map((s) => s.id)];

const outcome = z
  .object({
    source: z.string().describe('Attributable provider.'),
    status: z
      .enum(['ok', 'unavailable', 'skipped'])
      .describe('Coverage or availability of the search.'),
    reason: z.string().optional().describe('Reason for an unavailable or skipped source.'),
    rows: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe('Visible source-native matches.'),
    total: z.number().int().optional().describe('Visible match count when the source supplies it.'),
    as_of: z.string().optional().describe('Snapshot publication date.'),
    has_more: z.boolean().optional().describe('Further matches can be read by source search.'),
    next_offset: z
      .number()
      .int()
      .optional()
      .describe("Pass as offset, with applied_filters, to this source's search tool to continue."),
    applied_filters: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Effective source query.'),
    notices: z
      .array(z.string())
      .optional()
      .describe('Source-specific notices and applicable coverage.'),
  })
  .describe('One attributed provider outcome.');
export const findPersonTool = tool('genealogy_find_person', {
  title: 'Find Person Across Sources',
  description:
    'Find candidate matches for a person in one call across WikiTree, Open Archives, and eligible indexes of births, marriages, deaths, burials, probate, census, migration, court, military, and archival records. Takes at least one given name or surname. Narrow with country, kinds, sources, or explicit event years (year_from/year_to); genealogy_list_reference with topic=sources lists every source ID, group, country, and year span. Returns up to limit matches per eligible source. To continue a source, pass its applied_filters with next_offset as offset to genealogy_search_profiles for WikiTree or genealogy_search_records for a record index. Matches across sources can refer to different people.',
  annotations: readOnly,
  errors: [
    {
      reason: 'empty_term',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A supplied name or place contains no letter or digit.',
      recovery: 'Include at least one letter or digit in each name or place, or omit the field.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'name_required',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'Neither first_name nor last_name is supplied.',
      recovery: 'Provide at least first_name or last_name and retry.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'reversed_years',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'birth_year is later than death_year, or year_from is later than year_to.',
      recovery: 'Set the start year to a year no later than the end year.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'conflicting_filters',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'sources names a source excluded by country or kinds (including wikitree with kinds).',
      recovery:
        'Remove conflicting sources, kinds, or country filters, or check genealogy_list_reference with topic=sources.',
      retryable: false,
      thrownBy: 'service',
    },
  ],
  input: z.object({
    first_name: optionalText.describe('Given name.'),
    last_name: optionalText.describe('Family name.'),
    birth_year: year.describe(
      `Approximate birth year. Birth indexes search within two years. Death, burial, probate and estate indexes start two years earlier when death_year is omitted, and indexes with birth years (${birthYearSources.join(', ')}) also filter birth year within two years. Open Archives and arrival, service and court records start two years earlier. Marriage and divorce indexes start 12 years after the earliest plausible birth year (birth_year minus 2), or at a later verified coverage start.`,
    ),
    death_year: year.describe(
      'Approximate death year. Death and burial indexes search within two years. Probate and estate indexes start two years earlier and stay open afterwards. Birth indexes search through two years later when birth_year is omitted. Open Archives and arrival, service and court records search through two years later.',
    ),
    year_from: year.describe(
      'Earliest event year, inclusive. Replaces event years derived from birth_year or death_year on record sources while keeping birth_year filtering on birth-year-capable indexes; WikiTree ignores event years.',
    ),
    year_to: year.describe(
      'Latest event year, inclusive. Replaces event years derived from birth_year or death_year on record sources while keeping birth_year filtering on birth-year-capable indexes; WikiTree ignores event years.',
    ),
    place: optionalText.describe(
      'Birthplace on WikiTree, event place on supporting record sources. Trailing state, province or country names are accepted, and New York City searches all five boroughs. Set country as well to skip sources elsewhere. Open Archives matches place names as spelled and capitalized by the holding archive.',
    ),
    country: blankAsUnset(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z]{2}$/u)
        .optional(),
    ).describe('Two-letter country code for record coverage, such as US or NL.'),
    kinds: z
      .array(z.enum(recordGroups))
      .min(1)
      .optional()
      .describe(
        'Restrict search to these record groups: birth, marriage (includes divorces), death (includes burials and inquests), probate (includes wills), census (population schedules), migration (arrivals, departures, naturalizations), court (trials, prison, convict), military, or other (multi-kind archives such as openarchieven and ct_library_index, plus seafarer, hospital, orphanage, ward, teacher, land, tax, directory, petition, emancipation, and slavery indexes; see topic=sources for each source’s group). Skips WikiTree and omits unselected sources. Use genealogy_match_records to filter events within Open Archives.',
      ),
    sources: z
      .array(z.enum(discoverySourceIds))
      .min(1)
      .optional()
      .describe(
        'Restrict search to these source IDs (wikitree or any record source from genealogy_list_reference topic=sources). Omits unselected sources.',
      ),
    limit: pageLimit(perSourceDefault).describe(
      `Matches per source. Defaults to ${perSourceDefault}; capped at ${perSourceMaximum} across all sources, or up to 100 divided across selected sources when kinds or sources is set.`,
    ),
  }),
  output: z.object({
    query: z
      .record(z.string(), z.unknown())
      .describe('Search terms supplied by the caller, with the default limit applied.'),
    profiles: outcome,
    records: z
      .array(outcome)
      .describe(
        'One outcome per selected record index within the requested country. Notices count indexes outside it.',
      ),
    has_more: z
      .boolean()
      .describe('Whether any source has more matches to read from its next_offset.'),
    notices: z.array(z.string()).optional().describe('Request notices, such as a capped limit.'),
  }),
  handler: (input, ctx) => discover(input, ctx.signal),
  format: formatData,
});
