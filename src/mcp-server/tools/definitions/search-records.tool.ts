/** @fileoverview Search a single archival or government index. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { recordPageSchema } from '../../../services/genealogy/records.js';
import { recordSources, searchRecords } from '../../../services/genealogy/search-records.js';
import {
  blankAsUnset,
  formatData,
  limit,
  offset,
  optionalText,
  readOnly,
  year,
} from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';

const birthYearSources = recordSources
  .filter((s) => s.filters.includes('birth_year_from'))
  .map((s) => s.id)
  .join(', ');

export const searchRecordsTool = tool('genealogy_search_records', {
  title: 'Search Documentary Records',
  description:
    'Search one source for documentary records by person and event year. Use genealogy_list_reference with topic=sources (and filter set to the source ID) to check a source’s filters, places, and years. Use next_offset to continue, or pass a record_id from openarchieven, se_births, se_marriages, se_medelstad_court or se_vastra_harad_court to genealogy_get_record.',
  annotations: readOnly,
  input: z.object({
    source: z
      .enum(recordSources.map((s) => s.id))
      .describe('Record source from genealogy_list_reference.'),
    first_name: optionalText.describe(
      'Given name of a person in the record. On fr_insee_deaths, tokens can match part of a multi-name field.',
    ),
    last_name: optionalText.describe('Surname of a person in the record.'),
    certificate_number: optionalText.describe(
      'NYC vital certificate number as printed in the index. Without a name, supply a place and the same year in both year fields.',
    ),
    soundex: optionalText.describe(
      'Published NYC vital index Soundex code, such as K400. Marriage parties can share a code even when their surnames differ. Use with a name or a scoped certificate lookup.',
    ),
    year_from: year.describe('Earliest event year, inclusive.'),
    year_to: year.describe('Latest event year, inclusive.'),
    birth_year_from: year.describe(
      `Earliest birth year, inclusive, supported on ${birthYearSources}. Requires a recorded birth year or an overlapping estimate from age.`,
    ),
    birth_year_to: year.describe(
      `Latest birth year, inclusive, supported on ${birthYearSources}. Requires a recorded birth year or an overlapping estimate from age.`,
    ),
    place: optionalText.describe(
      'Place, matched against what the source records: an event town on most, a cemetery on the city burial registers, a home or birth parish on Swedish registers, a residence on vic_probate and nsw_estates. genealogy_list_reference with topic=sources says which, in place_filter or the description. Trailing state, province or country names are accepted. VA gravesites also takes a state alone, and New York City searches all five boroughs. se_births and se_marriages need å, ä and ö, Belgian sources the French spelling, and Open Archives the holding archive’s spelling and capitalization. For fr_insee_deaths use a city, department:75 or country:France.',
    ),
    ship: optionalText.describe(
      'Ship name, on the arrival, seafarer, convict and slave ship sources whose filters include it.',
    ),
    voyage_id: optionalText.describe(
      'SlaveVoyages voyage number, on african_names. Lists everyone recorded from that voyage and needs no name.',
    ),
    manifest_id: optionalText.describe(
      'Ship manifest identifier, on passenger arrival sources whose filters include it. Lists passengers without requiring a name. Some us_irish_famine_arrivals identifiers cover two voyages. Compare the arrival dates or narrow by year or ship.',
    ),
    query: optionalText.describe('Open Archives name expression, in place of separate names.'),
    archive_code: optionalText.describe('Case-insensitive Open Archives holding archive code.'),
    source_type: optionalText.describe('Open Archives source type in Dutch or English.'),
    relation_type: optionalText.describe(
      'Role of the named person. On Open Archives, an exact Dutch role or a known English alias from genealogy_list_reference with topic=relation_types. On se_births, child (the default), father or mother.',
    ),
    event_place: optionalText.describe(
      'Open Archives event place, an alternative to place. Matches the exact place spelling and capitalization recorded by the holding archive.',
    ),
    birth_place: optionalText.describe(
      'Birthplace. On fr_insee_deaths use a city, department:75 or country:France. Open Archives matches the holding archive’s exact spelling and capitalization. On santa_clara_inquests and be_namur_burials use whole words of a town, state or country.',
    ),
    country: optionalText.describe('Open Archives country code.'),
    sort: blankAsUnset(
      z
        .number()
        .int()
        .min(-6)
        .max(6)
        .refine((v) => v !== 0)
        .optional(),
    ).describe('Open Archives order: signed 1–6 for name, role, event, date, place or source.'),
    limit,
    offset,
  }),
  output: recordPageSchema,
  errors: [
    {
      reason: 'name_required',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'No name, Open Archives query, voyage_id, manifest_id, or NYC certificate number is supplied.',
      recovery:
        'Provide first_name or last_name, an Open Archives query, a voyage_id or manifest_id where supported, or an NYC certificate_number with borough and single year.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'conflicting_filters',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'query is paired with name fields, place with event_place, or years in both query and year fields.',
      recovery:
        'Use either query or separate name fields, either place or event_place, and put years in one place.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'reversed_years',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'year_from is later than year_to, or birth_year_from is later than birth_year_to.',
      recovery: 'Set the start year to a year no later than the end year.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'empty_term',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A name, ship or place filter contains no letter or digit.',
      recovery:
        'Include a letter or digit in each name or place. Use query for Open Archives operators.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'unsupported_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A filter is unavailable for the selected source.',
      recovery:
        'Read genealogy_list_reference with topic=sources and filter set to the source ID, then remove unsupported filters.',
      thrownBy: 'service',
    },
    {
      reason: 'years_outside_coverage',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The requested years fall wholly outside the verified event years for the selected index.',
      recovery:
        'Choose years that overlap the verified bounds in this error or select another record source.',
      thrownBy: 'service',
    },
    {
      reason: 'years_outside_privacy',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The requested years are later than the latest visible event year.',
      recovery: 'Choose an earlier year within the visible coverage in this error.',
      thrownBy: 'service',
    },
    {
      reason: 'unsupported_place',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A NYC borough or county is unknown or the matchID place syntax is invalid.',
      recovery:
        'Use the place format in this error or check genealogy_list_reference with topic=sources and filter set to the source ID.',
      thrownBy: 'service',
    },
    {
      reason: 'certificate_scope_required',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A NYC vital certificate number is supplied without a name, borough and single year.',
      recovery: 'Add a name or supply place and set year_from and year_to to the same year.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_reference_value',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'An archive or label is unknown or ambiguous.',
      recovery: 'Read the matching genealogy_list_reference topic and copy its exact value.',
      thrownBy: 'service',
    },
    {
      reason: 'page_out_of_range',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'An Open Archives page starts past offset 10000 or a matchID page starts at offset 10000 or later.',
      recovery: 'Narrow by year or archive and restart at offset zero.',
      thrownBy: 'service',
    },
    {
      reason: 'mirror_disabled',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The selected source requires the disabled local mirror.',
      recovery: 'Select an available live source from genealogy_list_reference.',
      thrownBy: 'service',
    },
    {
      reason: 'mirror_not_ready',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'A complete compatible snapshot is unavailable.',
      recovery:
        'Initialize a compatible mirror or check genealogy_list_reference with topic=sources and filter set to the source ID.',
      thrownBy: 'service',
    },
    {
      reason: 'retry_deadline_exceeded',
      code: JsonRpcErrorCode.Timeout,
      when: 'The record source did not answer within the upstream retry deadline.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'The record search reached its 48-second overall deadline before completing.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'mirror_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'The local mirror query timed out before returning rows.',
      recovery: 'Narrow the name or year range and retry.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The record source returned a transient server error or network failure.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'The record source rate-limited requests.',
      recovery: rateLimitedHint,
      retryable: true,
      thrownBy: 'service',
    },
  ],
  handler: (input, ctx) => searchRecords(input, ctx.signal),
  format: formatData,
});
