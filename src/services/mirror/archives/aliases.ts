/**
 * @fileoverview Keep an alternate given name paired with its recorded surname in search and comparison.
 * @module services/mirror/archives/aliases
 */

interface ParsedAlias {
  first: string | undefined;
  last: string | undefined;
}

function isSurnameFirst(source: string, aliases: string, reference?: string): boolean {
  if (source === 'uk_transportation_registers') return true;
  if (source !== 'uk_habitual_criminals') return false;
  const volume = /^MEPO6\/(\d+)/iu.exec(reference ?? '')?.[1];
  if (volume !== undefined) return Number(volume) <= 7;
  if (/^\s*\(?or\)?\b/iu.test(aliases) || /[;:]/u.test(aliases)) return true;
  if (!aliases.includes(',')) return false;
  const commaParts = aliases
    .split(/&|\b(?:and|alias|otherwise)\b/iu)
    .filter((part) => part.includes(','));
  return (
    commaParts.length > 0 &&
    commaParts.every((part) => {
      const clean = part.replace(/[()]/gu, '').trim();
      const comma = clean.indexOf(',');
      if (comma <= 0 || comma !== clean.lastIndexOf(',')) return false;
      const left = clean.slice(0, comma).trim();
      const right = clean.slice(comma + 1).trim();
      return Boolean(left) && Boolean(right) && !/\s/u.test(left);
    })
  );
}

function splitGivenFirst(text: string): ParsedAlias {
  const separator = text.lastIndexOf(' ');
  if (separator < 0) return { first: undefined, last: text };
  return {
    first: text.slice(0, separator).trim() || undefined,
    last: text.slice(separator + 1).trim() || undefined,
  };
}

/** Read complete names or surnames without treating titles in Léonore's autre_nom as names. */
export function* archiveAliases(
  source: string,
  aliases: string,
  reference?: string,
): Generator<ParsedAlias> {
  if (source === 'fr_leonore') {
    const name = /^([\p{Lu}][\p{Ll}’'-]*(?: [\p{Lu}][\p{Ll}’'-]*)* )?([\p{Lu}][\p{Lu}’'-]+)$/u.exec(
      aliases,
    );
    if (name?.[2]) yield { first: name[1]?.trim(), last: name[2] };
    return;
  }

  if (isSurnameFirst(source, aliases, reference)) {
    const splitRe =
      source === 'uk_habitual_criminals'
        ? /\||;|:|&|\b(?:and|alias|otherwise)\b/iu
        : /\||;|&|\b(?:and|alias|otherwise)\b/iu;
    let firstClause = true;
    for (const rawClause of aliases.split(splitRe)) {
      const name = rawClause.replace(/[()]/gu, '').trim();
      if (!name) continue;
      if (firstClause && source === 'uk_habitual_criminals' && /^or\b/iu.test(name)) {
        firstClause = false;
        const rest = name.replace(/^or\b/iu, '').trim();
        for (const given of rest.split(/\bor\b|,/iu)) {
          const trimmed = given.trim();
          if (trimmed) yield { first: trimmed, last: undefined };
        }
        continue;
      }
      firstClause = false;
      const cleaned = name.replace(/^or\b/iu, '').trim();
      if (!cleaned) continue;
      const separator = cleaned.indexOf(',');
      if (separator < 0) {
        const parts = cleaned
          .split(/\bor\b/iu)
          .map((part) => part.trim())
          .filter(Boolean);
        const lead = parts[0];
        if (parts.length > 1 && lead?.includes(' ')) {
          const space = lead.indexOf(' ');
          const last = lead.slice(0, space).replace(/\.$/u, '').trim();
          const first0 = lead.slice(space + 1).trim();
          if (last) {
            yield { first: first0 || undefined, last };
            for (const given of parts.slice(1)) yield { first: given, last };
            continue;
          }
        }
        for (const part of parts) yield { first: undefined, last: part };
        continue;
      }
      const left = cleaned.slice(0, separator).trim();
      const right = cleaned.slice(separator + 1).trim();
      if (!right) {
        if (left) yield { first: undefined, last: left };
      } else {
        const last = left || undefined;
        for (const given of right.split(/\bor\b/iu)) {
          const trimmed = given.trim();
          if (trimmed) yield { first: trimmed, last };
        }
      }
    }
    return;
  }

  for (const rawClause of aliases.split(/\||;|,|&|\b(?:and|alias|otherwise)\b/iu)) {
    let cleaned = rawClause.replace(/[()]/gu, '').trim();
    if (source === 'uk_middlesex_prisoners') {
      cleaned = cleaned.replace(/^indicted (?:as|in the name of)\s+/iu, '').trim();
    }
    if (!cleaned) continue;
    const parts = cleaned
      .split(/\bor\b/iu)
      .map((part) => part.trim())
      .filter(Boolean);
    const firstPart = parts[0];
    const lastPart = parts.at(-1);
    if (!firstPart || !lastPart) continue;
    if (parts.length === 1) {
      yield splitGivenFirst(firstPart);
      continue;
    }
    if (parts.every((part) => !part.includes(' '))) {
      for (const part of parts) yield { first: undefined, last: part };
    } else if (firstPart.includes(' ') && parts.slice(1).every((part) => !part.includes(' '))) {
      const { first, last } = splitGivenFirst(firstPart);
      yield { first, last };
      for (const altLast of parts.slice(1)) yield { first, last: altLast };
    } else if (lastPart.includes(' ') && parts.slice(0, -1).every((part) => !part.includes(' '))) {
      const { first: lastFirst, last } = splitGivenFirst(lastPart);
      for (const altFirst of parts.slice(0, -1)) yield { first: altFirst, last };
      yield { first: lastFirst, last };
    } else {
      for (const part of parts) yield splitGivenFirst(part);
    }
  }
}
