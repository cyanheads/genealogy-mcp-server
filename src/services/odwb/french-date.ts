/**
 * @fileoverview Read the dates of the Walloon tables, typed in French with qualifiers and gaps.
 * @module services/odwb/french-date
 */
import { monthAndDay, type ReadDate } from '../genealogy/source-date.js';

/** A date that may only bound the event: `Avant 1903` and `Après 1905` name a year the event missed. */
export interface FrenchDate extends ReadDate {
  /** Set when the event can be later than every year in `years`. */
  openEnded?: true;
}

const qualifiers = [
  { status: 'approximate', pattern: /^vers\b[\s.,]*/iu },
  { status: 'before', pattern: /^av(?:ant)?\b[\s.,]*/iu },
  // `ap.`, `ap,`, `ap?`, `Après`, and the misspelled `apèes`.
  { status: 'after', pattern: /^ap(?:r[eè]s|èes)?(?![\p{L}])[\s.,?]*/iu },
] as const;

type Parts = { from: number; to: number; month?: number; day?: number };

/** `1848`, `12.10.1708`, `23/02/1940`, `05.1913`, `23041849`, `185.`, `17??`, `AN 12`. */
function readParts(text: string): Parts | undefined {
  const single = (year: string, month?: string, day?: string): Parts => ({
    from: Number(year),
    to: Number(year),
    ...(month && { month: Number(month) }),
    ...(day && { day: Number(day) }),
  });
  if (/^\d{4}$/u.test(text)) return single(text);
  const full =
    /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/u.exec(text) ?? /^(\d{2})(\d{2})(\d{4})$/u.exec(text);
  if (full) return single(full[3] ?? '', full[2], full[1]);
  const monthYear = /^(\d{1,2})[./,](\d{4})$/u.exec(text);
  if (monthYear) return single(monthYear[2] ?? '', monthYear[1]);
  const partial = /^(\d{2})(\d?)(?:\.{1,2}|\?{1,2}|--|_)$/u.exec(text);
  if (partial) {
    const unit = partial[2] ? 10 : 100;
    const from = Number(`${partial[1]}${partial[2]}`) * unit;
    return { from, to: from + unit - 1 };
  }
  // Year n of the French Republican calendar ran from September 1791 + n to September 1792 + n.
  const republican = /^an ?(\d{1,2})$/iu.exec(text);
  const n = Number(republican?.[1]);
  return n >= 1 && n <= 14 ? { from: 1791 + n, to: 1792 + n } : undefined;
}

/**
 * Read a date with its French qualifier. The published text stays in `raw`. A year before or after
 * which the event happened goes in `status`, never in `year`, and still answers a filter on that year.
 */
export function readFrenchDate(
  raw: string,
  bounds: readonly [from: number, to: number],
): FrenchDate {
  const text = raw.trim();
  const qualifier = qualifiers.find(({ pattern }) => pattern.test(text));
  const parts = readParts(qualifier ? text.replace(qualifier.pattern, '') : text);
  if (!parts || parts.from < bounds[0] || parts.from > bounds[1])
    return { date: { raw, ...(qualifier && { status: qualifier.status }) } };
  const { from, to, month = 0, day = 0 } = parts;
  const years = [from, to] as const;
  if (from !== to) return { date: { raw, status: `between ${from} and ${to}` }, years };
  if (qualifier && qualifier.status !== 'approximate')
    return {
      date: { raw, status: `${qualifier.status} ${from}` },
      years,
      ...(qualifier.status === 'after' && { openEnded: true }),
    };
  return {
    date: {
      raw,
      year: from,
      ...monthAndDay(month, day),
      ...(qualifier && { status: qualifier.status }),
    },
    years,
  };
}
