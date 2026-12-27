/**
 * @fileoverview Registers the Swedish National Archives church registers as record sources.
 * @module services/riksarkivet/riksarkivet-provider
 */
import type { RecordProvider } from '../genealogy/records.js';
import { seBirths, seMarriages } from './registers.js';
import { searchRegisters } from './search-registers.js';

export const riksarkivetProvider: RecordProvider = {
  provider: 'riksarkivet',
  sources: [seBirths, seMarriages],
  identifiers:
    'Copy record_id (riksarkivet:ID) or the https://data.riksarkivet.se/register/ URL from a se_births or se_marriages row.',
  nameSyntax:
    'Case-insensitive whole words in any order, and every word must match. The archive also matches many old spellings: Per finds Pehr and Peter, and Nils finds Niels. It follows variants only in part, so try Lindqvist and Lindquist separately. Names keep å, ä and ö, and common plain spellings such as Soderstrom are searched in their Swedish form. On se_births, first_name is the child and last_name the father unless relation_type is father or mother, which match both names to that parent. A name in -son or -dotter then finds fathers whose given name or surname starts with its stem, so Nilsson finds Nils Olsson and Per Nilsson. On se_marriages the names can be the groom or the bride, and grooms are listed first.',
  search: searchRegisters,
};
