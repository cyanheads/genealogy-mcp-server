/**
 * @fileoverview Person names for matching. Keep the source text separate from search terms and folded tokens.
 * @module services/genealogy/match-name
 */
import type { FieldComparison } from './match-compare.js';
import { foldSurname, foldWords, surnameSuffixes } from './name-folding.js';

/** Search with the original spelling and compare with the folded tokens. */
export interface ComparableName {
  alternateSurnames?: string[] | undefined;
  given: string[];
  givenText?: string | undefined;
  preferred?: string[][] | undefined;
  raw: string;
  surnames: string[];
}

const titlePrefixes = new Set([
  'DS',
  'DR',
  'MR',
  'MRS',
  'MS',
  'IR',
  'PROF',
  'REV',
  'SIR',
  'LADY',
  'HON',
  'JR',
  'SR',
]);

const threeWordParticles = new Set(['VON UND ZU']);

const multiWordParticles = new Set([
  'VAN DER',
  'VAN DEN',
  'VAN DE',
  'VAN HET',
  'VAN T',
  'VON DER',
  'VON DEM',
  'VON DEN',
  'DE LA',
  'DE LE',
  'DE LOS',
  'DE LAS',
  'OP DE',
  'OP DEN',
  'IN T',
  'IN HET',
  'AAN DE',
  'AAN DEN',
  'UIT DE',
  'UIT DEN',
]);

const singleWordParticles = new Set([
  'VAN',
  'VON',
  'DE',
  'DEN',
  'DER',
  'DES',
  'TEN',
  'TER',
  'TE',
  'DEL',
  'DELLA',
  'DI',
  'DA',
  'DU',
  'LA',
  'LE',
  'LES',
  'ST',
  'VANDER',
  'VANDEN',
  'AF',
  'AV',
  'ZU',
  'ZUM',
  'ZUR',
]);

const trailingSingleParticles = new Set(
  [...singleWordParticles].filter((particle) => particle !== 'ST'),
);

const elidedParticlePattern = /^[dl]['’`]$/iu;
const elidedLPattern = /^l['’`]$/iu;
const formerSurnameMarker =
  /^(?:(?:o\.\s*s|f\.\s*d)\.\s*|(?:ent|geb|f|g)\.\s*|(?:ent|geb|n(?:ée|e\u0301e|ee)|genannt|egentligen)\s+)/iu;

const nobleTitles = new Set([
  'BARON',
  'BARONES',
  'BARONESSE',
  'BARONESS',
  'JONKHEER',
  'JONKVROUW',
  'JHR',
  'JKVR',
  'FREULE',
  'GRAAF',
  'GRAVIN',
]);

function isParticleWord(word: string): boolean {
  return elidedParticlePattern.test(word) || trailingSingleParticles.has(foldWords(word));
}

function startsWithSurnameParticle(words: readonly string[]): boolean {
  const first = words[0];
  if (!first) return false;
  const firstFolded = foldWords(first);
  if (singleWordParticles.has(firstFolded) || elidedParticlePattern.test(first)) return true;
  const second = words[1];
  if (!second) return false;
  return multiWordParticles.has(`${firstFolded} ${foldWords(second)}`);
}

/** Reject digit-bearing date notes such as `(f. 1850)` or `(geb. 1885)` when extracting alternate surnames. */
function isAlternateSurnameText(value: string): boolean {
  return /\p{L}/u.test(value) && !/\d/u.test(value) && Boolean(foldSurname(value));
}

/** Extract explicitly marked parenthesized former/variant surnames in a single linear pass. */
function extractParenthesizedAlternates(surname: string): {
  alternates: string[];
  primary: string;
} {
  const trimmed = surname.trim();
  if (!trimmed.includes('(')) return { primary: trimmed, alternates: [] };
  const openStack: number[] = [];
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '(') {
      openStack.push(i);
    } else if (ch === ')' && openStack.length > 0) {
      const open = openStack.pop();
      if (open === undefined) continue;
      while (spans.length > 0 && (spans.at(-1)?.[0] ?? -1) > open) spans.pop();
      spans.push([open, i]);
    }
  }
  if (!spans.length) return { primary: trimmed, alternates: [] };

  const alternates: string[] = [];
  const removed: Array<[number, number]> = [];
  for (const [open, close] of spans) {
    const inner = trimmed.slice(open + 1, close).trim();
    const parts = inner.split(';');
    const firstPart = parts[0]?.trim() ?? '';
    const firstMatch = formerSurnameMarker.exec(firstPart);
    if (!firstMatch) continue;
    const extracted: string[] = [];
    const firstAlt = firstPart.slice(firstMatch[0].length).trim();
    if (isAlternateSurnameText(firstAlt)) extracted.push(firstAlt);
    for (let idx = 1; idx < parts.length; idx++) {
      const piece = parts[idx]?.trim() ?? '';
      const marker = formerSurnameMarker.exec(piece);
      const alt = (marker ? piece.slice(marker[0].length) : piece).trim();
      if (isAlternateSurnameText(alt)) extracted.push(alt);
    }
    if (extracted.length > 0) {
      alternates.push(...extracted);
      removed.push([open, close]);
    }
  }
  if (!removed.length) return { primary: trimmed, alternates: [] };

  const chunks: string[] = [];
  let cursor = 0;
  for (const [open, close] of removed) {
    chunks.push(trimmed.slice(cursor, open));
    cursor = close + 1;
  }
  chunks.push(trimmed.slice(cursor));
  const primary = chunks.join(' ').replace(/\s+/gu, ' ').trim();
  return { primary, alternates };
}

