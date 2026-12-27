/**
 * @fileoverview Compare names by sound, for records whose clerks spelled an unfamiliar language by ear.
 * @module services/mirror/sound-key
 */

/** Ways English, Spanish and Portuguese clerks wrote the same consonant, applied in order. `x` ends up as `ch`. */
const consonants: ReadonlyArray<readonly [RegExp, string]> = [
  [/x/gu, 'ks'],
  [/t?ch/gu, 'x'],
  [/sh|c(?=[eiy])|z/gu, 's'],
  [/ph/gu, 'f'],
  [/gh/gu, 'g'],
  [/d(?:j|g(?=[eiy]))/gu, 'j'],
  [/[cq]/gu, 'k'],
  [/v/gu, 'b'],
  // An `h` counts only between two vowels: `Ahjai` is Ajai, but `Mahoo` isn't Mao.
  [/(?<![aeiouyw])h|h(?![aeiouyw])/gu, ''],
  [/([^aeiouyw])\1+/gu, '$1'],
];

/** One of three marks for a run of vowels. `y` and `w` inside a word only lengthen them. */
function vowel(run: string): string {
  if (/^a(?:ie?|ye?|e)$/u.test(run)) return 'e';
  if (/^(?:[ouw]|a[uw])/u.test(run)) return 'o';
  return run.startsWith('a') ? 'a' : 'e';
}

/** The unaccented, lower-case Latin words of a name. */
const words = (name: string) =>
  name
    .replace(/\p{M}/gu, '')
    .normalize('NFKD')
    .replace(/\p{M}|['’]/gu, '')
    .toLowerCase()
    .match(/[a-z]+/gu) ?? [];

function wordKey(word: string): string {
  let key = word;
  for (const [spelling, sound] of consonants) key = key.replace(spelling, sound);
  return key.replace(/(?:(?<!^)[yw]|[aeiou]|^[yw](?![aeiou]))+/gu, vowel);
}

/** A name's words written as one, since clerks also guessed where words end: `Mah hoo`, `Allool-ah`. */
export const runTogether = (name: string): string => name.replace(/[^\p{L}\p{M}]+/gu, '');

/** A key per word of a name. Spellings of one sound share it: Ojoe, Ojo and Ohjoe, or Cudjoe and Kojo. */
export const soundKeys = (name: string): string[] => words(name).map(wordKey);

/** A broader key that also joins spellings with other vowels, such as Kossula, Kossaloo and Cooselah. */
export const consonantKey = (soundKey: string): string =>
  soundKey
    .replace(/^[yw](?=[aeo])/u, '')
    .replaceAll('h', '')
    .replace(/[aeo]+/gu, 'a');
