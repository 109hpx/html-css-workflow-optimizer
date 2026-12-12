export interface AttrValue {
  value: string;
  start: number;
  end: number;
}

/** A CSS identifier, as a regular expression source: non-ASCII letters (ą, ł, ó…) are allowed, as in CSS. */
export const CSS_IDENT_SOURCE = '(?:--|-?[A-Za-z_\\u00A0-\\uFFFF])[\\w\\u00A0-\\uFFFF-]*';
const CSS_IDENT = new RegExp(`^${CSS_IDENT_SOURCE}$`);

export const isCssIdent = (s: string): boolean => CSS_IDENT.test(s);

export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const blank = (s: string): string => s.replace(/[^\n]/g, ' ');

/** PHP blocks (<?php … ?>, <?= … ?>), as [start, end) offsets; an unclosed block runs to the end of the text. */
export function phpBlocks(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (let i = text.indexOf('<?'); i !== -1; i = text.indexOf('<?', i)) {
    const close = text.indexOf('?>', i + 2);
    const end = close === -1 ? text.length : close + 2;
    out.push([i, end]);
    i = end;
  }
  return out;
}

/** Blanks PHP blocks while preserving offsets, leaving the HTML of a PHP file. */
export function maskPhp(text: string): string {
  if (!text.includes('<?')) return text;
  let out = '';
  let last = 0;
  for (const [start, end] of phpBlocks(text)) {
    out += text.slice(last, start) + blank(text.slice(start, end));
    last = end;
  }
  return out + text.slice(last);
}

/** Only the PHP code, offsets preserved, with \" and \' unescaped so HTML written in PHP strings can be read. */
export function phpCode(text: string): string {
  if (!text.includes('<?')) return blank(text);
  let out = '';
  let last = 0;
  for (const [start, end] of phpBlocks(text)) {
    out += blank(text.slice(last, start)) + text.slice(start, end).replace(/\\(["'])/g, ' $1');
    last = end;
  }
  return out + blank(text.slice(last));
}

/** True when the text ends inside a PHP block (the position right after `before` is PHP code). */
export const insidePhp = (before: string): boolean => before.lastIndexOf('<?') > before.lastIndexOf('?>');

/** Blanks PHP blocks, comments, <script> and <style> blocks while preserving offsets. */
export function maskNonMarkup(html: string): string {
  return maskPhp(html).replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, blank);
}

export const stripCssComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Values of a quoted attribute (not matching e.g. data-id for "id", or $class / ->class in PHP), with value offsets. */
export function collectAttr(html: string, attr: string): AttrValue[] {
  const re = new RegExp(`(?<![\\w:$>-])${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'gi');
  const out: AttrValue[] = [];
  for (const m of html.matchAll(re)) {
    const value = m[1] ?? m[2] ?? '';
    const end = m.index! + m[0].length - 1;
    out.push({ value, start: end - value.length, end });
  }
  return out;
}

export function attrOf(tag: string, attr: string): string | undefined {
  const m = new RegExp(`(?<![\\w:-])${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

/** Attribute values from the markup and from HTML written in PHP strings (echo "<p class='total'>"). */
export function markupAttr(html: string, attr: string): AttrValue[] {
  return [...collectAttr(maskNonMarkup(html), attr), ...collectAttr(phpCode(html), attr)];
}

export function collectIds(html: string): Set<string> {
  return new Set(markupAttr(html, 'id').map(a => a.value.trim()).filter(isCssIdent));
}

export function collectClasses(html: string): Set<string> {
  return new Set(markupAttr(html, 'class').flatMap(a => a.value.split(/\s+/)).filter(isCssIdent));
}

/** Class names used in CSS selectors (declarations, at-rule preludes, strings and [attr] parts ignored). */
export function cssSelectorClasses(css: string): Set<string> {
  const out = new Set<string>();
  for (const [, selector] of stripCssComments(css).matchAll(/([^{}]+)\{/g)) {
    if (selector.trim().startsWith('@')) continue;
    const cleaned = selector.replace(/"[^"]*"|'[^']*'|\[[^\]]*\]/g, '');
    for (const m of cleaned.matchAll(new RegExp(`\\.(${CSS_IDENT_SOURCE})`, 'g'))) out.add(m[1]);
  }
  return out;
}
