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
  'Arr',
  'Arrived',
  'Born',
  'Married',
  'Children',
  'Chd',
  'Widow',
  'Farmer',
  'Labourer',
  'Employed',
  'Dep',
  'Left',
  'Per',
]);

/** Stop at the first non-name so a spouse, location or narrative date cannot become the subject. */
function heading(text: string) {
  const head = text.trimStart().replace(/^\[crossed out\]\s*/iu, '');
  const match = /^((?:Mc)?\p{Lu}[\p{Lu}’'-]+)(?=[\s,.()]|$)/u.exec(head);
  const last = match?.[1];
  if (!last || nonNames.has(last)) return;
  let rest = head.slice(last.length).trimStart();
  if (rest.startsWith(',')) rest = rest.slice(1).trimStart();
  const given: string[] = [];
  for (const part of rest.split(/\s+/u)) {
    const word = part.split(/[.,(]/u, 1)[0];
    if (!word || stop.has(word) || !/^\p{Lu}[\p{Ll}’'-]*$/u.test(word)) break;
    if (!['Mr', 'Mrs', 'Miss', 'Rev', 'Dr', 'Capt'].includes(word)) given.push(word);
    if (part !== word) break;
  }
  const first = given.join(' ');
  const prefix = rest.split(/\b(?:son|dtr|daughter|chd|children|wife|husband|nee)\b/iu, 1)[0] ?? '';
  const marker = /\b(bn|born|bp|bapt|b|died|d|arrived|arr|married|m)\b\.?/iu.exec(prefix);
  const event = marker?.[1] && labels.get(marker[1].toLowerCase());
  const date =
    marker &&
    /^\s*(?:c\.?\s*)?(?:(\d{1,2})[./])?(?:(\d{1,2})[./])?((?:17|18|19)\d{2})(?!\d)\??/iu.exec(
      prefix.slice(marker.index + marker[0].length),
    );
  if (!event || !date) return { first, last };
  const raw = date[0].trim();
  const qualified = raw.includes('?') || /^c/iu.test(raw);
  const year = Number(date[3]);
  return {
    first,
    last,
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

/** Subject-only index. Family members remain transcript evidence. */
export const wabi: RowReader = {
  columns: new Set(['Card number', 'Card text', 'URL']),
  project(values, cutoff) {
    const entry = card(values);
    if (!entry || protectedText(entry.text, cutoff)) return;
    const subject = heading(entry.text);
    if (!subject) return;
    const { first, last, event, date } = subject;
    return {
      first: wordsIndex(first),
      last: surnameIndex(last),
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
    };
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
  let previous = '';
  let continuation: ReturnType<typeof evidence>[] = [];
  let pending = 0;
  for (const fields of cards) {
    const entry = card(fields);
    // A repeated number can point a historical entry to an unrelated family's scan.
    const row = wabi.project(
      entry && counts.get(entry.number) !== 1 ? { ...fields, URL: '' } : fields,
      cutoff,
    );
    /** A repeated number or out-of-order block breaks a run even within one member.
     * Count every physical row on replay, including blank cards and continuation rows. */
    if (
      entry &&
      !row &&
      current &&
      nextNumber(previous, entry.number) &&
      counts.get(previous) === 1 &&
      counts.get(entry.number) === 1 &&
      !heading(entry.text) &&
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
