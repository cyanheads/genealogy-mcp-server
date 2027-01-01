/**
 * @fileoverview Read VPRS 30 names without assigning unlabeled co-defendants to one person.
 * @module services/prov/trial-brief
 */
import { foldWords, phraseMatcher, surnameMatcher } from '../genealogy/name-folding.js';
import type { GenealogyRecord, RecordQuery } from '../genealogy/records.js';

/** Either column can hold the name listing, depending on the consignment. */
export const trialFields = [
  'description.a1_description_1',
  'description.a1_description_2',
] as const;

/** A brief may have an inverted name or a case number followed by free text naming the accused. */
export function trialReader(input: RecordQuery) {
  const first = input.first_name && phraseMatcher(input.first_name);
  const last = input.last_name && surnameMatcher(input.last_name);
  const pair =
    input.first_name && input.last_name && phraseMatcher(`${input.first_name} ${input.last_name}`);
  return (
    heading: string | undefined,
    listing: string | undefined,
    details: GenealogyRecord['details'],
  ) => {
    const numbered = heading && /\d/u.test(heading);
    if (numbered) details.case_number = heading;
    const raw = listing ?? (numbered ? undefined : heading);
    if (!raw) return;
    const persons: GenealogyRecord['persons'] = [];
    let matches = false;
    for (const part of raw.replace(/^\[|\]$/gu, '').split(/\s+(?:and|&)\s+/iu)) {
      const aliases = part.split(/(?:,\s*|\s+)(?:alias(?: of)?|aka)\s+/iu);
      for (const [index, value] of aliases.entries()) {
        const text = value.trim();
        if (!foldWords(text)) continue;
        const role = index ? 'alias' : 'accused';
        const comma = text.indexOf(',');
        if (comma > 0 && text.indexOf(',', comma + 1) < 0) {
          const family = text.slice(0, comma).trim();
          const given = text.slice(comma + 1).trim();
          persons.push({ name: `${given} ${family}`.trim(), role });
          if ((!first || first(given)) && (!last || last(family))) matches = true;
          continue;
        }
        // Undelimited runs can contain several people. Keep the transcription, not a guessed split.
        const words = foldWords(text).split(' ');
        if (words.length > 3 || /\d/u.test(text)) {
          if (pair ? pair(text) : (!first || first(text)) && (!last || last(text))) matches = true;
          continue;
        }
        persons.push({ name: text, role });
        const family = words.at(-1) ?? '';
        const given = words.slice(0, -1).join(' ');
        if (
          (!first || first(given || text)) &&
          (!last || last(family) || last(words.slice(1).join(' ')))
        )
          matches = true;
      }
    }
    return matches ? persons : undefined;
  };
}
