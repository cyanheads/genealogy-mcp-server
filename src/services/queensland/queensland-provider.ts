/**
 * @fileoverview Registers the Queensland State Archives name indexes as record sources.
 * @module services/queensland/queensland-provider
 */
import type { RecordProvider } from '../genealogy/records.js';
import { searchTables } from './search-tables.js';
import { tableGroups } from './tables.js';

export const queenslandProvider: RecordProvider = {
  provider: 'queensland',
  sources: tableGroups.map((group) => group.source),
  nameSyntax:
    'Case-insensitive whole words. A surname matches in any spacing, so O’Brien also finds OBrien. A given name matches one or more consecutive given names anywhere in the field. Another name the index gives in its notes, such as “or SMYTH” or “alias John SMITH”, matches too, after the entries under the name itself. Many entries give only initials, which a full given name does not find.',
  search: searchTables,
};
