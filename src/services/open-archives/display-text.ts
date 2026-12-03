/**
 * @fileoverview Render Open Archives HTML fragments as record text.
 * @module services/open-archives/display-text
 */
import { decodeHTMLStrict } from 'entities';
import { Parser } from 'htmlparser2';

const blockTags = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'caption',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'td',
  'th',
  'tr',
  'ul',
]);
const hiddenTags = new Set(['script', 'style', 'template']);

/** Decode markup in display fields while leaving plain strings intact. */
export function displayText(value: string): string {
  if (!value.includes('<')) return decodeHTMLStrict(value).replaceAll('\u00ad', '');

  let text = '';
  let hidden = 0;
  let pendingTagStart: number | undefined;
  function separate() {
    if (hidden === 0 && text && !/\s$/u.test(text)) text += ' ';
  }
  const parser = new Parser(
    {
      onopentagname() {
        pendingTagStart = parser.startIndex;
      },
      onopentag(tag) {
        pendingTagStart = undefined;
        if (hiddenTags.has(tag)) hidden += 1;
        if (blockTags.has(tag)) separate();
      },
      onclosetag(tag) {
        if (hiddenTags.has(tag)) hidden -= 1;
        if (blockTags.has(tag)) separate();
      },
      ontext(chunk) {
        if (hidden === 0) text += decodeHTMLStrict(chunk);
      },
    },
    { decodeEntities: false },
  );
  parser.write(value);
  const visibleAtEnd = hidden === 0;
  parser.end();
  // The tokenizer discards an unfinished tag. In a transcription it can be literal evidence.
  const remainder = pendingTagStart ?? parser.startIndex;
  if (visibleAtEnd && value[remainder] === '<') text += decodeHTMLStrict(value.slice(remainder));
  return (text === value ? text : text.trim()).replaceAll('\u00ad', '');
}
