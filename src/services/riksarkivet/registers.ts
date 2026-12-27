/**
 * @fileoverview The Swedish church registers indexed by the Swedish National Archives.
 * @module services/riksarkivet/registers
 */
import type { RecordSource, SourceDescriptor } from '../genealogy/records.js';
import { maximumRows } from './client.js';

const publisher = 'Swedish National Archives (Riksarkivet)';
const shared: Pick<SourceDescriptor, 'access' | 'count_date' | 'country' | 'publisher'> = {
  country: ['SE'],
  publisher,
  access: 'live',
  count_date: '2026-12-26',
};

/** Whose name `relation_type` searches in the birth register. */
export const birthRoles = ['child', 'father', 'mother'] as const;

export const seBirths: RecordSource = {
  descriptor: {
    ...shared,
    id: 'se_births',
    kind: 'birth',
    url: 'https://sok.riksarkivet.se/en/fodelseregister',
    description:
      'Births and baptisms from parish registers in Skåne, Blekinge, Jämtland and Västernorrland, with a few parishes elsewhere. Each entry gives the child, the parents, the parish and the date. A child is named without a surname, so last_name matches the father, and a name such as Nilsson or Nilsdotter also matches fathers called Nils. Set relation_type to father or mother to find the children of a named parent. genealogy_get_record adds occupations, residences, ages and the archive volume.',
    filters: ['first_name', 'last_name', 'relation_type', 'year_from', 'year_to', 'place'],
    place_filter:
      'the parish, municipality or county, spelled with å, ä and ö (Malmö, Kågeröd, Skåne)',
    source_rows: 1_379_365,
    year_from: 1632,
    year_to: 1926,
    searchable_year_from: 1632,
    searchable_year_to: 1926,
  },
  group: 'birth',
  historical: true,
  pageLimit: maximumRows,
  window: 'birth',
};

export const seMarriages: RecordSource = {
  descriptor: {
    ...shared,
    id: 'se_marriages',
    kind: 'marriage',
    url: 'https://sok.riksarkivet.se/en/vigselregister',
    description:
      'Marriages and banns from parish registers in Skåne, Blekinge, Jämtland, Västernorrland and Gotland. Each entry gives the groom, the bride, the parish and the date. Women usually kept their own patronymic, such as Nilsdotter. genealogy_get_record adds occupations, home places, ages and the archive volume.',
    filters: ['first_name', 'last_name', 'year_from', 'year_to', 'place'],
    place_filter:
      'the parish or county of the marriage, spelled with å, ä and ö (Vänge, Kristianstad, Gotland)',
    source_rows: 312_933,
    year_from: 1636,
    year_to: 1926,
    searchable_year_from: 1636,
    searchable_year_to: 1926,
  },
  group: 'marriage',
  historical: true,
  pageLimit: maximumRows,
  window: 'marriage',
};
