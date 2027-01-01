/**
 * @fileoverview Given-first names and event-specific roles in the Annapolis Royal parish registers.
 * @module services/socrata/acadian-parish
 */
import { foldWords, requiredWords } from '../genealogy/name-folding.js';
import type { GenealogyRecord, RecordQuery } from '../genealogy/records.js';
import type { Index } from './index-definition.js';
import { cell, type Row } from './socrata-row.js';
import { literal } from './soql.js';

/** A loose portal filter across the searchable columns. Only the local test below pairs names. */
export function parishPredicate(index: Index, input: RecordQuery) {
  const columns = index.parties.flatMap((p) => ('name' in p ? [`coalesce(${p.name},'')`] : []));
  const text = `upper(unaccent(${columns.join(" || ' ' || ")}))`;
  return [input.first_name, input.last_name].flatMap((name) => {
    if (!name) return [];
    const letters = requiredWords(name).replaceAll(' ', '');
    return [`${text} like ${literal(`%${[...letters].join('%')}%`)}`];
  });
}

/** With no surname delimiter, allow a multiword surname but never reuse a given name as part of it. */
export function parishMatches(index: Index, row: Row, input: RecordQuery) {
  const first = input.first_name && requiredWords(input.first_name);
  const last = input.last_name && requiredWords(input.last_name).replaceAll(' ', '');
  return index.parties.some((p) => {
    if (!('name' in p)) return false;
    const name = cell(row, p.name);
    if (!name) return false;
    const words = foldWords(name);
    if (first && !`${words} `.startsWith(`${first} `)) return false;
    if (!last) return true;
    const rest = first ? words.slice(first.length + 1) : words;
    let tail = '';
    for (const part of rest.split(' ').reverse()) {
      tail = part + tail;
      if (tail.length >= last.length) return tail === last;
    }
    return false;
  });
}

/** The index repeats the principal under acname, sometimes with a different spelling. */
export function parishPeople(row: Row, persons: GenealogyRecord['persons']) {
  const event = cell(row, 'acevent')?.toLowerCase();
  const principalRole =
    event === 'marriage'
      ? 'groom'
      : event === 'baptism'
        ? 'child'
        : event === 'burial'
          ? 'decedent'
          : 'principal';
  const named = persons.filter(
    (p) => p.role !== 'principal' || !persons.some((other) => other.role === principalRole),
  );
  for (const person of named) {
    if (person.role === 'principal') person.role = principalRole;
    if (event === 'marriage' && (person.role === 'father' || person.role === 'mother'))
      person.role += ' of groom';
  }
  const role = event === 'baptism' ? 'godparent' : 'witness';
  for (let n = 1; n <= 6; n++) {
    const name = cell(row, `acname${n}`);
    if (name) named.push({ name, role });
  }
  return { record_type: event ?? 'parish register', persons: named };
}