/** Move a trailing particle (with or without comma) to the front when a base surname word precedes it. */
function reorderTrailingParticle(surname: string): string {
  const trimmed = surname.trim();
  if (!trimmed) return '';
  const tokens = trimmed.replaceAll(',', ' , ').split(/\s+/u).filter(Boolean);
  for (const len of [3, 2, 1] as const) {
    if (tokens.length <= len) continue;
    const tail = tokens.slice(tokens.length - len);
    if (tail.includes(',')) continue;
    let isParticle = false;
    if (len === 3) {
      isParticle = threeWordParticles.has(tail.map(foldWords).join(' '));
    } else if (len === 2) {
      const first = foldWords(tail[0] ?? '');
      const second = tail[1] ?? '';
      isParticle =
        multiWordParticles.has(`${first} ${foldWords(second)}`) ||
        (first === 'DE' && elidedLPattern.test(second));
    } else {
      isParticle = isParticleWord(tail[0] ?? '');
    }
    if (!isParticle) continue;
    const base = tokens.slice(0, tokens.length - len);
    if (base.at(-1) === ',') base.pop();
    if (!base.some((tok) => tok !== ',' && !isParticleWord(tok))) continue;
    return [...tail, ...base].join(' ');
  }
  return trimmed;
}

/** Strip a trailing `, <nobleTitle>` or `(<nobleTitle>)` from an archive surname field. */
function stripTrailingNobleTitleFromSurname(value: string): string {
  const trimmed = value.trim();
  const comma = trimmed.lastIndexOf(',');
  if (comma > 0) {
    const tail = foldWords(trimmed.slice(comma + 1).replaceAll('.', ''));
    if (nobleTitles.has(tail)) {
      const base = trimmed.slice(0, comma).trim();
      if (base) return base;
    }
  }
  if (trimmed.endsWith(')')) {
    const open = trimmed.lastIndexOf('(');
    if (open > 0) {
      const tail = foldWords(trimmed.slice(open + 1, -1).replaceAll('.', ''));
      if (nobleTitles.has(tail)) {
        const base = trimmed.slice(0, open).trim();
        if (base) return base;
      }
    }
  }
  return trimmed;
}

function withoutTitles(text: string) {
  return text
    .split(/\s+/u)
    .filter((word) => {
      const key = foldWords(word);
      return !titlePrefixes.has(key) && !nobleTitles.has(key);
    })
    .join(' ');
}

/** Baron and Graaf also occur alone in the given-name column of civil indexes. */
function givenWithoutTitles(text: string) {
  return nobleTitles.has(foldWords(text)) ? text : withoutTitles(text);
}

const suffixes = new Set<string>(surnameSuffixes);

/** Parse a flat name while preserving ambiguous final surnames such as Baron or Graaf. */
export function parseFlatName(
  raw: string | undefined,
  source: 'index' | 'unstructured' = 'unstructured',
): ComparableName | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return;
  const words = trimmed.replaceAll(',', ', ').split(/\s+/u);
  const last = words.at(-1) ?? '';
  const tail = foldWords(last.replaceAll('.', ''));
  const before = words.at(-2) ?? '';
  const afterComma = before.endsWith(',');
  const prefixEnd = before === ',' ? words.length - 2 : words.length - 1;
  const prefixWords = afterComma ? words.slice(0, prefixEnd) : [];
  const postCommaTitle =
    source !== 'index' &&
    nobleTitles.has(tail) &&
    afterComma &&
    prefixWords.filter((word) => word !== ',').length >= 2 &&
    (!startsWithSurnameParticle(prefixWords) ||
      prefixWords.some((word, idx) => idx < prefixWords.length - 1 && word.includes(',')));
  if (
    (words.length >= 3 &&
      (suffixes.has(tail) ||
        (nobleTitles.has(tail) && last.startsWith('(') && last.endsWith(')')))) ||
    postCommaTitle
  ) {
    words.pop();
    if (afterComma) {
      words.pop();
      if (before.length > 1) words.push(before.slice(0, -1));
    }
  }
  const text = words.join(' ');
  // An index can explicitly record Baron or Graaf as a given name alongside other given names.
  const given = (value: string) => (source === 'index' ? value : givenWithoutTitles(value));
  const comma = text.indexOf(',');
  if (comma > 0) {
    return buildStructuredName({
      first: given(text.slice(comma + 1).trim()),
      surnames: [text.slice(0, comma)],
      raw: trimmed,
    });
  }
  if (words.length === 1) return buildStructuredName({ first: text, raw: trimmed });
  const folded = words.map(foldWords);
  let start = words.length - 1;
  if (words.length > 3 && multiWordParticles.has(`${folded[start - 2]} ${folded[start - 1]}`)) {
    start -= 2;
  } else if (singleWordParticles.has(folded[start - 1] ?? '')) {
    start--;
  }
  return buildStructuredName({
    first: given(words.slice(0, start).join(' ')),
    surnames: [words.slice(start).join(' ')],
    raw: trimmed,
  });
}

