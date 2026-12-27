/**
 * @fileoverview Read the dates that county and archive staff typed as free text.
 * @module services/genealogy/source-date
 */
import type { GenealogyDate } from './records.js';

/** A source date with the years it can stand for. `years` is absent when the text states no usable year. */
export interface ReadDate {
  date: GenealogyDate;
  years?: readonly [from: number, to: number];
}

export interface DateReading {
  /** Set to 1900 when the collection's two-digit years all fall in the 1900s. */
  century?: number;
  /** Years the collection covers. A year outside them is a typing error and stays in `raw` only. */
  years: readonly [from: number, to: number];
}

const monthNames = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

function monthNumber(word: string) {
  if (word === 'sept') return 9;
  const month = word.length < 3 ? -1 : monthNames.findIndex((name) => name.startsWith(word));
  return month < 0 ? undefined : month + 1;
}

function status(raw: string) {
  if (/\b(?:abt|about|circa|ca)\b/iu.test(raw)) return 'approximate';
  return raw.includes('?') ? 'uncertain' : undefined;
}

function monthOf(value: string) {
  return Number(value) || (monthNumber(value.toLowerCase()) ?? 0);
}

/**
 * Read a date column with one consistent layout: ISO, US month first, or a year alone with its month and
 * day in their own columns. A text ending in a year keeps that year.
 */
export function readColumnDate(
  raw: string,
  column: { yearOnly: boolean; month?: string | undefined; day?: string | undefined },
): GenealogyDate {
  const yearMatch =
    column.yearOnly || /^\d{4}(?:-|$)/u.test(raw)
      ? /^(\d{4})(?:-|$)/u.exec(raw)
      : /(\d{4})$/u.exec(raw);
  const year = yearMatch && Number(yearMatch[1]) > 0 ? Number(yearMatch[1]) : undefined;
  const iso = /^\d{4}-(\d{2})-(\d{2})/u.exec(raw);
  const us = /^(\d{1,2})\/(\d{1,2})\/\d{4}$/u.exec(raw);
  const monthRaw = iso?.[1] ?? us?.[1] ?? column.month;
  const dayRaw = iso?.[2] ?? us?.[2] ?? column.day;
  const month = monthRaw ? monthOf(monthRaw) : undefined;
  const day = dayRaw ? Number(dayRaw) : undefined;
  return {
    raw: column.yearOnly ? [raw, monthRaw, dayRaw].filter(Boolean).join(' ') : raw,
    year,
    month: month && month <= 12 ? month : undefined,
    day: day && day <= 31 ? day : undefined,
  };
}

/** `1941-03-27`, `1895-08`, `1863` or `1782-02-??`: an ISO date with only the parts the source knows. */
export function readPartialDate(raw: string): GenealogyDate {
  const parts = /^(\d{4})(?!\d)(?:-(\d{2})(?!\d))?(?:-(\d{2})(?!\d))?/u.exec(raw);
  const [year = 0, month = 0, day = 0] = (parts ?? []).slice(1).map((part) => Number(part ?? 0));
  return { raw, ...(year && { year }), ...monthAndDay(month, day) };
}

/** The month and day that are possible. A day counts only beside a possible month. */
export function monthAndDay(month: number | undefined, day: number | undefined) {
  if (month === undefined || !(month >= 1 && month <= 12)) return {};
  return { month, ...(day !== undefined && day >= 1 && day <= 31 && { day }) };
}

/** Whether a span of years reaches into a filter range. An absent bound is open. */
export function overlapsYears(
  [first, last]: readonly [number, number],
  from: number | undefined,
  to: number | undefined,
) {
  return last >= (from ?? 0) && first <= (to ?? Infinity);
}

/** A divorce date. Only a text ending in its single four-digit year can match a year filter. */
export function readTerminalYear(raw: string): ReadDate {
  const date = readColumnDate(raw, { yearOnly: false });
  const years = raw.match(/\b\d{4}\b/gu) ?? [];
  const [only] = years;
  const year = years.length === 1 && only && raw.endsWith(only) ? Number(only) : undefined;
  return { date, ...(year && { years: [year, year] as const }) };
}

