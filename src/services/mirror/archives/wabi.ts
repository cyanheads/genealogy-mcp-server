/**
 * @fileoverview Western Australian Biographical Index transcriptions and numbered continuations.
 * @module services/mirror/archives/wabi
 */
import { historicalCutoffYear } from '../../genealogy/records.js';
import { monthAndDay } from '../../genealogy/source-date.js';
import { csvRows } from '../csv-rows.js';
import { SourceIdentityError } from '../download.js';
import type { SourceStoreHook } from '../mirror-snapshot.js';
import { bufferCheckedFile } from '../mirror-sync.js';
import { surnameIndex } from '../name-tokens.js';
import type { ProjectedRow } from '../project-row.js';
import type { RowReader } from '../row-reader.js';
import { dated, present, wordsIndex } from '../row-reader.js';
import { zipMember } from '../zip-member.js';

type Fields = Record<string, string>;
const labels = new Map([
  ['b', 'birth'],
  ['bn', 'birth'],
  ['born', 'birth'],
  ['bp', 'baptism'],
  ['bapt', 'baptism'],
  ['d', 'death'],
  ['died', 'death'],
  ['arr', 'arrival'],
  ['arrived', 'arrival'],
  ['m', 'marriage'],
  ['married', 'marriage'],
]);
const nonNames = new Set([
  'GENERAL',
  'INFORMATION',
  'SEE',
  'CHILDREN',
  'CHD',
  'FAMILY',
  'NOTE',
  'NOTES',
  'CONT',
  'CONTINUED',
  'RC',
  'CE',
  'WA',
  'MR',
  'MRS',
  'MISS',
  'NO',
  'UNKNOWN',
  'ALSO',
  'ALIAS',
]);
const stop = new Set([
  'Son',
  'Dtr',
  'Daughter',
  'Wife',
  'Husband',
  'Arr',
  'Arrived',
  'Born',
  'Married',
  'Died',
  'Buried',
  'Children',
  'Chd',
  'Widow',
  'Farmer',
  'Labourer',
  'Employed',
  'Dep',
  'Departed',
  'Left',
  'Per',
  'To',
  'From',
  'In',
  'At',
  'Of',
  'See',
  'Lost',
  'Listed',
  'Police',
  'Sailor',
  'Pearler',
  'Joined',
  'Appl',
  'Prospector',
  'Overseer',
  'Seaman',
  'Mariner',
  'Settler',
  'Convict',
  'Expiree',
  'Pensioner',
  'Fremantle',
  'Perth',
  'Albany',
  'York',
  'Bunbury',
  'Geraldton',
  'Northam',
  'Guildford',
  'Toodyay',
]);
const titles = new Set(['Mr', 'Mrs', 'Miss', 'Rev', 'Dr', 'Capt', 'Sgt', 'Pte', 'Sister']);
const crossedOutPrefix =
  /^(?:[[{(]\s*(?:this\s+card\s+is\s+)?crossed\s*out\s*[\]})]|crossed\s*out[.:])\s*/iu;
