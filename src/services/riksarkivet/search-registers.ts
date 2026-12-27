/**
 * @fileoverview Search the Swedish birth and marriage registers by name, year and place.
 * @module services/riksarkivet/search-registers
 */
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import { foldWords } from '../genealogy/name-folding.js';
import { cutoffNotice, toRecordPage } from '../genealogy/record-page.js';
import type { GenealogyRecord, RecordPage, RecordQuery } from '../genealogy/records.js';
import { readPartialDate } from '../genealogy/source-date.js';
import {
  maximumRows,
  type RegisterItem,
  registerUrl,
  searchRegister,
  volumeUrl,
} from './client.js';
import { patronymStem, prefixTerm, type Terms, terms } from './name-terms.js';
import { birthRoles, seBirths, seMarriages } from './registers.js';

/** The counties a caller can name without `län`. The marriage register matches a county only as written here. */
const counties = new Map([
  ['BLEKINGE', 'Blekinge län'],
  ['GOTLAND', 'Gotlands län'],
  ['JAMTLAND', 'Jämtlands län'],
  ['SKANE', 'Skåne län'],
  ['VASTERNORRLAND', 'Västernorrlands län'],
]);

function readPlace(place: string) {
  const parish: Terms = { words: [], respelled: [] };
  let county: string | undefined;
  for (const part of place.split(',')) {
    if (!foldWords(part)) continue;
    const named = counties.get(foldWords(part).replace(/S?(?: (?:LAN|COUNTY))?$/u, ''));
    if (named) {
      county = named;
      continue;
    }
    const { words, respelled } = terms(part);
    parish.words.push(...words);
    parish.respelled.push(...respelled);
  }
  // Text without a letter or digit fails here as an empty term.
  return parish.words.length || county ? { parish, county } : { parish: terms(place), county };
}

const personId = (id: string) => `riksarkivet:${id}`;

function toRecord(
  kind: 'birth' | 'marriage',
  { id, metadata, _links }: RegisterItem,
): GenealogyRecord {
  const roles =
    kind === 'birth'
      ? ({ childsName: 'child', fathersName: 'father', mothersName: 'mother' } as const)
      : ({ groomsName: 'groom', bridesName: 'bride' } as const);
  const volume = volumeUrl(_links.image?.[0]);
  return {
    record_type: kind,
    persons: Object.entries(roles).flatMap(([field, role]) => {
      const name = metadata[field];
      return name ? { name, role } : [];
    }),
    ...(metadata.date && { event_date: readPartialDate(metadata.date) }),
    ...(metadata.parish && { event_place: metadata.parish }),
    details: {
      publisher: seBirths.descriptor.publisher,
      ...(volume && { digitized_volume: volume }),
    },
    url: registerUrl(id),
    record_id: personId(id),
  };
}

interface Names {
  first: Terms | undefined;
  last: Terms | undefined;
}
const wordsOf = (...parts: (Terms | undefined)[]) =>
  parts.flatMap((part) => part?.words ?? []).join(' ') || undefined;

/** The name filters of a birth search, and how the surname was read. */
function birthNames({ first, last }: Names, relation: string | undefined) {
  const role = relation === undefined ? 'child' : relation.toLowerCase();
  if (role === 'father') return { filters: { fathers_name: wordsOf(first, last) }, notices: [] };
  if (role === 'mother') return { filters: { mothers_name: wordsOf(first, last) }, notices: [] };
  if (role !== 'child')
    throw invalidParams(`Use one of these roles for se_births: ${birthRoles.join(', ')}.`, {
      reason: 'unknown_reference_value',
      field: 'relation_type',
    });
  const [surname, ...more] = last?.words ?? [];
  const stem = surname && !more.length ? patronymStem(surname) : undefined;
  const shown = stem && stem.charAt(0).toUpperCase() + stem.slice(1);
  return {
    filters: {
      first_name: wordsOf(first),
      fathers_name: stem ? prefixTerm(stem) : wordsOf(last),
    },
    notices: last
      ? [
          `The register names a child without a surname, so last_name matched ${
            shown
              ? `fathers with a given name or surname that starts with ${shown}`
              : 'the father’s name'
          }. For a child with no father named, search the mother with relation_type=mother.`,
        ]
      : [],
  };
}

/**
 * Marriages naming the person as groom, then as bride. The register can't search both at once, and a
 * couple sharing a surname is on both lists, so it is counted once and left out of the second. One
 * page holds every such couple: Nilsson, the most common, has 315.
 */
async function eitherSpouse(
  name: string | undefined,
  filters: Record<string, string | number | undefined>,
  { limit, offset }: RecordQuery,
  signal: AbortSignal,
) {
  const none = { limit: 0, offset: 0 };
  const search = (names: Record<string, string | undefined>, page: typeof none) =>
    searchRegister('marriagerecords', { ...names, ...filters }, page, signal);
  const both = { grooms_name: name, brides_name: name };
  const [grooms, shared] = await Promise.all([
    search({ grooms_name: name }, { limit, offset }),
    search(both, none),
  ]);
  const wanted = limit - grooms.items.length;
  const [brides, repeated] = await Promise.all([
    search(
      { brides_name: name },
      { limit: wanted, offset: Math.max(0, offset - grooms.totalHits) },
    ),
    wanted && shared.totalHits ? search(both, { limit: maximumRows, offset: 0 }) : shared,
  ]);
  const listed = new Set(repeated.items.map((item) => item.id));
  return {
    items: [...grooms.items, ...brides.items.filter((item) => !listed.has(item.id))],
    total: grooms.totalHits + brides.totalHits - shared.totalHits,
    positions: {
      read: grooms.items.length + brides.items.length,
      total: grooms.totalHits + brides.totalHits,
    },
  };
}

export async function searchRegisters(
  input: RecordQuery,
  signal: AbortSignal,
  cutoff: number | undefined,
): Promise<RecordPage> {
  const names: Names = {
    first: input.first_name ? terms(input.first_name) : undefined,
    last: input.last_name ? terms(input.last_name) : undefined,
  };
  const place = input.place ? readPlace(input.place) : undefined;
  const years = {
    year_min: input.year_from,
    year_max: cutoff === undefined ? input.year_to : Math.min(input.year_to ?? cutoff, cutoff),
  };
  const respelled = [names.first, names.last, place?.parish].flatMap(
    (part) => part?.respelled ?? [],
  );
  const notices = [
    ...(cutoff === undefined ? [] : [cutoffNotice(cutoff)]),
    ...(respelled.length
      ? [`The register keeps å, ä and ö, so the search read ${respelled.join(', ')}.`]
      : []),
  ];
  if (input.source === seMarriages.descriptor.id) {
    const found = await eitherSpouse(
      wordsOf(names.first, names.last),
      { parish: wordsOf(place?.parish), county: place?.county, ...years },
      input,
      signal,
    );
    return toRecordPage(input, {
      total: found.total,
      positions: found.positions,
      records: found.items.map((item) => toRecord('marriage', item)),
      asOf: undefined,
      notices,
    });
  }
  const { filters, notices: readings } = birthNames(names, input.relation_type);
  const { totalHits, items } = await searchRegister(
    'birthrecords',
    {
      ...filters,
      place: [place?.county, wordsOf(place?.parish)].filter(Boolean).join(' ') || undefined,
      ...years,
    },
    input,
    signal,
  );
  return toRecordPage(input, {
    total: totalHits,
    records: items.map((item) => toRecord('birth', item)),
    asOf: undefined,
    notices: [...notices, ...readings],
  });
}
