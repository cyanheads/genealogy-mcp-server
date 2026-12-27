/** @fileoverview Federated discovery with separate profile and documentary results. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  birthYearSources,
  discover,
  perSourceDefault,
  perSourceMaximum,
} from '../../../services/genealogy/discovery.js';
import {
  blankAsUnset,
  formatData,
  optionalText,
  pageLimit,
  readOnly,
  year,
} from '../../../services/genealogy/tool-fields.js';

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
    'Find candidate matches across WikiTree, Open Archives, and record indexes from the US, Canada, Australia, Sweden, Belgium, Spain and the slave trade with at least one given name or surname. Returns up to limit matches per eligible source. To continue a source, pass its applied_filters with next_offset as offset to genealogy_search_profiles for WikiTree or genealogy_search_records for a record index. Matches across sources can refer to different people.',
  annotations: readOnly,
  errors: [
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
      when: 'birth_year is later than death_year.',
      recovery: 'Set birth_year to a year no later than death_year.',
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
    limit: pageLimit(perSourceDefault).describe(
      `Matches per source. Defaults to ${perSourceDefault} and is capped at ${perSourceMaximum}.`,
    ),
  }),
  output: z.object({
    query: z
      .record(z.string(), z.unknown())
      .describe('Search terms supplied by the caller, with the default limit applied.'),
    profiles: outcome,
    records: z.array(outcome).describe('One separate outcome per record index.'),
    has_more: z
      .boolean()
      .describe('Whether any source has more matches to read from its next_offset.'),
    notices: z.array(z.string()).optional().describe('Request notices, such as a capped limit.'),
  }),
  handler: (input, ctx) => discover(input, ctx.signal),
  format: formatData,
});