const surnameParticle = /^(?:(?:Mc|Mac|Le) ?|(?:O|D)[’'] |(?:De|Du|La|Van|Von|St\.?|San) )/u;
const mixedSurnameRe =
  /^((?:(?:Mc|Mac|Le) ?|(?:O|D)[’']|(?:De|Du|La|Van|Von|St\.?|San) )?\p{Lu}[\p{Ll}’'-]+(?:\(\p{Ll}{1,3}\)[\p{Ll}’'-]*)?)/u;
const parenTitlePrefix =
  /^\(\s*(?:Dr|Mrs|Mr|Miss|Rev|Capt|Pte|Sgt|Herr|Indistinguishable)\.?\s*\)[.,]?\s*/iu;

interface ParsedSurname {
  display: string;
  length: number;
  variants: string[];
}

function expandSurname(raw: string): { display: string; variants: string[] } {
  const segments: Array<{ optional: boolean; text: string }> = [];
  let pos = 0;
  while (pos < raw.length) {
    const open = raw.indexOf('(', pos);
    if (open < 0) {
      segments.push({ optional: false, text: raw.slice(pos) });
      break;
    }
    const close = raw.indexOf(')', open + 1);
    if (close < 0) {
      segments.push({ optional: false, text: raw.slice(pos) });
      break;
    }
    if (open > pos) segments.push({ optional: false, text: raw.slice(pos, open) });
    segments.push({ optional: true, text: raw.slice(open + 1, close) });
    pos = close + 1;
  }

  const optionalIndices = segments.flatMap((seg, index) => (seg.optional ? [index] : []));
  if (optionalIndices.length === 0) return { display: raw, variants: [raw] };

  // Full alternate spelling appended in parentheses: CLEWLOW(CLULOW), McEVOY(McAVOY), DONOVON(DONOVAN).
  if (optionalIndices.length === 1 && optionalIndices[0] === segments.length - 1) {
    const base = segments[0]?.text ?? '';
    const alt = segments[1]?.text ?? '';
    if (
      alt.length >= 4 &&
      base.length >= 4 &&
      alt[0]?.toUpperCase() === base[0]?.toUpperCase() &&
      /^(?:(?:Mc|Mac)\p{Lu}+|\p{Lu}+)$/u.test(alt)
    ) {
      return { display: raw, variants: [base, alt] };
    }
  }

  // Bound optional-group expansion to 3 groups (at most 8 variants) to avoid combinatorial blowup.
  let variants = [''];
  let expandedGroups = 0;
  for (const seg of segments) {
    if (!seg.optional) {
      variants = variants.map((value) => value + seg.text);
    } else if (expandedGroups < 3) {
      expandedGroups++;
      variants = [...variants, ...variants.map((value) => value + seg.text)];
    }
  }
  return { display: raw, variants: [...new Set(variants)].filter(Boolean) };
}

function parseCapsSurname(head: string): ParsedSurname | undefined {
  const prefixMatch = surnameParticle.exec(head);
  let pos = prefixMatch ? prefixMatch[0].length : 0;
  const startUpper = /^\p{Lu}/u.exec(head.slice(pos));
  if (!startUpper) return;
  pos += startUpper[0].length;

  let clean = head.slice(0, pos);
  let letters = clean.replace(/[^\p{L}]/gu, '').length;
  let endedWithParen = false;
  let parenCount = 0;

  while (pos < head.length) {
    const ch = head[pos];
    if (!ch) break;
    if (/^[\p{Lu}’'-]$/u.test(ch)) {
      if (endedWithParen && /^\p{Lu}\p{Ll}/u.test(head.slice(pos))) break;
      clean += ch;
      if (/\p{Lu}/u.test(ch)) letters++;
      pos++;
      endedWithParen = false;
      continue;
    }
    if (ch === '(') {
      const close = head.indexOf(')', pos + 1);
      if (close < 0) break;
      const inside = head.slice(pos + 1, close);
      if (inside === '?') {
        pos = close + 1;
        endedWithParen = true;
        continue;
      }
      if (
        parenCount < 4 &&
        inside.length >= 1 &&
        inside.length <= 12 &&
        /^(?:(?:Mc|Mac)\p{Lu}+|\p{Lu}+|\p{Ll})$/u.test(inside)
      ) {
        clean += `(${inside})`;
        letters += inside.length;
        pos = close + 1;
        parenCount++;
        endedWithParen = true;
        continue;
      }
      break;
    }
    break;
  }

  if (pos < head.length && head[pos] === '?') pos++;
  if (letters < 2) return;

  // Reject single-letter uppercase followed directly by lowercase (TitleCase word), except after ')'.
  const tail = head.slice(pos);
  const validBoundary =
    tail.length === 0 || /^[\s,.()]/u.test(tail) || (endedWithParen && /^\p{Lu}\p{Ll}/u.test(tail));
  if (!validBoundary) return;

  const expanded = expandSurname(clean);
  if (expanded.variants.some((variant) => nonNames.has(variant.toUpperCase()))) return;
  return { display: expanded.display, length: pos, variants: expanded.variants };
}

function isMultiCommaChildList(afterComma: string): boolean {
  const firstLine = afterComma.split(/\r?\n/u, 1)[0] ?? '';
  // Reject "Elsie, Edward, Ethel", "William, Hartley (Senator), Reginald", and trailing "William, Henry,".
  if (
    /^(?:\p{Lu}[\p{Ll}’'-]*[ \t]*){1,3}(?:\([^)]*\)[ \t]*)?,(?:[ \t]*\p{Lu}|[ \t]*$)/u.test(
      firstLine,
    )
  )
    return true;
  // Reject semicolon-separated "John, Vic. Pk.; Wiliam, Applecross;".
  const semi = firstLine.indexOf(';');
  if (semi > 0 && semi < 30) return true;
  return false;
}

function parseMixedSurname(
  head: string,
  expectedSurnames?: ReadonlySet<string>,
): ParsedSurname | undefined {
  const match = mixedSurnameRe.exec(head);
  const raw = match?.[1];
  if (!raw) return;
  const expanded = expandSurname(raw);
  const baseUpper = (expanded.variants[0] ?? raw).toUpperCase();
  if (nonNames.has(baseUpper) || stop.has(raw)) return;

  const rest = head.slice(raw.length);
  // 1. Standalone non-list "TitleCase, Given" heading (e.g. "Anderson, Oscar.", "Aher(n), Jeremiah").
  const commaMatch = /^,[ \t]+/u.exec(rest);
  if (commaMatch) {
    const afterComma = rest.slice(commaMatch[0].length);
    const leadAfterTitle = afterComma.replace(parenTitlePrefix, '');
    const firstWord = /^(\p{Lu}[\p{Ll}’'-]*)/u.exec(leadAfterTitle)?.[1];
    if (!firstWord || stop.has(firstWord) || isMultiCommaChildList(afterComma)) return;
    return { display: expanded.display, length: raw.length, variants: expanded.variants };
  }

  // 2. Same-surname mixed-case card continuing a surname run (e.g. "Wallace George", "Brown Matilda").
  if (!expectedSurnames?.size) return;
  if (!/^[\s.,(]/u.test(rest)) return;
  const matchesPrevious = expanded.variants.some((variant) => {
    const lower = variant.toLowerCase();
    return expectedSurnames.has(lower) || expectedSurnames.has(lower.replaceAll(' ', ''));
  });
  if (!matchesPrevious) return;

  const afterSep = rest.replace(/^[.,]?[ \t]*/u, '').replace(parenTitlePrefix, '');
  const firstWord = /^(\p{Lu}[\p{Ll}’'-]*)(?=[\s.,(]|$)/u.exec(afterSep)?.[1];
  if (!firstWord || stop.has(firstWord)) return;
  return { display: expanded.display, length: raw.length, variants: expanded.variants };
}

/** Stop at the first non-name so a spouse, location or narrative date cannot become the subject. */
function heading(text: string, expectedSurnames?: ReadonlySet<string>) {
  const head = text.trimStart().replace(crossedOutPrefix, '');
  const surname = parseCapsSurname(head) ?? parseMixedSurname(head, expectedSurnames);
  if (!surname) return;
  const last = surname.display;
  let rest = head.slice(surname.length).trimStart();
  if (rest.startsWith(',') || rest.startsWith('.')) rest = rest.slice(1).trimStart();
  const givenSource = rest.replace(parenTitlePrefix, '');
  const given: string[] = [];
  for (const part of givenSource.split(/\s+/u)) {
    const word = part.split(/[.,(]/u, 1)[0];
    if (!word || stop.has(word) || !/^\p{Lu}[\p{Ll}’'-]*$/u.test(word)) break;
    if (!titles.has(word)) given.push(word);
    if (part !== word) break;
  }
  const first = given.join(' ');
  const prefix = rest.split(/\b(?:son|dtr|daughter|chd|children|wife|husband|nee)\b/iu, 1)[0] ?? '';
  const initialsEnd = /^(?:\p{Lu}(?:\.\s*|\s+))*/u.exec(prefix)?.[0].length ?? 0;
  const eventTail = prefix.slice(initialsEnd);
  const marker = /\b(bn|born|bp|bapt|b|died|d|arrived|arr|married|m)\b\.?/iu.exec(eventTail);
  const event = marker?.[1] && labels.get(marker[1].toLowerCase());
  const date =
    marker &&
    /^\s*(?:c\.?\s*)?(?:(\d{1,2})[./])?(?:(\d{1,2})[./])?((?:17|18|19)\d{2})(?!\d)\??/iu.exec(
      eventTail.slice(marker.index + marker[0].length),
    );
  if (!event || !date) return { first, last, variants: surname.variants };
  const raw = date[0].trim();
  const qualified = raw.includes('?') || /^c/iu.test(raw);
  const year = Number(date[3]);
  return {
    first,
    last,
    variants: surname.variants,
    event,
    date: {
      raw,
      year,
      ...monthAndDay(Number(date[2] || date[1]), date[2] ? Number(date[1]) : undefined),
      ...(qualified && { status: 'uncertain' }),
    },
  };
}

function card(values: Fields) {
  const number = values['Card number']?.trim();
  const text = values['Card text'];
  const url = values.URL?.trim();
  if (!number || !text?.trim()) return;
  const scan =
    url &&
    /^https?:\/\/slwa\.wa\.gov\.au\/data\/wabi\/[A-Z]+\/[A-Z]+\d+\.jpg$/iu.test(url) &&
    url.endsWith(`/${number}.jpg`)
      ? url
      : undefined;
  return { number, text, scan };
}

// Both exclusive thresholds advance together with the snapshot year, including on resume.
const referenceYear = new Date(0);
const marriageOffset =
  historicalCutoffYear('marriage', referenceYear) - historicalCutoffYear('birth', referenceYear);

/** Suppress the entire card, including its scan and FTS terms, when a recent date might name a living person. */
function protectedText(text: string, cutoff: number | undefined) {
  if (cutoff === undefined) return false;
  for (const date of text.matchAll(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu)) {
    if (Number(date[0]) < cutoff) continue;
    const lead = text.slice(Math.max(0, date.index - 80), date.index);
    // A second marriage in a dated child list can have only a parenthesized ordinal.
    if (/\b(?:d|died|buried)\.?\s*(?:\d{1,2}[./]){0,2}$/iu.test(lead)) continue;
    if (
      Number(date[0]) >= cutoff + marriageOffset ||
      !/\b(?:m|married)\.?\s*(?:\(1\)\s*[\p{L} .'-]+\([2-9]\)\s*)?(?:\d{1,2}[./]){0,2}$/iu.test(
        lead,
      )
    )
      return true;
  }
  return false;
}

function evidence(entry: NonNullable<ReturnType<typeof card>>) {
  return present({ card_number: entry.number, card_text: entry.text, scan_url: entry.scan });
}

function projectCard(
  values: Fields,
  cutoff: number | undefined,
  expectedSurnames?: ReadonlySet<string>,
): { row: ProjectedRow; variants: string[] } | undefined {
  const entry = card(values);
  if (!entry || protectedText(entry.text, cutoff)) return;
  const subject = heading(entry.text, expectedSurnames);
  if (!subject) return;
  const { first, last, variants, event, date } = subject;
  return {
    variants,
    row: {
      first: wordsIndex(first),
      last: [...new Set(variants.map(surnameIndex))].filter(Boolean).join(' '),
      place: wordsIndex(entry.text),
      record: {
        record_type: 'biographical index',
        persons: [{ name: [first, last].filter(Boolean).join(' '), role: 'subject' }],
        ...(date && { event_date: date }),
        ...(entry.scan && { url: entry.scan }),
        details: present({
          ...evidence(entry),
          first_name: first,
          last_name: last,
          event_type: event,
          birth_date: event === 'birth' ? dated(date) : undefined,
        }),
      },
    },
  };
}

/** Subject-only index. Family members remain transcript evidence. */
export const wabi: RowReader = {
  columns: new Set(['Card number', 'Card text', 'URL']),
  project(values, cutoff) {
    return projectCard(values, cutoff)?.row;
  },
};

function nextNumber(previous: string, current: string) {
  const a = /^([A-Z]+)(\d+)$/u.exec(previous),
    b = /^([A-Z]+)(\d+)$/u.exec(current);
  return a && b && a[1] === b[1] && Number(a[2]) + 1 === Number(b[2]);
}

function* groupCards(cards: Fields[], cutoff: number | undefined) {
  const counts = new Map<string, number>();
  for (const fields of cards) {
    const key = fields['Card number']?.trim();
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let current: ProjectedRow | undefined;
  let expectedSurnames: Set<string> | undefined;
  let previous = '';
  let continuation: ReturnType<typeof evidence>[] = [];
  let pending = 0;
  for (const fields of cards) {
    const entry = card(fields);
    // A repeated number can point a historical entry to an unrelated family's scan.
    const projected = projectCard(
      entry && counts.get(entry.number) !== 1 ? { ...fields, URL: '' } : fields,
      cutoff,
      expectedSurnames,
    );
    const row = projected?.row;
    /** A repeated number or out-of-order block breaks a run even within one member.
     * Count every physical row on replay, including blank cards and continuation rows. */
    if (
      entry &&
      !row &&
      current &&
      nextNumber(previous, entry.number) &&
      counts.get(previous) === 1 &&
      counts.get(entry.number) === 1 &&
      !protectedText(entry.text, cutoff) &&
      /^\s*\p{Lu}\p{Ll}[\p{L} .’'-]*?(?:\bb\.?\s+)?\d{1,4}\b/u.test(entry.text)
    ) {
      continuation.push(evidence(entry));
      current.place = [current.place, wordsIndex(entry.text)].join(' ');
      current.record.details.continuations = continuation;
      previous = entry.number;
      pending++;
      continue;
    }
    if (pending) yield current;
    for (let i = 1; i < pending; i++) yield;
    pending = 1;
    current = row;
    if (projected) {
      expectedSurnames = new Set(
        projected.variants.flatMap((variant) => {
          const lower = variant.toLowerCase();
          return [lower, lower.replaceAll(' ', '')];
        }),
      );
    }
    previous = entry?.number ?? '';
    continuation = [];
  }
  if (pending) yield current;
  for (let i = 1; i < pending; i++) yield;
}

/** Each physical letter file has independent numbering. Replays recompute the same groups. */
export const wabiHook: SourceStoreHook = {
  async *readFileRows(file, chunks, { signal, cutoff }) {
    if (!file.members?.length) throw new SourceIdentityError('WABI card file list is missing.');
    const archive = await bufferCheckedFile(file, chunks);
    for (const name of file.members) {
      const layout =
        name === 'L-final_edited.csv' ? 'wa_biographical_index_l' : 'wa_biographical_index';
      const cards: Fields[] = [];
      for await (const read of csvRows(
        zipMember(archive, name),
        { name, layout },
        wabi.columns,
        signal,
      ))
        cards.push(read());
      for (const row of groupCards(cards, cutoff)) {
        signal.throwIfAborted();
        yield row;
      }
    }
  },
};
