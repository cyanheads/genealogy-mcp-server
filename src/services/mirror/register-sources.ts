/**
 * @fileoverview Single idempotent registration of all mirror hooks, row readers, CSV dialects, privacy gates, and multi-place rules.
 * @module services/mirror/register-sources
 */

import { registerArchiveReaders } from './archives/registration.js';
import { capeColonyRowReaders } from './cape-colony/readers.js';
import { capeColonyHooks, capeColonySeveralPlaces } from './cape-colony/sources.js';
import { registerCsvDialect } from './csv-rows.js';
import { enslavedHook } from './enslaved/source.js';
import { finnishHooks } from './finland/sources.js';
import { deWw1Dialects, deWw1Hook, deWw1Reader } from './germany/ww1-casualties.js';
import { registerSeveralPlaces, registerSourceHook } from './mirror-snapshot.js';
import { armyHook, armySource } from './nara/army.js';
import { naraHooks, naraSeveralPlaces } from './nara/arrivals.js';
import { naraCsvDialect } from './nara/code-tables.js';
import { irishHook, irishSource } from './nara/irish.js';
import { warCardHooks } from './nara/war-cards.js';
import { nyDeathDialect, nyDeathReader, nyDeathSource } from './new-york/deaths.js';
import { registerProtectedSource, registerRowReader } from './project-row.js';
import { roWarDeadHook } from './romania/war-dead.js';
import { basqueHook } from './spain/basque-civil-war.js';
import { medelstadHook } from './sweden/medelstad.js';
import {
  ostersundHospital,
  ostersundHospitalDialect,
  ostersundHospitalHook,
} from './sweden/ostersund-hospital.js';
import {
  ostersundPrison,
  ostersundPrisonDialect,
  ostersundPrisonHook,
} from './sweden/ostersund-prison.js';
import { vastraHaradHook } from './sweden/vastra-harad.js';
import { usCensus1940Hook } from './us-census-1940/source.js';
import { usSsdiHook } from './us-ssdi/source.js';

let registered = false;

/**
 * Register every custom mirror source hook, CSV dialect, row reader, build-time privacy gate,
 * and multi-place rule once. Imported by both MCP serving (`mirror-provider`, `mirror-service`)
 * and the offline CLI (`mirror-build` / `mirror-cli`).
 */
export function ensureMirrorSourcesRegistered(): void {
  if (registered) return;
  registered = true;
  registerArchiveReaders();

  // Source store, sync, verification, query, and notice hooks.
  registerSourceHook('de_ww1_casualties', deWw1Hook);
  for (const [id, hook] of naraHooks) registerSourceHook(id, hook);
  registerSourceHook(irishSource.id, irishHook);
  registerSourceHook(armySource.id, armyHook);
  for (const [id, hook] of finnishHooks) {
    registerSourceHook(id, hook);
    registerSeveralPlaces(id);
  }
  registerProtectedSource('fi_ww2_pows');
  for (const [id, hook] of warCardHooks) {
    registerSourceHook(id, hook);
    registerProtectedSource(id);
    registerSeveralPlaces(id);
  }
  registerSourceHook('es_basque_civil_war', basqueHook);
  registerSourceHook('se_medelstad_court', medelstadHook);
  registerSourceHook('se_vastra_harad_court', vastraHaradHook);
  registerSourceHook('se_ostersund_prison', ostersundPrisonHook);
  registerSourceHook('se_ostersund_hospital', ostersundHospitalHook);
  registerSourceHook('ro_war_dead', roWarDeadHook);
  for (const [id, hook] of capeColonyHooks) registerSourceHook(id, hook);
  registerSourceHook('enslaved_org', enslavedHook);
  registerSourceHook('us_ssdi', usSsdiHook);
  registerSourceHook('us_census_1940', usCensus1940Hook);

  // CSV row readers (`allowedColumns` and `projectRow`).
  registerRowReader('de_ww1_casualties', deWw1Reader);
  registerRowReader(nyDeathSource.id, nyDeathReader);
  registerRowReader('se_ostersund_prison', ostersundPrison);
  registerRowReader('se_ostersund_hospital', ostersundHospital);
  for (const [layout, reader] of Object.entries(capeColonyRowReaders)) {
    registerRowReader(layout, reader);
  }

  // Non-default CSV dialects.
  for (const [layout, dialect] of Object.entries(deWw1Dialects)) {
    registerCsvDialect(layout, dialect);
  }
  registerCsvDialect('se_ostersund_prison', ostersundPrisonDialect);
  registerCsvDialect('se_ostersund_hospital', ostersundHospitalDialect);
  registerCsvDialect('nara_passenger', naraCsvDialect);
  registerCsvDialect('nara_manifest', naraCsvDialect);
  registerCsvDialect('nara_village', naraCsvDialect);
  registerCsvDialect(nyDeathSource.id, nyDeathDialect);

  // Build-time privacy cutoff (enslaved_org and us_census_1940 keep `historical: false` like se_seafarers).
  registerProtectedSource('enslaved_org');
  registerProtectedSource(armySource.id);
  registerProtectedSource('us_census_1940');

  // Sources indexing multiple distinct places per row (comma-split place matching).
  registerSeveralPlaces('de_ww1_casualties');
  for (const id of naraSeveralPlaces) registerSeveralPlaces(id);
  registerSeveralPlaces(armySource.id);
  registerSeveralPlaces(irishSource.id);
  registerSeveralPlaces('es_basque_civil_war');
  registerSeveralPlaces('se_medelstad_court');
  registerSeveralPlaces('se_vastra_harad_court');
  registerSeveralPlaces('se_ostersund_prison');
  registerSeveralPlaces('se_ostersund_hospital');
  registerSeveralPlaces('ro_war_dead');
  for (const id of capeColonySeveralPlaces) registerSeveralPlaces(id);
  registerSeveralPlaces('enslaved_org');
}

ensureMirrorSourcesRegistered();
