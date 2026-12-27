/**
 * @fileoverview Registers the Open Archives person index as a record source.
 * @module services/open-archives/open-archives-provider
 */
import type { RecordProvider } from '../genealogy/records.js';
import { archiveSource, searchArchiveRecords } from './search-records.js';

export const openArchivesProvider: RecordProvider = {
  provider: 'openarchieven',
  sources: [{ descriptor: archiveSource, group: 'other', window: 'lifetime', pageLimit: 100 }],
  search: searchArchiveRecords,
};
