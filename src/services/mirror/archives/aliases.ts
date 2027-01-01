/**
 * @fileoverview Keep an alternate given name paired with its recorded surname in search and comparison.
 * @module services/mirror/archives/aliases
 */

/** Read complete names or surnames without treating titles in Léonore's autre_nom as names. */
export function* archiveAliases(source: string, aliases: string) {
  if (source === 'fr_leonore') {
    const name = /^([\p{Lu}][\p{Ll}’'-]*(?: [\p{Lu}][\p{Ll}’'-]*)* )?([\p{Lu}][\p{Lu}’'-]+)$/u.exec(
      aliases,
    );
    if (name?.[2]) yield { first: name[1]?.trim(), last: name[2] };
    return;
  }
  const surnameFirst =
    source === 'uk_transportation_registers' || source === 'uk_habitual_criminals';
  for (const alias of aliases.split(/\||;|&|\b(?:and|alias|otherwise)\b/iu)) {
    const name = alias.replace(/[()]/gu, '').trim();
    if (!name) continue;
    const separator = surnameFirst ? name.indexOf(',') : name.lastIndexOf(' ');
    if (separator < 0) yield { first: undefined, last: name };
    else {
      const left = name.slice(0, separator).trim(),
        right = name.slice(separator + 1).trim();
      yield { first: surnameFirst ? right : left, last: surnameFirst ? left : right };
    }
  }
}
