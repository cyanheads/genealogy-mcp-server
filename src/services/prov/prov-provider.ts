/**
 * @fileoverview Registers the Public Record Office Victoria name indexes as record sources.
 * @module services/prov/prov-provider
 */
import type { RecordProvider } from '../genealogy/records.js';
import { searchSeries } from './search-series.js';
import { allSeries } from './series.js';

export const provProvider: RecordProvider = {
  provider: 'prov',
  sources: allSeries.map((series) => series.source),
  nameSyntax:
    'Case-insensitive whole words. A surname matches the family name in any spacing, so O’Brien also finds OBrien. A given name matches one or more consecutive given names anywhere in the field. Recorded aliases match too. The archive compares word stems, so Williams also finds William.',
  search: searchSeries,
};
