/**
 * @fileoverview Person names for matching. Keep the source text separate from search terms and folded tokens.
 * @module services/genealogy/match-name
 */
import type { FieldComparison } from './match-compare.js';
import { foldSurname, foldWords, surnameSuffixes } from './name-folding.js';

/** Search with the original spelling and compare with the folded tokens. */
export interface ComparableName {
  given: string[];
  givenText?: string | undefined;
  preferred?: string[] | undefined;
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

const multiWordParticles: readonly string[] = [
  'VAN DER',
  'VAN DEN',
  'VAN DE',
  'VAN HET',
  'VAN T',
  'VON DER',
  'DE LA',
  'DE LE',
  'OP DE',
  'OP DEN',
  'IN T',
  'IN HET',
  'AAN DE',
  'AAN DEN',
  'UIT DE',
  'UIT DEN',
];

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
]);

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
  if (
    words.length >= 3 &&
    (suffixes.has(tail) || (nobleTitles.has(tail) && last.startsWith('(') && last.endsWith(')')))
  ) {
    words.pop();
    const before = words.at(-1) ?? '';
    if (before.endsWith(',')) {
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
  if (
    words.length > 3 &&
    multiWordParticles.includes(`${folded[start - 2]} ${folded[start - 1]}`)
  ) {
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
  const surnames = distinctNames(parts.surnames ?? []);
  const preferred = distinctNames(parts.preferred ?? []).flatMap(splitGivenTokens);
  const raw = parts.raw?.trim() || [givenText, surnames[0]].filter(Boolean).join(' ').trim();
  if (!given.length && !surnames.length) return undefined;
  return {
    raw,
    given,
    givenText: givenText || undefined,
    surnames,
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

/** Open Archives places noble titles alongside particles in PersonNamePrefixLastName. */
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
    const surname = [prefix, str('PersonNameLastName')].filter(Boolean).join(' ');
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

  const subSurnames = new Set(subject.surnames.map(foldSurname).filter(Boolean));
  const recSurnames = new Set(record.surnames.map(foldSurname).filter(Boolean));
  const bothHaveSurnames = subSurnames.size > 0 && recSurnames.size > 0;
  if (bothHaveSurnames && subSurnames.isDisjointFrom(recSurnames)) {
    return {
      field,
      status: 'conflicts',
      subject: subject.raw,
      record: record.raw,
      note: 'Surnames do not match.',
    };
  }

  if (subject.given.length > 0 && record.given.length > 0) {
    let match = givenTokensMatch(subject.given, record.given);
    const preferred = !match.agrees;
    if (preferred) {
      for (const alt of subject.preferred ?? []) {
        match = givenTokensMatch([alt], record.given);
        if (match.agrees) break;
      }
    }
    if (!match.agrees) {
      for (const alt of record.preferred ?? []) {
        match = givenTokensMatch(subject.given, [alt]);
        if (match.agrees) break;
      }
    }
    if (match.agrees) {
      const notes: string[] = [];
      if (preferred) notes.push('Matched on recorded preferred or alternate given name.');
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

  return {
    field,
    status: 'agrees',
    subject: subject.raw,
    record: record.raw,
    note: 'Matched on surname; given name absent on one side.',
  };
}
