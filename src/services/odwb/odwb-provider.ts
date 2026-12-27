/**
 * @fileoverview Registers the Walloon open data portal genealogy tables as record sources.
 * @module services/odwb/odwb-provider
 */
import type { RecordProvider } from '../genealogy/records.js';
import { odwbAsOf, searchTable } from './search-table.js';
import { tables } from './tables.js';

export const odwbProvider: RecordProvider = {
  provider: 'odwb',
  sources: tables.map((table) => table.source),
  nameSyntax:
    'Case- and accent-insensitive. A surname matches whole words of the field in any spacing, so Desalle also finds DE SALLE. A given name matches the start of the field as whole words. A marriage matches both names on one spouse.',
  search: searchTable,
  asOf: odwbAsOf,
};
