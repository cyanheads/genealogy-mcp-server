/**
 * @fileoverview Every record provider, in the order sources are listed and searched. A provider keeps
 * its sources, limits, and matching rules in its own directory and registers here.
 * @module services/genealogy/record-providers
 */
import { matchidProvider } from '../matchid/matchid-provider.js';
import { mirrorProvider } from '../mirror/mirror-provider.js';
import { odwbProvider } from '../odwb/odwb-provider.js';
import { openArchivesProvider } from '../open-archives/open-archives-provider.js';
import { provProvider } from '../prov/prov-provider.js';
import { queenslandProvider } from '../queensland/queensland-provider.js';
import { riksarkivetProvider } from '../riksarkivet/riksarkivet-provider.js';
import { socrataProvider } from '../socrata/socrata-provider.js';
import type { RecordProvider } from './records.js';

export const recordProviders: readonly RecordProvider[] = [
  openArchivesProvider,
  matchidProvider,
  socrataProvider,
  riksarkivetProvider,
  provProvider,
  queenslandProvider,
  odwbProvider,
  mirrorProvider,
];
