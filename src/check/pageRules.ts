import * as path from 'path';
import { attrOf, maskPhp, phpCode } from '../sync/htmlParse';

/** One text replacement, in offsets of the checked text; `snippet` text uses $1 / ${1:…} placeholders. */
export interface TextChange {
  start: number;
  end: number;
  text: string;
  snippet?: boolean;
}

export interface FixPlan {
  title: string;
  preferred?: boolean;
  changes?: TextChange[];
  /** Absolute path of a file to create (empty). */
  createFile?: string;
}

export interface PageProblem {
  code: string;
  start: number;
  end: number;
  message: string;
  severity: 'error' | 'warning';
  fixes: FixPlan[];
}

export type RefKind = 'stylesheet' | 'script' | 'image';

export interface FileRef {
  kind: RefKind;
  value: string;
  /** Offsets of the attribute value. */
  start: number;
  end: number;
}

export interface PageContext {
  languageId: string;
  eol: string;
  indentUnit: string;
  /** Absolute path a local reference points to; undefined for remote, data or dynamic ones. */
  resolve(ref: string): string | undefined;
  exists(absPath: string): boolean;
  /** File names in a folder, for "Change to …" suggestions. */
  siblings(absDir: string): string[];
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
// End tags the HTML standard lets you leave out: never reported as unclosed.
const OPTIONAL_END = new Set(['li', 'p', 'dt', 'dd', 'option', 'optgroup', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'colgroup', 'caption', 'rt', 'rp', 'html', 'head', 'body']);
const RAW_TEXT = /(<(script|style|textarea|title)\b(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/\2\s*>)/gi;
const TAG = /<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
const EXTENSIONS: Record<RefKind, RegExp> = {
  stylesheet: /\.css$/i,
  script: /\.[cm]?js$/i,
  image: /\.(?:png|jpe?g|gif|svg|webp|bmp|ico|avif)$/i,
};

const blank = (s: string): string => s.replace(/[^\n]/g, ' ');

/** The markup only: PHP blocks, comments and the contents of script/style/textarea/title blanked, offsets kept. */
export function markupView(text: string): string {
  return maskPhp(text)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(RAW_TEXT, (_m, open: string, _name: string, body: string, close: string) => open + blank(body) + close);
}

interface Tag {
  closing: boolean;
  name: string;
  attrs: string;
  selfClosing: boolean;
  start: number;
  end: number;
}

function parseTags(view: string): Tag[] {
  const tags: Tag[] = [];
  for (const m of view.matchAll(TAG)) {
    tags.push({ closing: m[1] === '/', name: m[2].toLowerCase(), attrs: m[3], selfClosing: m[4] === '/', start: m.index!, end: m.index! + m[0].length });
  }
  return tags;
}

const nameRange = (t: Tag): [number, number] => {
  const start = t.start + (t.closing ? 2 : 1);
  return [start, start + t.name.length];
};

/** Offsets of an attribute's value inside a tag (quoted or not). */
function attrValue(view: string, t: Tag, attr: string): { value: string; start: number; end: number } | undefined {
  const re = new RegExp(`(?<![\\w:-])${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
  const m = re.exec(view.slice(t.start, t.end));
  if (!m) return undefined;
  const value = m[1] ?? m[2] ?? m[3];
  const quoted = m[1] !== undefined || m[2] !== undefined;
  const end = t.start + m.index + m[0].length - (quoted ? 1 : 0);
  return { value, start: end - value.length, end };
}

const lineOf = (text: string, offset: number): number => text.slice(0, offset).split('\n').length;

const lineStart = (text: string, offset: number): number => text.lastIndexOf('\n', offset - 1) + 1;

const indentAt = (text: string, offset: number): string => /^[ \t]*/.exec(text.slice(lineStart(text, offset)))![0];

const escapeSnippet = (s: string): string => s.replace(/[$}\\]/g, '\\$&');

/** Local stylesheets, scripts and images the page uses. */
export function fileRefs(text: string): FileRef[] {
  const view = markupView(text);
  const refs: FileRef[] = [];
  for (const t of parseTags(view)) {
    if (t.closing) continue;
    let kind: RefKind | undefined;
    let attr = 'src';
    if (t.name === 'link' && /\bstylesheet\b/i.test(attrOf(t.attrs, 'rel') ?? '')) {
      kind = 'stylesheet';
      attr = 'href';
    } else if (t.name === 'script') {
      kind = 'script';
    } else if (t.name === 'img') {
      kind = 'image';
    }
    const v = kind && attrValue(view, t, attr);
    if (kind && v && v.value.trim() && text.slice(v.start, v.end) === v.value) refs.push({ kind, value: v.value, start: v.start, end: v.end });
  }
  return refs;
}

/** Absolute path of a relative reference; undefined for URLs, data: and root-relative paths (they depend on the server). */
export function resolveRef(value: string, dir: string): string | undefined {
  const clean = value.trim().replace(/[?#].*$/, '');
  if (!clean || /^(?:[a-z][\w+.-]*:|\/|\\)/i.test(clean) || /[<>{}$]/.test(clean)) return undefined;
  let decoded = clean;
  try {
    decoded = decodeURI(clean);
  } catch {
    // keep it as written
  }
  return path.resolve(dir, decoded);
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

/** Files of the same kind whose names look like the missing one (case, typos, another image extension). */
export function similarNames(missing: string, names: string[], kind: RefKind): string[] {
  const want = missing.toLowerCase();
  const stem = (n: string): string => n.toLowerCase().replace(/\.[^.]+$/, '');
  return names
    .filter(n => EXTENSIONS[kind].test(n))
    .map(n => ({ n, d: stem(n) === stem(missing) ? 0.5 : distance(want, n.toLowerCase()) }))
    .filter(({ n, d }) => n.toLowerCase() === want || d <= Math.max(2, Math.floor(want.length / 3)))
    .sort((a, b) => (a.n.toLowerCase() === want ? -1 : 0) - (b.n.toLowerCase() === want ? -1 : 0) || a.d - b.d)
    .slice(0, 3)
    .map(({ n }) => n);
}

/** Pages whose tags can be matched: HTML, and PHP pages that neither include parts nor print tags from PHP. */
function balanceCheckable(text: string, languageId: string): boolean {
  if (languageId !== 'php') return true;
  const code = phpCode(text);
  return !/\b(?:include|require)(?:_once)?\b/i.test(code) && !/<\/?[a-zA-Z]/.test(code);
}

/** Every problem of the page, each with its quick fixes. */
export function checkPage(text: string, ctx: PageContext): PageProblem[] {
  const view = markupView(text);
  const tags = parseTags(view);
  const problems: PageProblem[] = [];
  const opening = (name: string): Tag | undefined => tags.find(t => !t.closing && t.name === name);
  const html = opening('html');
  const head = opening('head');

  if (html) {
    const [ns, ne] = nameRange(html);
    if (!/^\s*<!doctype\s+html\b/i.test(view)) {
      const at = lineStart(text, html.start);
      problems.push({
        code: 'doctype', start: ns, end: ne, severity: 'warning', message: 'The page has no <!DOCTYPE html> declaration.',
        fixes: [{ title: 'Add <!DOCTYPE html>', preferred: true, changes: [{ start: at, end: at, text: `<!DOCTYPE html>${ctx.eol}` }] }],
      });
    }
    if (attrOf(html.attrs, 'lang') === undefined) {
      problems.push({
        code: 'lang', start: ns, end: ne, severity: 'warning', message: '<html> has no lang attribute.',
        fixes: ['pl', 'en'].map((lang, i) => ({ title: `Add lang="${lang}"`, preferred: i === 0, changes: [{ start: ne, end: ne, text: ` lang="${lang}"` }] })),
      });
    }
  }

  if (head) {
    const [ns, ne] = nameRange(head);
    const indent = indentAt(text, head.start) + ctx.indentUnit;
    const charset = tags.find(t => t.name === 'meta' && !t.closing
      && (attrOf(t.attrs, 'charset') !== undefined || /charset=/i.test(attrOf(t.attrs, 'content') ?? '')));
    if (!charset) {
      problems.push({
        code: 'charset', start: ns, end: ne, severity: 'warning', message: '<head> has no <meta charset="UTF-8">.',
        fixes: [{ title: 'Add <meta charset="UTF-8">', preferred: true, changes: [{ start: head.end, end: head.end, text: `${ctx.eol}${indent}<meta charset="UTF-8">` }] }],
      });
    }
    if (!opening('title')) {
      const after = charset && charset.start > head.end ? charset.end : head.end;
      problems.push({
        code: 'title', start: ns, end: ne, severity: 'warning', message: '<head> has no <title>.',
        fixes: [{ title: 'Add <title>', preferred: true, changes: [{ start: after, end: after, text: `${escapeSnippet(ctx.eol + indent)}<title>$1</title>`, snippet: true }] }],
      });
    }
  }

  const ids = new Map<string, number>();
  for (const t of tags) {
    if (t.closing) continue;
    if (t.name === 'img' && attrOf(t.attrs, 'alt') === undefined) {
      const [ns, ne] = nameRange(t);
      const at = t.start + 1 + t.name.length + t.attrs.trimEnd().length;
      problems.push({
        code: 'alt', start: ns, end: ne, severity: 'warning', message: '<img> has no alt text.',
        fixes: [{ title: 'Add alt text', preferred: true, changes: [{ start: at, end: at, text: ' alt="$1"', snippet: true }] }],
      });
    }
    const id = attrValue(view, t, 'id');
    if (id && id.value.trim() && text.slice(id.start, id.end) === id.value) {
      const first = ids.get(id.value);
      if (first === undefined) {
        ids.set(id.value, id.start);
      } else {
        problems.push({
          code: 'duplicate-id', start: id.start, end: id.end, severity: 'error',
          message: `The id "${id.value}" is already used on line ${lineOf(text, first)}; an id must be unique.`,
          fixes: [{ title: 'Rename this id', preferred: true, changes: [{ start: id.start, end: id.end, text: `\${1:${escapeSnippet(id.value)}}`, snippet: true }] }],
        });
      }
    }
  }

  for (const ref of fileRefs(text)) {
    const abs = ctx.resolve(ref.value);
    if (!abs) continue;
    const name = path.basename(abs);
    const dirPart = ref.value.slice(0, ref.value.replace(/[?#].*$/, '').lastIndexOf('/') + 1);
    if (ctx.exists(abs)) {
      // Windows finds logo.png for Logo.PNG; most web servers do not.
      const names = ctx.siblings(path.dirname(abs));
      const actual = names.includes(name) ? undefined : names.find(n => n.toLowerCase() === name.toLowerCase());
      if (actual) {
        const nameStart = ref.start + dirPart.length;
        problems.push({
          code: 'file-case', start: nameStart, end: nameStart + name.length, severity: 'warning',
          message: `The file is named "${actual}": the letter case differs, which breaks the page on most web servers.`,
          fixes: [{ title: `Change to "${dirPart}${actual}"`, preferred: true, changes: [{ start: nameStart, end: nameStart + name.length, text: actual }] }],
        });
      }
      continue;
    }
    const fixes: FixPlan[] = similarNames(name, ctx.siblings(path.dirname(abs)), ref.kind).map((n, i) => ({
      title: `Change to "${dirPart}${n}"`, preferred: i === 0, changes: [{ start: ref.start, end: ref.end, text: `${dirPart}${n}` }],
    }));
    if (ref.kind !== 'image') fixes.push({ title: `Create "${ref.value.replace(/[?#].*$/, '')}"`, createFile: abs });
    problems.push({ code: 'missing-file', start: ref.start, end: ref.end, severity: 'error', message: `"${ref.value}" does not exist.`, fixes });
  }

  if (balanceCheckable(text, ctx.languageId)) problems.push(...tagBalance(tags, text, ctx));
  return problems.sort((a, b) => a.start - b.start);
}

/** Closing tags without an opening one, and opened elements that are never closed. */
function tagBalance(tags: Tag[], text: string, ctx: PageContext): PageProblem[] {
  const problems: PageProblem[] = [];
  const stack: Tag[] = [];
  const unclosed = (t: Tag, where: string, change: TextChange): PageProblem => {
    const [ns, ne] = nameRange(t);
    return {
      code: 'unclosed', start: ns, end: ne, severity: 'error', message: `<${t.name}> is not closed.`,
      fixes: [{ title: `Add </${t.name}> ${where}`, preferred: true, changes: [change] }],
    };
  };
  /** Closes an element right before the end tag of its parent, on a line of its own when that tag starts a line. */
  const closeBefore = (open: Tag, parentEnd: Tag): TextChange => {
    const at = lineStart(text, parentEnd.start);
    return text.slice(at, parentEnd.start).trim() === ''
      ? { start: at, end: at, text: `${indentAt(text, open.start)}</${open.name}>${ctx.eol}` }
      : { start: parentEnd.start, end: parentEnd.start, text: `</${open.name}>` };
  };
  for (const t of tags) {
    if (!t.closing) {
      if (!VOID.has(t.name) && !t.selfClosing) stack.push(t);
      continue;
    }
    let i = stack.length - 1;
    while (i >= 0 && stack[i].name !== t.name) i--;
    if (i < 0) {
      if (VOID.has(t.name)) continue; // </br> and the like: browsers ignore them
      const [ns, ne] = nameRange(t);
      problems.push({
        code: 'stray-end', start: ns, end: ne, severity: 'error', message: `</${t.name}> has no matching opening tag.`,
        fixes: [{ title: `Remove </${t.name}>`, preferred: true, changes: [{ start: t.start, end: t.end, text: '' }] }],
      });
      continue;
    }
    for (const open of stack.splice(i).slice(1).reverse()) {
      if (!OPTIONAL_END.has(open.name)) problems.push(unclosed(open, `before </${t.name}>`, closeBefore(open, t)));
    }
  }
  const end = text.length;
  const tail = text.endsWith('\n') ? '' : ctx.eol;
  for (const open of stack.reverse()) {
    if (!OPTIONAL_END.has(open.name)) {
      problems.push(unclosed(open, 'at the end', { start: end, end, text: `${tail}${indentAt(text, open.start)}</${open.name}>${ctx.eol}` }));
    }
  }
  return problems;
}
