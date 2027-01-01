/**
 * @fileoverview SoQL predicates for names, places and years. Caller text reaches a query only through here.
 * @module services/socrata/soql
 */
import {
  foldLatin,
  foldSurname,
  requiredWords,
  surnameSuffixes,
} from '../genealogy/name-folding.js';

export function literal(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}
/** A column equal to a value, ignoring case. */
export function matches(column: string, value: string) {
  return `upper(${column}) = ${literal(value.trim().toUpperCase())}`;
}
const suffixPatterns = ['% JR', '% JR.', '% SR', '% SR.', '% II', '% III', '% IV'] as const;
const asciiLetters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

function foldSurnameColumn(column: string) {
  return `replace(replace(replace(replace(replace(replace(replace(unaccent(upper(${column})),'''',''),'’',''),'\`',''),'-',''),'.',''),',',''),' ','')`;
}

/**
 * A surname column equal to a name, ignoring accents, spaces, punctuation and a trailing suffix. The
 * folded comparison reads the whole column, so a cheap test runs first: the name's letters in order,
 * which every folded match contains.
 */
export function matchesSurname(column: string, surname: string, prefixColumn?: string) {
  const trimmed = surname.trim();
  const folded = foldSurname(trimmed);
  if (!folded) return matches(column, trimmed);
  const fCol = foldSurnameColumn(column);
  const inOrder = `%${(folded.match(/[\p{L}\p{N}]/gu) ?? []).join('%')}%`;
  const targets = [folded, ...surnameSuffixes.map((s) => `${folded}${s}`)].map(literal).join(', ');
  const suffixEnds = suffixPatterns
    .map((pat) => `upper(${column}) like ${literal(pat)}`)
    .join(' OR ');
  /**
   * A second letter may follow punctuation. Reject only a different initial ASCII capital.
   * Padding, accents and punctuation at the start still need the full comparison.
   */
  const initial = folded[0];
  const guard =
    prefixColumn && initial && /^[A-Z]$/u.test(initial)
      ? `substring(${prefixColumn},1,1) not in (${asciiLetters
          .filter((letter) => letter !== initial)
          .map(literal)
          .join(',')}) AND `
      : '';
  const base = `${guard}(unaccent(upper(${column})) like ${literal(inOrder)} AND ${fCol} in (${targets}) AND (${fCol} = ${literal(folded)} OR ${suffixEnds}))`;
  const rawUpper = trimmed.toUpperCase();
  if (rawUpper !== foldLatin(trimmed))
    return `(${base} OR upper(${column}) = ${literal(rawUpper)})`;
  return base;
}

/** Rows whose whole-name column starts with a surname. `matchesWholeName` then decides each one. */
export function startsWithSurname(column: string, surname: string) {
  return `${foldSurnameColumn(column)} like ${literal(`${requiredWords(surname).replaceAll(' ', '')}%`)}`;
}

function givenNameClause(normalized: string, value: string) {
  const term = literal(`${value} `);
  // SoQL starts_with treats percent and underscore in its argument as wildcards.
  return `(${normalized} = ${literal(value)} OR substring(${normalized},1,length(${term})) = ${term})`;
}

/** A given-name column that equals a name or starts with it as a whole word. */
export function matchesGivenName(column: string, name: string) {
  const trimmed = name.replace(/\p{Pd}/gu, ' ').trim();
  const folded = foldLatin(trimmed.replace(/[’‘]/gu, "'"));
  const rawUpper = trimmed.toUpperCase();
  const normalized = `replace(upper(trim(${column})),'-',' ')`;
  const primary = givenNameClause(normalized, folded);
  if (rawUpper !== folded) return `(${primary} OR ${givenNameClause(normalized, rawUpper)})`;
  return primary;
}

const droppedMarks = ["''", '’', '`', '·'];
const wordBreaks = ['\u00a0', ',', '.', '-', '_', '/', '(', ')', ';', '"'];

/**
 * Columns as one run of uppercase, unaccented words with a space on both ends. A bar separates the
 * columns, so a phrase never matches across two of them.
 */
function wordsOf(columns: readonly string[]) {
  let words = columns.map((column) => `coalesce(${column},'')`).join(` || ' | ' || `);
  words = `upper(unaccent(' ' || ${words} || ' '))`;
  for (const mark of droppedMarks) words = `replace(${words},'${mark}','')`;
  for (const mark of wordBreaks) words = `replace(${words},'${mark}',' ')`;
  return `replace(replace(${words},'  ',' '),'  ',' ')`;
}

/** Columns containing one of the values as whole words. */
export function containsWords(columns: readonly string[], values: readonly string[]) {
  const words = wordsOf(columns);
  const terms = [...new Set(values.map((value) => requiredWords(value)))];
  return `(${terms.map((term) => `${words} like ${literal(`% ${term} %`)}`).join(' OR ')})`;
}

/** A column that starts with the value as whole words. */
export function startsWithWords(column: string, value: string) {
  return `${wordsOf([column])} like ${literal(` ${requiredWords(value)} %`)}`;
}

function fourDigitYearPredicate(expr: string, lo: string, hi: string) {
  const digits = [1, 2, 3, 4]
    .map((n) => `substring(${expr},${n},1) between '0' and '9'`)
    .join(' AND ');
  return `(${expr} between ${literal(lo)} and ${literal(hi)} AND ${digits})`;
}

/** A US text date (`03/04/1900`, `04/1900` or `1900`) whose year falls in the range. */
export function birthDateYearPredicate(column: string, lo: string, hi: string) {
  const trimmed = `trim(${column})`;
  return `((length(${trimmed}) = 10 AND ${fourDigitYearPredicate(`substring(${trimmed},7,4)`, lo, hi)}) OR (length(${trimmed}) = 7 AND ${fourDigitYearPredicate(`substring(${trimmed},4,4)`, lo, hi)}) OR (length(${trimmed}) = 4 AND ${fourDigitYearPredicate(trimmed, lo, hi)}))`;
}
