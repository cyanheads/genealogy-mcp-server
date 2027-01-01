/**
 * @fileoverview CSV export dialects, joins and build-time privacy for the archive indexes.
 * @module services/mirror/archives/registration
 */
import { registerCsvDialect } from '../csv-rows.js';
import { registerSeveralPlaces, registerSourceHook } from '../mirror-snapshot.js';
import { registerProtectedSource, registerRowReader } from '../project-row.js';
import { galway, galwayHook } from './galway.js';
import { leonore } from './leonore.js';
import { panopticon, type Register } from './manifest.js';
import { calendarHook, registerReaderFor } from './panopticon.js';
import { sbl } from './sbl.js';
import { wabi, wabiHook } from './wabi.js';

/** Called by the shared mirror registry for both CLI and serving paths. */
export function registerArchiveReaders() {
  for (const id of Object.keys(panopticon) as Register[]) {
    registerCsvDialect(id, { escape: '\\' });
    registerRowReader(id, registerReaderFor(id));
    registerSeveralPlaces(id);
  }
  registerCsvDialect('uk_middlesex_sessions', { escape: '\\' });
  registerSourceHook('uk_middlesex_prisoners', calendarHook);
  registerProtectedSource('uk_habitual_criminals');
  registerRowReader('fr_leonore', leonore);
  registerSeveralPlaces('fr_leonore');
  registerRowReader('se_sbl', sbl);
  registerCsvDialect('se_sbl', { delimiter: ';', encoding: 'windows-1252' });
  registerProtectedSource('se_sbl');
  registerSeveralPlaces('se_sbl');
  registerRowReader('ie_galway_burials', galway);
  registerCsvDialect('ie_galway_burials', { looseQuotes: true });
  registerSourceHook('ie_galway_burials', galwayHook);
  registerRowReader('wa_biographical_index', wabi);
  registerSourceHook('wa_biographical_index', wabiHook);
  registerProtectedSource('wa_biographical_index');
  registerSeveralPlaces('wa_biographical_index');
}
