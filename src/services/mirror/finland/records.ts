/**
 * @fileoverview WarSampo and WarVictimSampo document projection. Identifiers are RDF subjects, not inferred people.
 * @module services/mirror/finland/records
 */
import type { GenealogyDate, SourceDescriptor } from '../../genealogy/records.js';
import { surnameIndex } from '../name-tokens.js';
import { parseNaraArrivalDate } from '../nara/code-tables.js';
import type { ProjectedRow } from '../project-row.js';
import { dated, present, wordsIndex } from '../row-reader.js';

/** A predicate can carry several distinct objects, particularly captivity links. */
export type Fields = Map<string, string[]>;

function date(value: string | undefined, separateYear?: string): GenealogyDate | undefined {
  if (!value && !separateYear) return;
  const hasSeparateYear = Boolean(separateYear && /^\d{4}$/u.test(separateYear));
  const raw =
    value && separateYear && value.endsWith('.')
      ? value + separateYear
      : value && hasSeparateYear && /^(?:\d{1,2}|\d\?|XX|\?)\.(?:\d{1,2}|XX|\?)$/iu.test(value)
        ? `${value}.${separateYear}`
        : value || separateYear || '';
  const local = /^(\d{1,2}|\d\?|XX|\?)\.(\d{1,2}|XX|\?)\.(\d{4})$/iu.exec(raw);
  if (local) {
    const year = Number(local[3]),
      month = Number(local[2]),
      day = Number(local[1]);
    const valid = parseNaraArrivalDate([year, month, day].join('-'));
    if (valid?.day) return { ...valid, raw };
    return { raw, year, ...(month >= 1 && month <= 12 && { month }), status: 'partial' };
  }
  const range = /^(\d{1,2})\.(\d{1,2})\.(\d{4})\s*-\s*(\d{1,2})\.(\d{1,2})\.(\d{4})$/u.exec(raw);
  if (range) {
    const start = parseNaraArrivalDate([range[3], range[2], range[1]].join('-'));
    const end = parseNaraArrivalDate([range[6], range[5], range[4]].join('-'));
    if (
      start?.year &&
      start.month &&
      start.day &&
      end?.year &&
      end.month &&
      end.day &&
      start.year === end.year &&
      start.year >= 1800 &&
      start.year <= 2100 &&
      (start.month < end.month || (start.month === end.month && start.day <= end.day))
    ) {
      return {
        raw,
        year: start.year,
        ...(start.month === end.month && { month: start.month }),
        status: 'partial',
      };
    }
    return { raw };
  }
  const iso = parseNaraArrivalDate(raw);
  if (iso?.year && iso.year >= 1800 && iso.year <= 2100) return iso;
  return {
    raw,
    ...(hasSeparateYear && { year: Number(separateYear) }),
  };
}

/** Use only explicitly linked camp episodes, ordered by the publisher's ordinal. */
function captivity(
  links: string[] | undefined,
  graph: Map<string, Fields>,
  labels: Map<string, string>,
) {
  return links
    ?.flatMap((uri) => {
      const episode = graph.get(uri);
      if (!episode) return [];
      const location = episode.get('location')?.[0];
      const order = episode.get('order')?.[0];
      const literal = episode.get('location_literal')?.[0];
      return [
        {
          uri,
          ...(order && /^\d+$/u.test(order) && { order: Number(order) }),
          ...(location && { location: labels.get(location) ?? location }),
          ...(literal && { location_literal: literal }),
          ...present({
            date_begin: episode.get('date_begin')?.[0],
            date_end: episode.get('date_end')?.[0],
          }),
        },
      ];
    })
    .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
}