function isTokenPrefix(prefix: readonly string[], full: readonly string[]): boolean {
  return prefix.length <= full.length && prefix.every((token, index) => full[index] === token);
}

function distinctPreferred(
  values: readonly (string | undefined)[],
  given: readonly string[],
): string[][] {
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const value of values) {
    const tokens = splitGivenTokens(value);
    if (!tokens.length || isTokenPrefix(tokens, given)) continue;
    const key = tokens.join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tokens);
  }
  return out;
}

/** Build a ComparableName from structured name fields without guessing boundaries. */
export function buildStructuredName(parts: {
  first?: string | undefined;
  middle?: string | undefined;
  surnames?: readonly (string | undefined)[] | undefined;
  preferred?: readonly (string | undefined)[] | undefined;
  raw?: string | undefined;
}): ComparableName | undefined {
  const givenText = [parts.first, parts.middle].filter(Boolean).join(' ').trim();
  const given = splitGivenTokens(givenText);
  const rawSurnames = distinctNames(parts.surnames ?? []);
  const primaryList: string[] = [];
  const altList: string[] = [];
  for (const entry of rawSurnames) {
    const { primary, alternates } = extractParenthesizedAlternates(entry);
    if (primary) primaryList.push(reorderTrailingParticle(primary));
    for (const alt of alternates) altList.push(reorderTrailingParticle(alt));
  }
  const surnames = distinctNames(primaryList);
  const primaryKeys = new Set(surnames.map(foldSurname).filter(Boolean));
  const alternateSurnames = distinctNames(altList).filter(
    (alt) => !primaryKeys.has(foldSurname(alt)),
  );
  const preferred = distinctPreferred(parts.preferred ?? [], given);
  const raw = parts.raw?.trim() || [givenText, rawSurnames[0]].filter(Boolean).join(' ').trim();
  if (!given.length && !surnames.length && !alternateSurnames.length) return undefined;
  return {
    raw,
    given,
    givenText: givenText || undefined,
    surnames,
    ...(alternateSurnames.length ? { alternateSurnames } : {}),
    ...(preferred.length ? { preferred } : {}),
  };
}

function splitGivenTokens(text: string | undefined): string[] {
  if (!text) return [];
  return foldWords(text)
    .split(' ')
    .filter((token) => token.length > 0 && !titlePrefixes.has(token));
}

/** Keep the first spelling of each folded name in search order. */
export function distinctNames(values: readonly (string | undefined)[], limit = Infinity): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    const key = foldSurname(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= limit) break;
  }
  return out;
}

/** Extract the first given token and primary surname for concise search queries. */
export function firstGivenAndSurname(name: ComparableName | undefined): {
  firstGiven?: string | undefined;
  surname?: string | undefined;
} {
  if (!name) return {};
  return { firstGiven: name.givenText?.split(/\s+/u, 1)[0], surname: name.surnames[0] };
}

/** Open Archives places noble titles alongside particles in PersonNamePrefixLastName or after a comma in PersonNameLastName. */
export function archiveName(parts: unknown, raw: string | undefined) {
  if (parts && typeof parts === 'object' && !Array.isArray(parts)) {
    const str = (key: string) => {
      const value: unknown = Reflect.get(parts, key);
      return typeof value === 'string' ? value.trim() : '';
    };
    const first = givenWithoutTitles(
      [str('PersonNameFirstName'), str('PersonNamePatronym')].filter(Boolean).join(' '),
    );
    const prefix = withoutTitles(str('PersonNamePrefixLastName'));
    const last = stripTrailingNobleTitleFromSurname(str('PersonNameLastName'));
    const surname = [prefix, last].filter(Boolean).join(' ');
    const name = buildStructuredName({ first, surnames: [surname], raw });
    if (name) return name;
  }
  return parseFlatName(raw);
}

