/**
 * @fileoverview Compare names and places across sources that differ in accents, case, spacing and punctuation.
 * @module services/genealogy/name-folding
 */
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';

const nonNfdLatin: ReadonlyArray<readonly [RegExp, string]> = [
  [/Ø/gu, 'O'],
  [/ø/gu, 'o'],
  [/Ł/gu, 'L'],
  [/ł/gu, 'l'],
  [/[ĐÐ]/gu, 'D'],
  [/[đð]/gu, 'd'],
  [/Æ/gu, 'AE'],
  [/æ/gu, 'ae'],
  [/Œ/gu, 'OE'],
  [/œ/gu, 'oe'],
  [/Þ/gu, 'TH'],
  [/þ/gu, 'th'],
  [/[ßẞ]/gu, 'ss'],
];
/** Expand Latin letters that Unicode decomposition leaves intact, preserving all other scripts. */
export function expandLatin(value: string): string {
  if (/^[ -~]*$/u.test(value)) return value;
  let out = value;
  for (const [pattern, replacement] of nonNfdLatin) out = out.replace(pattern, replacement);
  return out;
}

/** Uppercase text without accents, as `upper(unaccent(...))` gives it on the portal. */
export function foldLatin(value: string): string {
  if (/^[ -~]*$/u.test(value)) return value.toUpperCase();
  // Marks are dropped before NFD as well as after, which keeps the fold linear in the caller's text.
  return expandLatin(value)
    .replace(/\p{M}/gu, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase();
}
/** A surname without case, accents, spaces or punctuation. */
export function foldSurname(value: string): string {
  return foldLatin(value).replace(/['’`\-.,\s]/gu, '');
}
export const surnameSuffixes = ['JR', 'SR', 'II', 'III', 'IV'] as const;
/** Text as uppercase, unaccented words split by single spaces. Punctuation and wildcards become spaces. */
export function foldWords(value: string) {
  return foldLatin(value)
    .replace(/['’`·]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** `foldWords` of caller text that must hold at least one letter or digit. */
export function requiredWords(value: string, field?: string) {
  const words = foldWords(value);
  if (!words)
    throw invalidParams(`${field ?? 'Each name or place'} needs at least one letter or digit.`, {
      reason: 'empty_term',
      ...(field && { field }),
    });
  return words;
}

/** Reject empty structured terms before a provider can silently ignore a filter. */
export function requireSearchTerms<K extends string>(
  query: Partial<Record<K, string | undefined>>,
  ...fields: K[]
) {
  for (const field of fields) {
    const term = query[field];
    if (term !== undefined) requiredWords(term, field);
  }
}

/** `requiredWords` with each apostrophe read as a space, so `O'Brien` is two words. */
export function spacedWords(value: string) {
  return requiredWords(value.replace(/['’`]/gu, ' '));
}

/** The comma-separated parts of a place that hold words, or the whole text when none does. */
export function commaParts(place: string): string[] {
  const parts = place.split(',').filter((part) => foldWords(part));
  return parts.length ? parts : [place];
}

/**
 * Whether a surname-first whole name (`SMITH, JOHN` or `SMITH JOHN`) matches the caller's names. Without
 * a comma the surname can be the first word or several, so `VAN DYKE JOHN` matches Van Dyke and Van.
 */
export function matchesWholeName(
  text: string,
  names: { first_name?: string | undefined; last_name?: string | undefined },
) {
  const comma = text.indexOf(',');
  const words = foldWords(text).split(' ');
  const surnameWords = comma > 0 ? foldWords(text.slice(0, comma)).split(' ').length : undefined;
  const last = names.last_name && foldWords(names.last_name).replaceAll(' ', '');
  const first = names.first_name && foldWords(names.first_name);
  const surnames = last && new Set([last, ...surnameSuffixes.map((suffix) => `${last}${suffix}`)]);
  for (let split = surnameWords ?? 1; split <= (surnameWords ?? words.length); split++) {
    const given = `${words.slice(split).join(' ')} `;
    if (
      (!surnames || surnames.has(words.slice(0, split).join(''))) &&
      (!first || given.startsWith(`${first} `))
    )
      return true;
  }
  return false;
}

/** Particles a surname can be written with, apart (`VAN DEN BROECK`) or joined (`VANDENBROECK`). */
const particles =
  'O,MC,MAC,FITZ,ST,D,DE,DEL,DE LA,DELLA,DES,DI,DA,DU,L,LA,LE,LES,VAN,VAN DE,VAN DEN,VAN DER,VON,VON DER,TEN,TER'
    .split(',')
    .map((spaced) => ({ spaced, joined: spaced.replaceAll(' ', '') }));

/**
 * The ways a surname can be spaced, for an upstream that matches words: as typed, joined, and split
 * after each particle it can start with. `O'Brien` gives `O BRIEN` and `OBRIEN`.
 */
export function surnameSpacings(surname: string): string[] {
  const typed = spacedWords(surname);
  const joined = typed.replaceAll(' ', '');
  const split = particles.flatMap((particle) => {
    const rest = joined.slice(particle.joined.length);
    return joined.startsWith(particle.joined) && rest.length >= 3
      ? `${particle.spaced} ${rest}`
      : [];
  });
  return [...new Set([typed, joined, ...split])];
}

/**
 * A test for surname fields that hold a name as whole words, in any spacing: `DE SALLE ou DESALLE`
 * matches De Salle, Desalle and Salle, and `RESTIAU(X)` matches Restiau and Restiaux.
 */
export function surnameMatcher(surname: string) {
  const target = requiredWords(surname).replaceAll(' ', '');
  return (field: string) => {
    const words = foldWords(field).split(' ');
    return words.some((_, start) => {
      let run = '';
      for (let end = start; end < words.length && run.length < target.length; end++)
        run += words[end];
      return run === target;
    });
  };
}

/** A test for given-name fields that equal a name or start with it as whole words. */
export function givenNameMatcher(given: string) {
  const target = `${requiredWords(given)} `;
  return (field: string) => `${foldWords(field)} `.startsWith(target);
}

/** A test for texts that contain a phrase as whole words. */
export function phraseMatcher(phrase: string) {
  const target = ` ${requiredWords(phrase)} `;
  return (text: string) => ` ${foldWords(text)} `.includes(target);
}
