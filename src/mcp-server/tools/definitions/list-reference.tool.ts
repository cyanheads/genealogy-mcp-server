/** @fileoverview Source coverage, syntax and decoding guidance for the genealogy tools. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../../config/server-config.js';
import { perSourceDefault, perSourceMaximum } from '../../../services/genealogy/discovery.js';
import {
  matchProfilesDefaultLimit,
  matchProfilesMaxLimit,
  matchProfilesMaxPersons,
} from '../../../services/genealogy/match-profiles.js';
import {
  matchRecordsDefaultLimit,
  matchRecordsMaxBirthYearReads,
  matchRecordsMaxDetailReads,
  matchRecordsMaxLimit,
  matchRecordsMaxSurnames,
} from '../../../services/genealogy/match-records.js';
import { recordProviders } from '../../../services/genealogy/record-providers.js';
import type { SourceDescriptor } from '../../../services/genealogy/records.js';
import {
  profileSource,
  recordAsOf,
  recordLimit,
  recordSource,
  recordSources,
  recordYearCoverage,
} from '../../../services/genealogy/search-records.js';
import { formatData, optionalText, readOnly } from '../../../services/genealogy/tool-fields.js';
import { rateLimitedHint, unavailableHint } from '../../../services/genealogy/upstream.js';
import { matchIdWindow } from '../../../services/matchid/matchid-provider.js';
import { mirrorStatus } from '../../../services/mirror/mirror-service.js';
import { archiveReference, relations } from '../../../services/open-archives/reference.js';
import {
  commonPageDefault,
  commonPageMaximum,
} from '../../../services/wikitree/find-common-ancestors.js';

/**
 * Case- and accent-folded text, so `belgie` finds `België` and `preussischer` `Preußischer`. Marks are
 * dropped before NFKD as well as after, which keeps the fold linear in the caller's text; the folded
 * result is identical either way.
 */
const folded = (text: string) =>
  text
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/ß/gu, 'ss');

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });

/** The sources of the country a filter names by code or English name, or else those whose text contains it. */
function matchingSources(sources: readonly SourceDescriptor[], filter: string) {
  const needle = folded(filter);
  const inCountry = sources.filter((s) =>
    s.country.some((code) => [code, countryNames.of(code) ?? ''].map(folded).includes(needle)),
  );
  if (inCountry.length) return inCountry;
  return sources.filter((s) =>
    [s.id, s.kind, s.publisher, s.description].some((text) => folded(text).includes(needle)),
  );
}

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
const filterableTopics = new Set<string>(['sources', 'archives', 'source_types']);

