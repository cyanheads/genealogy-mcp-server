/**
 * @fileoverview Encode names, places and other search terms into the tokens the mirror's full-text index compares.
 * @module services/mirror/name-tokens
 */
import { consonantKey, soundKeys } from './sound-key.js';

/**
 * Whole-word tokens with the same boundaries on both sides of the FTS comparison. Marks are dropped
 * before NFKD as well as after, which keeps tokenizing linear in the input; the tokens are identical
 * either way, so stored snapshots still match.
 */
export function nameTokens(value: string): string[] {
  return (
    value
      .replace(/\p{M}/gu, '')
      .normalize('NFKD')
      .toLowerCase()
      .replace(/\p{M}/gu, '')
      .match(/[\p{L}\p{N}]+/gu)
      ?.map((token) => Buffer.from(token).toString('hex')) ?? []
  );
}

/** Index text for one surname: its words, and the words joined when it has several (`O'North`, `ONorth`). */
export function surnameIndex(surname: string): string {
  const tokens = nameTokens(surname);
  return (tokens.length > 1 ? [...tokens, tokens.join('')] : tokens).join(' ');
}

/**
 * Terms other than whole words share an index column with them. Plain tokens are hexadecimal, so a leading
 * letter past `f` keeps each kind apart.
 */
const marks = { ship: 's', voyage: 'v', manifest: 'm', sound: 'p', consonants: 'q' } as const;

const marked = (kind: keyof typeof marks, value: string) =>
  nameTokens(value).map((token) => `${marks[kind]}${token}`);

/** Index tokens for a ship's name, kept in the place column. */
export const shipTokens = (ship: string): string[] => marked('ship', ship);

/** Index tokens for a voyage number, kept in the place column. */
export const voyageTokens = (voyage: string): string[] => marked('voyage', voyage);

/** Index tokens for a ship manifest identifier, kept in the place column. */
export const manifestTokens = (manifest: string): string[] => marked('manifest', manifest);

/** One token per word of a name, equal for spellings that sound alike. */
export const soundTokens = (name: string): string[] =>
  soundKeys(name).flatMap((key) => marked('sound', key));

/** One token per word of a name, equal for spellings with the same consonants. */
export const consonantTokens = (name: string): string[] =>
  soundKeys(name).flatMap((key) => marked('consonants', consonantKey(key)));
