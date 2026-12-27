/**
 * @fileoverview Turn a caller's names and places into words the Swedish National Archives matches. Its
 * index folds many old spellings (`Pehr` finds `Per`) but keeps å, ä and ö as letters of their own.
 * @module services/riksarkivet/name-terms
 */
import { requiredWords } from '../genealogy/name-folding.js';

/** Swedish spellings of name and place elements often typed without å, ä or ö. Order matters. */
const swedishElements: ReadonlyArray<readonly [RegExp, string]> = [
  [/strom/gu, 'ström'],
  [/bjork/gu, 'björk'],
  [/bjorn/gu, 'björn'],
  [/^sjo/u, 'sjö'],
  [/^sod(?=er|ra)/u, 'söd'],
  [/^ost/u, 'öst'],
  [/^o(?=berg$|hman$|man$)/u, 'ö'],
  [/^hog(?=[bls])/u, 'hög'],
  [/^lof/u, 'löf'],
  [/^gron/u, 'grön'],
  [/^lonn/u, 'lönn'],
  [/^ronn/u, 'rönn'],
  [/^torn(?=[bq])/u, 'törn'],
  [/^back(?=$|str)/u, 'bäck'],
  [/^hagg/u, 'hägg'],
  [/^nas(?=l|str)/u, 'näs'],
  [/^svard/u, 'svärd'],
  [/^a(?=ström$|ke)/u, 'å'],
  [/^ang(?=str)/u, 'ång'],
  [/^sta(?=h?l)/u, 'stå'],
  [/^mans(?=$|s?on$|dotter$)/u, 'måns'],
  [/^pal(?=$|s+on$|sdotter$)/u, 'pål'],
  [/^hakan/u, 'håkan'],
  [/^marten/u, 'mårten'],
  [/^jons(?=$|dotter$)/u, 'jöns'],
  [/^jorgen/u, 'jörgen'],
  [/^goran/u, 'göran'],
  [/^gosta/u, 'gösta'],
  [/^soren/u, 'sören'],
  [/^borje/u, 'börje'],
  [/^par$/u, 'pär'],
  [/^malmo/u, 'malmö'],
  [/^skane/u, 'skåne'],
  [/^jamtland/u, 'jämtland'],
  [/^vast(?=er|ra)/u, 'väst'],
  [/^angelholm/u, 'ängelholm'],
  [/^harnosand/u, 'härnösand'],
  [/^hassleholm/u, 'hässleholm'],
  [/^solvesborg/u, 'sölvesborg'],
  [/^hoganas/u, 'höganäs'],
  [/^solleftea/u, 'sollefteå'],
];

/** The words of a caller's text, and the ones searched in their Swedish spelling. */
export interface Terms {
  respelled: string[];
  words: string[];
}

/**
 * Lowercase words of a name or place. Punctuation is dropped and capitals are lowered because the index
 * reads `OR`, quotes and brackets as operators that match unrelated entries.
 */
export function terms(text: string): Terms {
  requiredWords(text);
  const respelled: string[] = [];
  const words = (
    text
      .normalize('NFC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).map((word) => {
    if (/[^a-z]/u.test(word)) return word;
    const swedish = swedishElements.reduce(
      (out, [plain, spelled]) => out.replace(plain, spelled),
      word,
    );
    if (swedish !== word) respelled.push(`${word} as ${swedish}`);
    return swedish;
  });
  return { words, respelled };
}

/** Given names whose own final s runs into the ending: `Nils` gives `Nilsson`, but `Sven` gives `Svensson`. */
const namesInS = new Set(
  'anders,andreas,claes,clas,elias,hans,jens,johannes,jonas,jöns,klas,lars,magnus,mathias,mats,matthias,mattias,matts,måns,nels,nicklas,niels,niklas,nils,rasmus,thomas,tobias,tomas,truls'.split(
    ',',
  ),
);
/** Shortened or variant stems, and the standardized spelling the index files them under. */
const fullStems = new Map([
  ['carl', 'karl'],
  ['christoffer', 'kristoffer'],
  ['christopher', 'kristoffer'],
  ['er', 'erik'],
  ['eric', 'erik'],
  ['erick', 'erik'],
  ['fredrick', 'fredrik'],
  ['hendrick', 'henrik'],
  ['hendrik', 'henrik'],
  ['henrick', 'henrik'],
  ['jacob', 'jakob'],
  ['nels', 'nils'],
  ['niels', 'nils'],
  ['ohl', 'olof'],
  ['ol', 'olof'],
  ['pehr', 'per'],
]);

/** The father's given name in a patronymic: `nils` for `nilsson`, `nilson`, `nielsen` or `nilsdotter`. */
export function patronymStem(surname: string): string | undefined {
  if (!/^\p{L}+$/u.test(surname)) return;
  const ending = /(?:son|sen|dotter|datter)$/u.exec(surname);
  if (!ending) return;
  const base = surname.slice(0, ending.index).replace(/s+$/u, '');
  if (base.length < 2) return;
  const raw = namesInS.has(`${base}s`) ? `${base}s` : base;
  const stem = fullStems.get(raw) ?? raw;
  return stem.length >= 3 ? stem : undefined;
}

/** A prefix search. The index stores ä as `ae` and ö as `oe`, which only a prefix has to spell out. */
export const prefixTerm = (stem: string) =>
  `${stem.replace(/[äæ]/gu, 'ae').replace(/[öø]/gu, 'oe')}*`;
