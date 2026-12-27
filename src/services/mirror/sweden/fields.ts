/**
 * @fileoverview Read the columns, dates and archive references shared by the Swedish National Archives' CSV files.
 * @module services/mirror/sweden/fields
 */
import { decodeHTMLStrict } from 'entities';
import type { GenealogyDate } from '../../genealogy/records.js';
import { readPartialDate } from '../../genealogy/source-date.js';
import { nameTokens, surnameIndex } from '../name-tokens.js';
import { rowReader, wordsIndex } from '../row-reader.js';

/** The text of a stored field. The export writes `NULL` and `<okänd>` (unknown) for missing values. */
function registerText(field: string): string {
  const text = field.trim().replace(/^"([\s\S]*)"$/u, '$1');
  if (text === 'NULL' || text === '<okänd>') return '';
  if (!text.includes('&')) return text;
  // Line breaks inside a cell were exported as an encoded vertical tab.
  return decodeHTMLStrict(text.replaceAll('&#x0B;', '\n')).trim();
}

/** A row reader for the archive's register exports. */
export const registerReader = <const Column extends string>(
  columns: readonly Column[],
  project: Parameters<typeof rowReader<Column>>[1],
) => rowReader(columns, project, registerText);

/** A standardized spelling, when it says something the recorded one doesn't. */
export const standardized = (recorded: string, standard: string) =>
  standard && nameTokens(recorded).join() !== nameTokens(standard).join() ? standard : undefined;

/**
 * Read `1719-00-00`, `16740000`, `186408`, `1861-  -` or `1857-09-??` with only the parts it states. A
 * year outside `years` is a typing error and stays in `raw` only. Undefined when no digit is known.
 */
export function readRegisterDate(
  raw: string,
  [first, last]: readonly [from: number, to: number],
): GenealogyDate | undefined {
  if (!/[1-9]/u.test(raw)) return;
  const compact = /^(\d{4})(\d{2})(\d{2})?$/u.exec(raw);
  const date = readPartialDate(compact ? compact.slice(1).filter(Boolean).join('-') : raw);
  return date.year && date.year >= first && date.year <= last ? { ...date, raw } : { raw };
}

/** Index text for a person known by several surnames or spellings. `Lars:son` and `Lars:sn` mean Larsson. */
export function surnamesIndex(...surnames: string[]): string {
  const words = surnames.flatMap((surname) => {
    const full = surname.replace(/s?:s{0,2}(?:on|en|n)\b\.?/iu, 'sson');
    return surnameIndex(full).split(' ');
  });
  return [...new Set(words)].filter(Boolean).join(' ');
}

/** Index text for places. `Jämtlands län` is also found as Jämtland, and the southern counties as Skåne. */
export const placesIndex = (...places: string[]) =>
  wordsIndex(
    ...places.flatMap((place) => {
      const county = /(\p{L}+?)s? län$/u.exec(place)?.[1];
      const skane = county === 'Kristianstad' || county === 'Malmöhu';
      return [place, ...(county ? [county] : []), ...(skane ? ['Skåne'] : [])];
    }),
  );

/** The archive's viewer page for a digitized volume, or for one image in it. */
export function viewerUrl(volume: string, image = ''): string | undefined {
  const id = /^(?:[A-Z]\d{7}|\d{6,8})$/u.test(volume) ? volume.padStart(8, '0') : undefined;
  if (!id) return;
  const page = /^\d{1,5}$/u.test(image) ? `_${image.padStart(5, '0')}` : '';
  return `https://sok.riksarkivet.se/bildvisning/${id}${page}`;
}
