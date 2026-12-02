/** @fileoverview Search a single archival or government index. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { recordPageSchema } from '../../../services/genealogy/records.js';
import { recordSources, searchRecords } from '../../../services/genealogy/search-records.js';
import {
  formatData,
  limit,
  offset,
  optionalText,
  readOnly,
  year,
} from '../../../services/genealogy/tool-fields.js';
export const searchRecordsTool = tool('genealogy_search_records', {
  description:
    'Search one source for documentary records by person and event year. Use genealogy_list_reference with topic=sources to choose an archive or vital, veteran, or burial index and check its filters. Use next_offset to continue or pass an Open Archives record ID to genealogy_get_record.',
  annotations: readOnly,
  input: z.object({
    source: z
      .enum(recordSources.map((s) => s.id))
      .describe('Record source from genealogy_list_reference.'),
    first_name: optionalText.describe('Given name of a person in the record.'),
    last_name: optionalText.describe('Surname of a person in the record.'),
    year_from: year.describe('Earliest event year, inclusive.'),
    year_to: year.describe('Latest event year, inclusive.'),
    place: optionalText.describe(
      'Source-specific event place. See reference for applicable place fields.',
    ),
    query: optionalText.describe('Open Archives name expression, in place of separate names.'),
    archive_code: optionalText.describe('Open Archives holding archive.'),
    source_type: optionalText.describe('Open Archives source type in Dutch or English.'),
    relation_type: optionalText.describe('Open Archives role in Dutch or English.'),
    event_place: optionalText.describe('Open Archives event place, an alternative to place.'),
    birth_place: optionalText.describe('Open Archives birthplace.'),
    country: optionalText.describe('Open Archives country code.'),
    sort: z
      .number()
      .int()
      .min(-6)
      .max(6)
      .refine((v) => v !== 0)
      .optional()
      .describe('Open Archives order: signed 1–6 for name, role, event, date, place or source.'),
    limit,
    offset,
  }),
  output: recordPageSchema,
  errors: [
    {
      reason: 'unsupported_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A filter is unavailable for the selected source.',
      recovery: 'Read genealogy_list_reference with topic=sources and remove unsupported filters.',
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
      when: 'An Open Archives page starts beyond its accessible window.',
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
        'Initialize a compatible mirror or use genealogy_list_reference with topic=sources to choose an available source.',
      thrownBy: 'service',
    },
  ],
  handler: (input, ctx) => searchRecords(input, ctx.signal),
  format: formatData,
});
