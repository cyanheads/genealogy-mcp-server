/**
 * @fileoverview Read the names shared by the New South Wales State Archives' name indexes.
 * @module services/mirror/new-south-wales/fields
 */
import { surnameIndex } from '../name-tokens.js';
import { rowReader, wordsIndex } from '../row-reader.js';

/** A field's text on one line. Merged entries repeat a value on several lines (`MOON` twice), so repeats go. */
const indexText = (field: string) =>
  [...new Set(field.split(/[\r\n]+/u).map((line) => line.trim().replace(/\s+/gu, ' ')))]
    .filter(Boolean)
    .join('; ');

/** A row reader for the archive's index exports. */
export const indexReader = <const Column extends string>(
  columns: readonly Column[],
  project: Parameters<typeof rowReader<Column>>[1],
) => rowReader(columns, project, indexText);

/** A run of words in capitals, which is how the indexes write surnames: `O'BRIEN`, `McDERMOTT`, `DU MCILHONE`. */
const surnames = /(?:Ma?c)?\p{Lu}[\p{Lu}'’-]+(?:\s+(?:Ma?c)?\p{Lu}[\p{Lu}'’-]+)*/gu;
const connectors = /\b(?:or|alias|aka|and|the)\b/giu;

/**
 * Index text for a person. `others` hold further names in any layout, such as `SMITH, John; or Thomas`:
 * words in capitals count as surnames and the rest as given names.
 */
export function personIndex(surname: string, given: string, others: readonly string[]) {
  const last = [
    ...surname.replace(connectors, ';').split(/[();/,]/u),
    ...others.flatMap((text) => text.match(surnames) ?? []),
  ];
  const first = [
    given,
    ...others.map((text) => text.replace(surnames, ' ').replace(connectors, ' ')),
  ];
  return {
    first: wordsIndex(...first),
    last: [...new Set(last.flatMap((name) => surnameIndex(name).split(' ')))]
      .filter(Boolean)
      .join(' '),
  };
}
