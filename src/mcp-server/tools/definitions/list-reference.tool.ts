/** @fileoverview Source coverage, syntax and decoding guidance for the genealogy tools. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '../../../config/server-config.js';
import {
  profileSource,
  recordLimit,
  recordSources,
  recordYearCoverage,
} from '../../../services/genealogy/search-records.js';
import { formatData, readOnly } from '../../../services/genealogy/tool-fields.js';
import { mirrorStatus } from '../../../services/mirror/mirror-service.js';
import { archiveReference, relations } from '../../../services/open-archives/reference.js';

const topics = [
  'sources',
  'identifiers',
  'privacy_levels',
  'dates',
  'archives',
  'source_types',
  'relation_types',
  'search_syntax',
  'limits',
] as const;
export const listReferenceTool = tool('genealogy_list_reference', {
  title: 'Look Up Genealogy Reference',
  description:
    'Look up source coverage and availability, valid identifiers, date and privacy conventions, archive codes, filter vocabularies, query syntax or page limits.',
  annotations: readOnly,
  input: z.object({
    topic: z
      .enum(topics)
      .describe(
        'Use sources for coverage, supported filters and availability, limits for pagination, or another topic for its accepted values and conventions.',
      ),
  }),
  output: z.object({
    source: z.string().describe('Source of the reference data.'),
    topic: z.enum(topics).describe('Requested reference topic.'),
    data: z
      .array(z.record(z.string(), z.unknown()))
      .describe('Reference entries, source descriptors or documented examples.'),
    as_of: z.string().optional().describe('Last successful reference retrieval time.'),
    notices: z.array(z.string()).optional().describe('Coverage and cached data notices.'),
  }),
  async handler({ topic }, ctx) {
    if (topic === 'archives' || topic === 'source_types') {
      const r = await archiveReference(topic, ctx.signal);
      return {
        source: 'openarchieven',
        topic,
        data: r.entries.map((e) =>
          topic === 'archives'
            ? { code: e.value, name: e.name, isil: e.isil, homepage: e.homepage }
            : { value: e.value, label_en: e.label_en, count: e.count },
        ),
        as_of: r.as_of,
        notices: r.stale
          ? ['Using the last successful response while Open Archives is unavailable.']
          : [],
      };
    }
    if (topic === 'relation_types')
      return {
        source: 'openarchieven',
        topic,
        data: relations,
        notices: [
          'These Dutch roles have known aliases. Other Dutch roles can be searched using their exact spelling and capitalization.',
        ],
      };
    if (topic === 'sources')
      return {
        source: 'genealogy',
        topic,
        data: [profileSource, ...recordSources].map((s) => {
          const status = s.access === 'mirror' ? mirrorStatus(s.id) : undefined;
          return {
            ...s,
            ...recordYearCoverage(s),
            ready: s.access === 'mirror' ? Boolean(status) : undefined,
            loaded_rows: status?.total,
            as_of: status?.as_of ?? s.as_of,
          };
        }),
        notices: [
          'WikiTree covers a worldwide shared tree. Documentary records cover participating archives and selected US indexes. A missing match cannot exclude a record elsewhere.',
          'year_from and year_to summarize catalogue coverage, with published_year_to retaining the original end when privacy lowers year_to. searchable_year_from and searchable_year_to identify verified indexed event-year bounds where available. privacy_year_to is the policy cutoff.',
        ],
      };
    const config = getServerConfig();
    switch (topic) {
      case 'identifiers':
        return {
          source: 'genealogy',
          topic,
          data: [
            {
              source: 'wikitree',
              identifiers:
                'WikiTree page name (Exampleton-123), numeric profile ID, or canonical WikiTree profile URL.',
            },
            {
              source: 'openarchieven',
              identifiers:
                'Copy archive_code:identifier or the Open Archives record URL from a search row. Archive codes are case-insensitive. Record URLs can include a /nl, /en, /de or /fr suffix. For transcriptions, copy the opaque page ID.',
            },
            {
              source: 'indexes',
              identifiers:
                'Index rows contain the full available record. Use the collection link and its published reference.',
            },
          ],
        };
      case 'privacy_levels':
        return {
          source: 'wikitree',
          topic,
          data: [
            { code: 10, meaning: 'Unlisted' },
            { code: 20, meaning: 'Private' },
            { code: 30, meaning: 'Private with public biography' },
            { code: 35, meaning: 'Private with public family tree' },
            { code: 40, meaning: 'Private with public biography and family tree' },
            { code: 50, meaning: 'Public' },
            { code: 60, meaning: 'Open' },
            {
              withhold_living: config.withholdLiving,
              meaning:
                'Anonymous provider visibility still applies. The protected policy withholds living people and uncertain identities on WikiTree and newer marriage, birth or divorce index entries.',
            },
          ],
        };
      case 'dates':
        return {
          source: 'genealogy',
          topic,
          data: [
            {
              format: 'YYYY-MM-DD',
              meaning:
                'Full calendar date when supplied. Partial source dates preserve their known components.',
            },
            { format: '1853-00-00', meaning: 'WikiTree year known, month and day unknown.' },
            { format: '0000-00-00', meaning: 'Unset date.' },
            {
              format: 'event years',
              meaning:
                'Year filters on records address the documented event. Transcription year limits filter the inventory span.',
            },
          ],
        };
      case 'search_syntax':
        return {
          source: 'genealogy',
          topic,
          data: [
            {
              source: 'openarchieven',
              records:
                'A & B pairs people on one record. * matches several characters, ? one, ~name phonetic, $ records with a scan. Use a year or year range for event dates.',
            },
            {
              source: 'openarchieven',
              transcriptions:
                'Quote a phrase, use * and ? as wildcards, or supply words that must all occur.',
            },
            {
              source: 'socrata',
              names:
                'Case-insensitive name matching. Match the full surname and the given name exactly or at the start of the given-name field followed by a space. Stored name fields are trimmed for matching, with NYC surnames used as published. A marriage or divorce matches both fields on one party.',
            },
            {
              source: 'mirror',
              names:
                'Case- and accent-insensitive whole-word name search within the same party. Place filters apply only where indexed.',
            },
          ],
        };
      case 'limits':
        return {
          source: 'genealogy',
          topic,
          data: [
            { tool: 'genealogy_find_person', per_source: 10 },
            { tool: 'genealogy_search_profiles', default: 10, maximum: 100 },
            { tool: 'genealogy_get_profiles', batch: 100, categories: 10 },
            {
              tool: 'genealogy_get_relatives',
              default: 25,
              maximum: 1000,
              ancestor_generations: 25,
              descendant_generations: 10,
            },
            { tool: 'genealogy_search_transcriptions', maximum: 100, result_window: 10000 },
            ...recordSources.map((s) => ({
              tool: 'genealogy_search_records',
              source: s.id,
              maximum: recordLimit(s),
            })),
          ],
        };
    }
  },
  format: formatData,
});