/** Preserve vowel distinctions, initial h and final long vowels. Only compare full tokens. */
function spellingKey(token: string) {
  return token
    .replaceAll('PH', 'F')
    .replaceAll('Z', 'S')
    .replaceAll('IJ', 'Y')
    .replace(/CH(?=[RL]|[AEIOU][RLT])|CK|^C(?=L)|C(?=[AOU]|$)|Q/gu, 'K')
    .replace(/(?<=[BDGKLNRT])H|(?<=[AEIOU])H(?![AEIOU])/gu, '')
    .replace(/([BCDFGHJKLMNPQRSTVWXZ])\1/gu, '$1')
    .replace(/([AEO])\1(?=.)/gu, '$1');
}

function givenTokensMatch(a: readonly string[], b: readonly string[]) {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  let initial = false;
  let spelling = false;
  let cursor = 0;
  for (const token of shorter) {
    let key: string | undefined;
    for (;;) {
      const candidate = longer[cursor++];
      if (!candidate) return { agrees: false };
      if (candidate === token) break;
      if (
        (token.length === 1 && candidate.startsWith(token)) ||
        (candidate.length === 1 && token.startsWith(candidate))
      ) {
        initial = true;
        break;
      }
      // Short tokens include abbreviations and distinct names such as Eliz/Ellis and Bela/Bella.
      if (token.length >= 5 && candidate.length >= 5) {
        key ??= spellingKey(token);
        if (key === spellingKey(candidate)) {
          spelling = true;
          break;
        }
      }
      // Only a middle name may be omitted.
      if (cursor === 1) return { agrees: false };
    }
  }
  return { agrees: true, spelling, initial };
}

/** Compare two person names across accents, Dutch particles, middle names, and alternate surnames. */
export function compareNames(
  field: 'name' | 'father' | 'mother' | 'spouse' | 'child',
  subject: ComparableName | undefined,
  record: ComparableName | undefined,
): FieldComparison | undefined {
  if (!subject && !record) return undefined;
  if (!subject) return { field, status: 'not_recorded', record: record?.raw };
  if (!record) return { field, status: 'not_recorded', subject: subject.raw };

  const subPrimary = new Set(subject.surnames.map(foldSurname).filter(Boolean));
  const subAlt = new Set((subject.alternateSurnames ?? []).map(foldSurname).filter(Boolean));
  const recPrimary = new Set(record.surnames.map(foldSurname).filter(Boolean));
  const recAlt = new Set((record.alternateSurnames ?? []).map(foldSurname).filter(Boolean));
  const bothHaveSurnames =
    (subPrimary.size > 0 || subAlt.size > 0) && (recPrimary.size > 0 || recAlt.size > 0);
  let matchedAlternateSurname = false;
  if (bothHaveSurnames && subPrimary.isDisjointFrom(recPrimary)) {
    const altMatch =
      !subPrimary.isDisjointFrom(recAlt) ||
      !subAlt.isDisjointFrom(recPrimary) ||
      !subAlt.isDisjointFrom(recAlt);
    if (!altMatch) {
      return {
        field,
        status: 'conflicts',
        subject: subject.raw,
        record: record.raw,
        note: 'Surnames do not match.',
      };
    }
    matchedAlternateSurname = true;
  }

  if (subject.given.length > 0 && record.given.length > 0) {
    let match = givenTokensMatch(subject.given, record.given);
    const preferred = !match.agrees;
    if (preferred) {
      for (const alt of subject.preferred ?? []) {
        match = givenTokensMatch(alt, record.given);
        if (match.agrees) break;
      }
    }
    if (!match.agrees) {
      for (const alt of record.preferred ?? []) {
        match = givenTokensMatch(subject.given, alt);
        if (match.agrees) break;
      }
    }
    if (match.agrees) {
      const notes: string[] = [];
      if (preferred) notes.push('Matched on recorded preferred or alternate given name.');
      if (matchedAlternateSurname) notes.push('Matched on recorded former or variant surname.');
      if (!bothHaveSurnames) notes.push('Matched on given name; surname absent on one side.');
      if (match.initial) notes.push('Given name matches by initial.');
      if (match.spelling) notes.push('Given name spelled differently.');
      return {
        field,
        status: 'agrees',
        subject: subject.raw,
        record: record.raw,
        ...(notes.length && { note: notes.join(' ') }),
      };
    }
    return {
      field,
      status: 'conflicts',
      subject: subject.raw,
      record: record.raw,
      note: 'Given names differ.',
    };
  }

  const notes = ['Matched on surname; given name absent on one side.'];
  if (matchedAlternateSurname) notes.unshift('Matched on recorded former or variant surname.');
  return {
    field,
    status: 'agrees',
    subject: subject.raw,
    record: record.raw,
    note: notes.join(' '),
  };
}