/** Birth checks run before a POW is projected, including when the document reports a later death. */
export function projectFinnish(
  source: SourceDescriptor,
  uri: string,
  row: Fields,
  labels: Map<string, string>,
  graph: Map<string, Fields>,
  cutoff: number | undefined,
): ProjectedRow | undefined {
  const pow = source.id === 'fi_ww2_pows',
    victims = source.id === 'fi_war_victims_1914_1922';
  const get = (key: string) => row.get(key)?.[0];
  if (
    pow &&
    row.get('personal_information_removed')?.some((value) => value !== 'false' && value !== '0')
  )
    return;
  const birth = date(get('date_of_birth') ?? get('birth_day'), get('birth_year'));
  const capture = date(get('date_of_capture'));
  if (
    pow &&
    cutoff !== undefined &&
    (!birth?.year ||
      birth.year < 1800 ||
      birth.year >= cutoff ||
      birth.year > (capture?.year ?? 1945))
  )
    return;
  const last = get('family_name') ?? get('familyName') ?? '';
  const first = get('given_names') ?? get('givenName') ?? '';
  const name = [first, last].filter(Boolean).join(' ') || get('label');
  if (!name) return;
  const death = date(get('date_of_death') ?? get('death_day'), get('death_year'));
  const event = pow ? capture : death;
  const episodes = captivity(row.get('captivity'), graph, labels);
  const display = (...keys: string[]) => {
    const values = new Set(
      keys.flatMap((key) => row.get(key) ?? []).map((value) => labels.get(value) ?? value),
    );
    return [...values].join('; ');
  };
  const place = (...keys: string[]) =>
    display(...keys)
      .split('; ')
      .filter((text) => !text.startsWith('http'))
      .join('; ');
  const birthplace = place(
    'municipality_of_birth_literal',
    'birth_place_literal',
    'municipality_of_birth',
    'birth_place',
  );
  const domicile = place(
    'municipality_of_domicile_literal',
    'literal_registered_municipality',
    'municipality_of_domicile',
    'registered_municipality',
  );
  const residence = place(
    'municipality_of_residence_literal',
    'literal_living_municipality',
    'municipality_of_residence',
    'living_municipality',
  );
  const deathplace = place(
    'place_of_death_literal',
    'death_place_literal',
    'death_municipality_literal',
    'municipality_of_death_literal',
    'municipality_of_death',
    'death_municipality',
    'place_of_death',
  );
  const captured = place(
    'place_of_capture_literal',
    'municipality_of_capture_literal',
    'municipality_of_capture',
  );
  const burial = place(
    'place_of_burial_literal',
    'burial_place',
    'buried_in',
    'municipality_of_burial',
  );
  const eventPlace = pow ? captured : deathplace;
  const camps =
    episodes?.flatMap((e) =>
      [e.location, e.location_literal].filter(
        (v): v is string => typeof v === 'string' && !v.startsWith('http'),
      ),
    ) ?? [];
  return {
    first: wordsIndex(first),
    last: surnameIndex(last || name),
    place: wordsIndex(birthplace, domicile, residence, deathplace, captured, burial, ...camps),
    record: {
      record_type: source.kind,
      persons: [{ name, role: pow ? 'prisoner of war' : victims ? 'war victim' : 'casualty' }],
      ...(event && { event_date: event }),
      ...(eventPlace && { event_place: eventPlace }),
      details: present({
        record_uri: uri,
        first_name: first,
        last_name: last,
        birth_date: dated(birth),
        birth_place: birthplace,
        death_date: dated(death),
        death_place: deathplace,
        death_likelihood: display('death_likelihood'),
        death_time_start: get('death_time_start'),
        death_time_end: get('death_time_end'),
        presumed_death_time: get('presumed_death_time'),
        official_date_of_death: get('official_date_of_death'),
        death_declaration_date: get('death_declaration_day') ?? get('date_of_declaration_of_death'),
        residence,
        domicile,
        burial_place: burial,
        grave_number: get('place_of_burial_number'),
        military_unit: display('unit_literal', 'military_organization') || get('unit'),
        unit_code: get('unit_code'),
        rank: display('rank_literal', 'rank'),
        occupation: display('occupation_literal', 'occupation'),
        marital_status: display('marital_status'),
        age: get('age'),
        children: display('number_of_children', 'num_of_children'),
        mother_tongue: display('mother_tongue', 'first_language'),
        gender: display('gender'),
        nationality: display('nationality'),
        citizenship: display('citizenship'),
        party: display('party'),
        cause_of_death: display('cause_of_death', 'perishing_category'),
        capture_place: captured,
        return_date: dated(date(get('date_of_return'))),
        disappearance_date: dated(date(get('date_of_going_mia'))),
        captivity: episodes?.length ? episodes : undefined,
        license: 'https://creativecommons.org/licenses/by/4.0/',
        changes: 'Selected fields, joined vocabulary labels and normalized dates for search.',
      }),
    },
  };
}
