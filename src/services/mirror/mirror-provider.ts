/**
 * @fileoverview Registers the locally mirrored indexes as record sources.
 * @module services/mirror/mirror-provider
 */
import {
  type RecordProvider,
  type RecordSource,
  vitalGroup,
  vitalWindow,
} from '../genealogy/records.js';
import { archiveTraits } from './archives/manifest.js';
import { capeColonyTraits } from './cape-colony/sources.js';
import { enslavedTraits } from './enslaved/source.js';
import { deWw1Traits } from './germany/ww1-casualties.js';
import { searchMirror } from './mirror-service.js';
import { mirrorSources } from './mirror-sources.js';
import { naraTraits } from './nara/arrivals.js';
import { protectedSource } from './project-row.js';
import { ensureMirrorSourcesRegistered } from './register-sources.js';
import { roWarDeadTraits } from './romania/manifest.js';
import { basqueTraits } from './spain/basque-civil-war.js';
import { medelstadTraits } from './sweden/medelstad.js';
import { ostersundHospitalTraits } from './sweden/ostersund-hospital.js';
import { ostersundPrisonTraits } from './sweden/ostersund-prison.js';
import { vastraHaradTraits } from './sweden/vastra-harad.js';
import { usCensus1940Traits } from './us-census-1940/source.js';
import { usSsdiTraits } from './us-ssdi/source.js';

ensureMirrorSourcesRegistered();

type MirrorTraits = Pick<RecordSource, 'pageLimit'> & Partial<RecordSource>;

const traits = new Map<string, MirrorTraits>([
  ['va_birls', { pageLimit: 1000 }],
  [
    'ny_deaths_pre1957',
    {
      pageLimit: 1300,
      region: ['NY', 'NEW YORK', 'NEW YORK STATE'],
      recordedPlaces: ['NEW YORK'],
    },
  ],
  ['nj_deaths', { pageLimit: 1300, region: ['NJ', 'NEW JERSEY'] }],
  ['mn_deaths', { pageLimit: 600, region: ['MN', 'MINNESOTA'] }],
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
  ['se_seafarers', { pageLimit: 700, group: 'other', window: 'lifetime', historical: false }],
  [
    'se_soldiers',
    { pageLimit: 800, group: 'military', window: 'lifetime', sparseBirthYears: true },
  ],
  ['african_names', { pageLimit: 1200, group: 'other', window: 'lifetime' }],
  ['nsw_estates', { pageLimit: 1100, window: 'death', region: ['NEW SOUTH WALES', 'NSW'] }],
  [
    'nsw_convicts',
    { pageLimit: 1100, group: 'court', window: 'lifetime', region: ['NEW SOUTH WALES', 'NSW'] },
  ],
  ['de_ww1_casualties', deWw1Traits],
  ...naraTraits,
  [
    'us_irish_famine_arrivals',
    { pageLimit: 700, group: 'migration', window: 'lifetime', historical: false },
  ],
  [
    'us_army_enlistments',
    { pageLimit: 700, group: 'military', window: 'lifetime', historical: false },
  ],
  ['es_basque_civil_war', basqueTraits],
  ['se_medelstad_court', medelstadTraits],
  ['se_vastra_harad_court', vastraHaradTraits],
  ['se_ostersund_prison', ostersundPrisonTraits],
  ['se_ostersund_hospital', ostersundHospitalTraits],
  ['ro_war_dead', roWarDeadTraits],
  ...capeColonyTraits,
  ['enslaved_org', enslavedTraits],
  ['us_ssdi', usSsdiTraits],
  ['ny_deaths_post1972', { pageLimit: 1200, sparseBirthYears: true }],
  ...archiveTraits,
  ['us_ww2_pows', { pageLimit: 1100, group: 'military', window: 'lifetime', historical: false }],
  ['us_wra_internees', { pageLimit: 1000, group: 'other', window: 'lifetime', historical: false }],
  ['fi_ww2_casualties', { pageLimit: 800, group: 'military', window: 'death' }],
  ['fi_ww2_pows', { pageLimit: 600, group: 'military', window: 'lifetime', historical: false }],
  [
    'fi_war_victims_1914_1922',
    { pageLimit: 900, group: 'death', window: 'death', sparseBirthYears: true },
  ],
  ['us_census_1940', usCensus1940Traits],
]);

export const mirrorProvider: RecordProvider = {
  provider: 'mirror',
  sources: mirrorSources.map((descriptor) => {
    const own = traits.get(descriptor.id);
    if (!own) throw new Error(`No source traits are defined for mirror source ${descriptor.id}.`);
    return {
      descriptor,
      group: own.group ?? vitalGroup(descriptor.kind),
      window: own.window ?? vitalWindow(descriptor.kind),
      ...(protectedSource(descriptor.id) && { historical: true }),
      ...own,
    };
  }),
  identifiers:
    'Copy record_id (se_medelstad_court:<Loepnr> or se_vastra_harad_court:<Paragraf.Id>) from a se_medelstad_court or se_vastra_harad_court search row and pass it to genealogy_get_record to read the full multi-person court case.',
  nameSyntax:
    "Case- and accent-insensitive whole-word name search within the same party (including German ß/ss, Basque/Spanish, and Romanian ă/â/î/ș/ț/ş/ţ folding), also matching multi-part surnames joined without punctuation or spaces once built at the current index version (on us_ssdi and us_census_1940, O'Brien matches both O'BRIEN and OBRIEN, while joined OBrien matches stored OBRIEN only). Multi-party sources (za_cape_opgaaf, za_cape_emancipation, za_cape_voortrekker_marriages, za_cape_runaways) require first_name and last_name to match the same person. Place filters apply only where indexed (comma-separated parts match independently on multi-place sources; on us_ssdi, place matches the pre-June-25-2011 SSN issuing state or territory; on us_census_1940, place matches state name or USPS code plus county, town, township, ward, or enumeration district description across the 48 states and DC). On us_census_1940, names are OCR readings with omitted surnames restored from earlier lines in the same district (marked surname_inferred: true with raw name_as_read preserved). On mn_deaths, last_name also matches the decedent’s maiden name. On de_ww1_casualties, names and places also match inline {korr.: ...} corrections; on es_basque_civil_war, compound surnames and bracketed variants are indexed; on se_deaths, se_soldiers, se_medelstad_court and se_ostersund_prison a surname matches recorded spellings or aliases; and on nsw_estates and nsw_convicts a name also matches aliases in the remarks. On us_german_arrivals, us_italian_arrivals, us_russian_arrivals and us_irish_famine_arrivals, manifest_id lists passengers without requiring a name. Check arrival dates on the Irish index, where some identifiers span two voyages. On us_army_enlistments, names are recorded surname first, with initials and sometimes a suffix. On za_cape_emancipation, za_cape_runaways and enslaved_org, single-word names match both first_name and last_name. On african_names, where people have one name, a name also matches spellings that sound like it, listed after the exact ones, and when nothing sounds alike it matches on consonants alone and says so.",
  search: (input, signal) => searchMirror(input, signal),
};
