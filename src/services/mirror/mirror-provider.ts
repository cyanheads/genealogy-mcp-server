/**
 * @fileoverview Registers the locally mirrored indexes as record sources.
 * @module services/mirror/mirror-provider
 */
import { type RecordProvider, type RecordSource, vitalWindow } from '../genealogy/records.js';
import { searchMirror } from './mirror-service.js';
import { mirrorSources } from './mirror-sources.js';
import { protectedSource } from './project-row.js';

type MirrorTraits = Pick<RecordSource, 'pageLimit'> & Partial<RecordSource>;

const traits = new Map<string, MirrorTraits>([
  ['va_birls', { pageLimit: 1000 }],
  ['ny_deaths_pre1957', { pageLimit: 1300, region: ['NY', 'NEW YORK'], regionIsPlace: true }],
  ['nj_deaths', { pageLimit: 1300 }],
  ['mn_deaths', { pageLimit: 900, region: ['MN', 'MINNESOTA'], regionIsPlace: true }],
  ['hi_deaths', { pageLimit: 1500 }],
  ['ne_deaths', { pageLimit: 1500, region: ['NE', 'NEBRASKA'] }],
  ['vt_deaths', { pageLimit: 1400, region: ['VT', 'VERMONT'] }],
  ['oh_births', { pageLimit: 1300, region: ['OH', 'OHIO'] }],
  ['mo_births', { pageLimit: 2000 }],
  ['sd_births', { pageLimit: 1100, region: ['SD', 'SOUTH DAKOTA'] }],
  ['hi_marriages', { pageLimit: 1600 }],
  ['mo_deaths', { pageLimit: 2000 }],
  ['se_deaths', { pageLimit: 800 }],
  // Not `historical`: a recorded birth year keeps a recent voyage visible, which a year limit would hide.
  ['se_seafarers', { pageLimit: 700, window: 'lifetime', historical: false }],
  ['se_soldiers', { pageLimit: 800, window: 'lifetime', sparseBirthYears: true }],
  ['african_names', { pageLimit: 1200, window: 'lifetime' }],
  ['nsw_estates', { pageLimit: 1100, window: 'death', region: ['NEW SOUTH WALES', 'NSW'] }],
  ['nsw_convicts', { pageLimit: 1100, window: 'lifetime', region: ['NEW SOUTH WALES', 'NSW'] }],
]);

export const mirrorProvider: RecordProvider = {
  provider: 'mirror',
  sources: mirrorSources.map((descriptor) => {
    const own = traits.get(descriptor.id);
    if (!own) throw new Error(`No source traits are defined for mirror source ${descriptor.id}.`);
    return {
      descriptor,
      window: own.window ?? vitalWindow(descriptor.kind),
      ...(protectedSource(descriptor.id) && { historical: true }),
      ...own,
    };
  }),
  nameSyntax:
    'Case- and accent-insensitive whole-word name search within the same party, also matching multi-part surnames joined without punctuation or spaces once built at the current index version. Place filters apply only where indexed. On se_deaths and se_soldiers a surname matches every recorded spelling or alias, and on nsw_estates and nsw_convicts a name also matches the aliases and other spellings in the remarks. On african_names, where people have one name, a name also matches spellings that sound like it, listed after the exact ones, and when nothing sounds alike it matches on consonants alone and says so.',
  search: (input, signal) => searchMirror(input, signal),
};
