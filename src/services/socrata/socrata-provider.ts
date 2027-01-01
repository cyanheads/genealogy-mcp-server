/**
 * @fileoverview Registers the live Socrata indexes as record sources.
 * @module services/socrata/socrata-provider
 */
import { type RecordProvider, vitalGroup, vitalWindow } from '../genealogy/records.js';
import { indexes, sourceDescriptor } from './indexes.js';
import { searchIndex, socrataAsOf } from './search-index.js';

export const socrataProvider: RecordProvider = {
  provider: 'socrata',
  sources: indexes.map((index) => ({
    descriptor: sourceDescriptor(index),
    group: index.group ?? vitalGroup(index.kind),
    window: index.window ?? vitalWindow(index.kind),
    pageLimit: index.pageLimit,
    historical: index.protectedEvent,
    region: index.region,
    sparseBirthYears: index.sparseBirthYears,
  })),
  nameSyntax:
    'Case-insensitive name matching. Surnames ignore accents, apostrophes, hyphens, periods, commas, spaces, and trailing suffixes (Jr, Sr, II, III, IV) after a space. Given names treat hyphens as spaces, fold accents and curly quotes, and match exactly or at the start of the field followed by a space. A marriage or divorce matches both fields on one party. In ct_library_index, the santa_clara sources, the Calgary, Winnipeg and Canberra burials, and es_catalonia_trials, a surname also matches any whole word or phrase of the field, so either Spanish surname or a bracketed maiden name finds the row. The macoupin sources hold surname and given name in one field, surname first. In ns_acadian_parish, names are given-first. Match the given name from the start and the surname at the end of the same principal, spouse or parent.',
  search: searchIndex,
  asOf: socrataAsOf,
};