export const listReferenceTool = tool('genealogy_list_reference', {
  title: 'Look Up Genealogy Reference',
  description:
    'Look up source coverage and availability, valid identifiers, date and privacy conventions, archive codes, filter vocabularies, query syntax or page limits.',
  annotations: readOnly,
  input: z.object({
    topic: z
      .enum(topics)
      .describe(
        'Use sources for a coverage summary or add filter for full source details and supported filters, limits for pagination, or another topic for its accepted values and conventions.',
      ),
    filter: optionalText.describe(
      'Return full source details by matching text, ignoring case and accents, in source IDs, kinds, publishers, and descriptions (topic=sources, where a country code or name lists that country’s sources instead), archive codes and names (topic=archives), or source type values and English labels (topic=source_types). Other topics reject it.',
    ),
  }),
  output: z.object({
    source: z.string().describe('Source of the reference data.'),
    topic: z.enum(topics).describe('Requested reference topic.'),
    data: z
      .array(z.record(z.string(), z.unknown()))
      .describe('Reference entries, source descriptors or documented examples.'),
    as_of: z.string().optional().describe('Last successful reference retrieval time.'),
    notices: z
      .array(z.string())
      .optional()
      .describe('Coverage, cached data and empty-filter notices.'),
  }),
  errors: [
    {
      reason: 'unsupported_filter',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'filter is supplied with a topic other than sources, archives, or source_types.',
      recovery:
        'Use filter only with topic=sources, topic=archives, or topic=source_types, or omit it for this topic.',
    },
    {
      reason: 'retry_deadline_exceeded',
      code: JsonRpcErrorCode.Timeout,
      when: 'An upstream reference catalog did not answer within the retry deadline.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'An upstream reference catalog returned a transient server error or network failure.',
      recovery: unavailableHint,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'An upstream reference catalog rate-limited requests.',
      recovery: rateLimitedHint,
      retryable: true,
      thrownBy: 'service',
    },
  ],
  async handler({ topic, filter }, ctx) {
    if (filter !== undefined && !filterableTopics.has(topic))
      throw ctx.fail(
        'unsupported_filter',
        `filter applies to topic=sources, topic=archives, and topic=source_types, not topic=${topic}.`,
      );
    if (topic === 'archives' || topic === 'source_types') {
      const r = await archiveReference(topic, ctx.signal);
      const needle = filter === undefined ? undefined : folded(filter);
      const entries =
        needle === undefined
          ? r.entries
          : r.entries.filter((e) =>
              [e.value, topic === 'archives' ? e.name : e.label_en].some(
                (text) => text !== undefined && folded(text).includes(needle),
              ),
            );
      const [fields, noun] =
        topic === 'archives'
          ? ['archive code or name', 'archives']
          : ['source type value or English label', 'source types'];
      return {
        source: 'openarchieven',
        topic,
        data: entries.map((e) =>
          topic === 'archives'
            ? { code: e.value, name: e.name, isil: e.isil, homepage: e.homepage }
            : { value: e.value, label_en: e.label_en, count: e.count },
        ),
        as_of: r.as_of,
        notices: [
          ...(r.stale
            ? ['Using the last successful response while Open Archives is unavailable.']
            : []),
          ...(needle !== undefined && !entries.length
            ? [
                `No ${fields} contains the filter text. Omit filter to list all ${r.entries.length} ${noun}.`,
              ]
            : []),
        ],
      };
    }
    if (topic === 'relation_types')
      return {
        source: 'openarchieven',
        topic,
        data: relations,
        notices: [
          'These Dutch roles have known aliases. Other Dutch roles can be searched using their exact spelling and capitalization.',
          'The Swedish birth register (se_births) takes child, father or mother instead.',
        ],
      };
    if (topic === 'sources') {
      const allSources = [profileSource, ...recordSources];
      const matched = filter === undefined ? allSources : matchingSources(allSources, filter);
      const data = await Promise.all(
        matched.map(async (s) => {
          const status = s.access === 'mirror' ? mirrorStatus(s.id) : undefined;
          const coverage = recordYearCoverage(s);
          const group = s.id === profileSource.id ? {} : { group: recordSource(s.id).group };
          const availability = s.access === 'mirror' ? { ready: Boolean(status) } : {};
          if (filter === undefined)
            return {
              id: s.id,
              kind: s.kind,
              ...group,
              country: s.country,
              ...(coverage.year_from !== undefined && { year_from: coverage.year_from }),
              ...(coverage.year_to !== undefined && { year_to: coverage.year_to }),
              publisher: s.publisher,
              access: s.access,
              ...availability,
            };
          const liveAsOf =
            s.access === 'live'
              ? await recordAsOf(s.id, ctx.signal).catch(() => undefined)
              : undefined;
          return {
            ...s,
            ...group,
            ...coverage,
            ...availability,
            loaded_rows: status?.total,
            as_of: status?.as_of ?? liveAsOf ?? s.as_of,
          };
        }),
      );
      return {
        source: 'genealogy',
        topic,
        data,
        notices: [
          'WikiTree covers a worldwide shared tree. Documentary records cover participating archives and selected indexes from the countries listed. A missing match cannot exclude a record elsewhere.',
          filter === undefined
            ? 'Use filter with a source ID, country, kind or publisher for full details, supported filters and coverage bounds. The group field gives the kind to use in genealogy_find_person.'
            : 'year_from and year_to summarize catalogue coverage, with published_year_to retaining the original end when privacy lowers year_to. searchable_year_from and searchable_year_to identify verified indexed event-year bounds where available. privacy_year_to is the policy cutoff. group classifies each record source for genealogy_find_person kinds.',
          ...(filter !== undefined && !data.length
            ? [
                `No source matches the filter text. Omit filter to list all ${allSources.length} sources.`,
              ]
            : []),
        ],
      };
    }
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
                'Copy archive_code:identifier or the Open Archives record URL from a search row. Archive codes are case-insensitive. Older openarch.nl links, including show.php?archive=…&identifier=…, also work. Record URLs can include a /nl, /en, /de or /fr suffix. For transcriptions, copy the opaque page ID.',
            },
            ...recordProviders.flatMap(({ provider, identifiers }) =>
              identifiers ? [{ source: provider, identifiers }] : [],
            ),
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
                'Anonymous provider visibility still applies. The protected policy withholds living people and uncertain identities on WikiTree, marriages and divorces from the last 85 years, and births and other protected index entries (such as census lines, prisoners, wards, teachers and immigration) from the last 100 years. privacy_year_to in topic=sources gives each source’s latest visible year.',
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
              format: 'data_status',
              meaning:
                'WikiTree date and place qualifications: guess (uncertain/estimated), before, after, or certain. Summary rows include guess, before, and after; genealogy_get_profiles and marriages include every nonempty status.',
            },
            {
              format: 'parent_status',
              meaning:
                'WikiTree parent-link certainty on father_status, mother_status, and descent-line link_status: non_biological (5), uncertain (10), confident (20), confirmed_with_dna (30).',
            },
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
                "In query, A & B pairs people on one record and Jansen -Piet excludes Piet. A hyphen inside a name acts as a space. * matches several characters, ? one, ~name phonetic, $ records with a scan. Use a year or year range for event dates. Surnames distinguish apostrophes and spaces (try O'Brien, OBrien, and O Brien separately). Place filters match the exact spelling and capitalization recorded by the holding archive (for example, 's-Gravenhage rather than Den Haag).",
            },
            {
              source: 'openarchieven',
              transcriptions:
                'Quote a phrase, use * and ? as wildcards, or supply words that must all occur. Curly quotes are normalized, and hyphenated or punctuation-joined words are searched as phrases (search the joined spelling directly if printed without a separator). Send query="*" with archive_code, archive_number, and inventory_number to list every page of an inventory in page order.',
            },
            ...recordProviders.flatMap(({ provider, nameSyntax }) =>
              nameSyntax ? [{ source: provider, names: nameSyntax }] : [],
            ),
          ],
        };
      case 'limits':
        return {
          source: 'genealogy',
          topic,
          data: [
            {
              tool: 'genealogy_find_person',
              applies_to: 'each source',
              default: perSourceDefault,
              maximum: perSourceMaximum,
              filtered_maximum: 100,
              note: 'Default maximum is 10 per source; when kinds or sources is set, each active source scales up to floor(100 / active sources) (minimum 10, capped by each source’s own limit).',
            },
            { tool: 'genealogy_search_profiles', default: 10, maximum: 100 },
            { tool: 'genealogy_get_profiles', batch: 100, categories: 10, photos: 10 },
            {
              tool: 'genealogy_get_record',
              applies_to: 'persons and citation links',
              default: 100,
            },
            {
              tool: 'genealogy_get_relatives',
              default: 25,
              maximum: 1000,
              ancestor_generations: 25,
              descendant_generations: 10,
              family_generations: 1,
            },
            {
              tool: 'genealogy_find_common_ancestors',
              applies_to: 'common',
              default: commonPageDefault,
              maximum: commonPageMaximum,
            },
            {
              tool: 'genealogy_match_records',
              applies_to: 'matches',
              default: matchRecordsDefaultLimit,
              maximum: matchRecordsMaxLimit,
              max_surnames: matchRecordsMaxSurnames,
              max_detail_reads: matchRecordsMaxDetailReads,
              max_birth_year_reads: matchRecordsMaxBirthYearReads,
            },
            {
              tool: 'genealogy_match_profiles',
              applies_to: 'candidates per person',
              default: matchProfilesDefaultLimit,
              maximum: matchProfilesMaxLimit,
              max_persons: matchProfilesMaxPersons,
            },
            { tool: 'genealogy_search_transcriptions', maximum: 100, result_window: 10000 },
            ...recordSources.map((s) => ({
              tool: 'genealogy_search_records',
              source: s.id,
              maximum: recordLimit(s),
              ...(s.id === 'fr_insee_deaths' && { result_window: matchIdWindow }),
            })),
          ],
        };
    }
  },
  format: formatData,
});