type Parts = { year?: number; month?: number; day?: number; to?: number };

/** `1874-03-04`, `9/7/1820`, `4/1826`: a date written only with numbers. */
function numericParts(text: string): Parts | undefined {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/u.exec(text);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  const us = /^(\d{1,2}) ?\/ ?(\d{1,2}) ?\/ ?(\d{4})(?!\d)/u.exec(text);
  if (us) return { month: Number(us[1]), day: Number(us[2]), year: Number(us[3]) };
  const monthYear = /^(\d{1,2})\/(\d{4})(?!\d)/u.exec(text);
  return monthYear ? { month: Number(monthYear[1]), year: Number(monthYear[2]) } : undefined;
}

/** `3 Jun 1867`, `Aug 21st, 1944`, `Aug151944`, `Thu Feb 20 1879`, `21-Oct-31`: a date naming its month. */
function namedMonthParts(text: string, century: number | undefined): Parts | undefined {
  const months = (text.toLowerCase().match(/[a-z]+/gu) ?? []).flatMap((w) => monthNumber(w) ?? []);
  const [month] = months;
  if (month === undefined) return;
  const numbers = text.match(/\d+/gu) ?? [];
  // `Aug151944` runs the day into the year.
  const run = numbers.length === 1 ? /^(\d{1,2})(\d{4})$/u.exec(numbers[0] ?? '') : null;
  const values = run ? [run[1] ?? '', run[2] ?? ''] : numbers;
  const years = values.filter((n) => n.length === 4);
  const short = values.filter((n) => n.length <= 2);
  if (!years.length && century !== undefined && /[a-z]-\d{2}$/iu.test(text))
    years.push(String(century + Number(short.pop())));
  if (years.length !== 1) return;
  const year = Number(years[0]);
  return months.length === 1
    ? { year, month, ...(short.length === 1 && { day: Number(short[0]) }) }
    : { year };
}

/** Every year the text can stand for: `1777, 1779`, `1777-1780`, `1777-80`, `1720/21`, `1764`. */
function yearSpan(text: string): Parts | undefined {
  const years: number[] = [];
  for (const match of text.matchAll(/(?<!\d)(\d{4})(?:\s?[-/]\s?(\d{1,2})(?!\d))?(?!\d)/gu)) {
    const year = Number(match[1]);
    years.push(year);
    if (match[2]) {
      const unit = 10 ** match[2].length;
      const end = year - (year % unit) + Number(match[2]);
      if (end > year) years.push(end);
    }
  }
  if (!years.length) return;
  const year = Math.min(...years);
  const to = Math.max(...years);
  return to === year ? { year } : { year, to };
}

/**
 * Read a free-text date. The published text stays in `raw`; the year, month and day are added only when
 * the text states them and they are possible, and a text naming several years carries none.
 */
export function readDate(raw: string, { years, century }: DateReading): ReadDate {
  const text = raw.trim();
  const parts = numericParts(text) ?? namedMonthParts(text, century) ?? yearSpan(text);
  const qualifier = status(raw);
  const base = { raw, ...(qualifier && { status: qualifier }) };
  const [first, last] = years;
  const { year, month, day, to = year } = parts ?? {};
  if (year === undefined || to === undefined || year < first || to > last) return { date: base };
  if (to !== year) return { date: base, years: [year, to] };
  return { date: { ...base, year, ...monthAndDay(month, day) }, years: [year, year] };
}

/** A date published as separate year, month and day fields. Impossible parts stay in `raw` only. */
export function readDateParts(
  parts: readonly (string | undefined)[],
  years: readonly [from: number, to: number],
): ReadDate | undefined {
  const raw = parts.filter(Boolean).join(' ');
  if (!raw) return;
  const [year, month, day] = parts.map(Number);
  if (!year || year < years[0] || year > years[1]) return { date: { raw } };
  return { date: { raw, year, ...monthAndDay(month, day) }, years: [year, year] };
}
