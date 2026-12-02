/** @fileoverview Normalize dated Open Archives evidence without guessing missing components. */
import type { GenealogyDate } from '../genealogy/records.js';

function component(value: unknown, max: number) {
  if (typeof value !== 'number' && typeof value !== 'string') return;
  if (typeof value === 'string' && !/^\d+$/u.test(value.trim())) return;
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= max ? number : undefined;
}

/** Preserve a source literal when provided and keep missing interior date positions explicit. */
export function recordDate(
  sourceYear: unknown,
  sourceMonth: unknown,
  sourceDay: unknown,
  literal?: string,
): GenealogyDate | undefined {
  const year = component(sourceYear, 9999);
  const month = component(sourceMonth, 12);
  const day = component(sourceDay, 31);
  if (literal === undefined && year === undefined && month === undefined && day === undefined)
    return undefined;
  const yearText = year === undefined ? 'XXXX' : String(year).padStart(4, '0');
  const monthText = month === undefined ? 'XX' : String(month).padStart(2, '0');
  const raw =
    literal ??
    (day !== undefined
      ? `${yearText}-${monthText}-${String(day).padStart(2, '0')}`
      : month !== undefined
        ? `${yearText}-${monthText}`
        : yearText);
  return { raw, year, month, day };
}
