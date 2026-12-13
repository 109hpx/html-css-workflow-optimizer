import * as path from 'path';
import { attrOf, maskPhp, phpCode } from '../sync/htmlParse';
import { checkScript, definedFunctions, editDistance, handlerCall, touchesDomAtLoad } from './jsRules';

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
  /** Absolute path of a file to create (empty unless `fileContent` is given); it is opened afterwards. */
  createFile?: string;
  fileContent?: string;
  /** Snippet to add at the end of another file, which is then shown with the cursor in it. */
  appendToFile?: { path: string; snippet: string };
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
  /** Absolute path of the checked file, when it is on disk. */
  file?: string;
  eol: string;
  indentUnit: string;
  /** Absolute path a local reference points to; undefined for remote, data or dynamic ones. */
  resolve(ref: string): string | undefined;
  exists(absPath: string): boolean;
  /** File names in a folder, for "Change to …" suggestions. */
  siblings(absDir: string): string[];
  /** Text of a local file (an open editor's text first); undefined when it cannot be read. */
  readFile?(absPath: string): string | undefined;
}

/** What a page offers its scripts: ids (with the tag of each element) and classes; undefined when PHP may add more. */
export interface PageNames {
  ids?: Map<string, string>;
  classes?: Set<string>;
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

export interface Tag {
  closing: boolean;
  name: string;
  attrs: string;
  selfClosing: boolean;
  start: number;
  end: number;
}

export function parseTags(view: string): Tag[] {
  const tags: Tag[] = [];
  for (const m of view.matchAll(TAG)) {
    tags.push({ closing: m[1] === '/', name: m[2].toLowerCase(), attrs: m[3], selfClosing: m[4] === '/', start: m.index!, end: m.index! + m[0].length });
  }
  return tags;
}

export const nameRange = (t: Tag): [number, number] => {
  const start = t.start + (t.closing ? 2 : 1);
  return [start, start + t.name.length];
};

/** Offsets of an attribute's value inside a tag (quoted or not). */
export function attrValue(view: string, t: Tag, attr: string): { value: string; start: number; end: number } | undefined {
  const re = new RegExp(`(?<![\\w:-])${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
  const m = re.exec(view.slice(t.start, t.end));
  if (!m) return undefined;
  const value = m[1] ?? m[2] ?? m[3];
  const quoted = m[1] !== undefined || m[2] !== undefined;
  const end = t.start + m.index + m[0].length - (quoted ? 1 : 0);
  return { value, start: end - value.length, end };
}

const lineOf = (text: string, offset: number): number => text.slice(0, offset).split('\n').length;

export const lineStart = (text: string, offset: number): number => text.lastIndexOf('\n', offset - 1) + 1;

/** Removes text at start-end; when nothing else is on its line, the whole line goes (no blank line is left). */
export function removeTag(text: string, start: number, end: number): TextChange {
  const ls = lineStart(text, start);
  const nl = text.indexOf('\n', end);
  const le = nl === -1 ? text.length : nl + 1;
  const alone = text.slice(ls, start).trim() === '' && text.slice(end, nl === -1 ? text.length : nl).trim() === '';
  return alone && (ls > 0 || nl !== -1) ? { start: ls, end: le, text: '' } : { start, end, text: '' };
}

/**
 * The problems of several rule sets as one list: by position, without repeats, and without "not closed" / "no
 * opening tag" for a misspelled tag (its rename comes first; the structure is checked again after it).
 */
export function combineProblems(...lists: PageProblem[][]): PageProblem[] {
  const all = lists.flat();
  const renamed = new Set(all.filter(p => p.code === 'html-tag').map(p => p.start));
  // </sectoin> becomes </section>: then <section> is closed after all.
  const closedByRename = new Set(all.flatMap(p => (p.code === 'html-tag' ? p.fixes.slice(0, 1).map(f => /^Change to <\/([\w-]+)>$/.exec(f.title)?.[1]) : [])).filter(Boolean));
  const seen = new Set<string>();
  return all
    .filter(p => !((p.code === 'unclosed' || p.code === 'stray-end') && renamed.has(p.start)))
    .filter(p => !(p.code === 'unclosed' && closedByRename.has(/^<([\w-]+)>/.exec(p.message)?.[1])))
    .sort((a, b) => a.start - b.start)
    .filter(p => {
      const key = `${p.start}:${p.end}:${p.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export const indentAt = (text: string, offset: number): string => /^[ \t]*/.exec(text.slice(lineStart(text, offset)))![0];

export const escapeSnippet = (s: string): string => s.replace(/[$}\\]/g, '\\$&');

/** Local stylesheets, scripts and images the page uses. */
export function fileRefs(text: string): FileRef[] {
  const view = markupView(text);
  const refs: FileRef[] = [];
  for (const t of parseTags(view)) {
    if (t.closing) continue;
    let kind: RefKind | undefined;
    let attr = 'src';
    const rel = attrOf(t.attrs, 'rel');
    // <link href="styl.css"> without rel is still the page's stylesheet (the check asks to add rel).
    if (t.name === 'link' && (/\bstylesheet\b/i.test(rel ?? '') || (rel === undefined && /\.css(?:[?#]|$)/i.test(attrOf(t.attrs, 'href') ?? '')))) {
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
export function balanceCheckable(text: string, languageId: string): boolean {
  if (languageId !== 'php') return true;
  const code = phpCode(text);
  return !/\b(?:include|require)(?:_once)?\b/i.test(code) && !/<\/?[a-zA-Z]/.test(code);
}

/** Ids and classes of a page; unknown (undefined) when PHP prints or includes markup or writes them. */
export function pageNames(text: string, languageId: string): PageNames {
  if (!balanceCheckable(text, languageId)) return {};
  const view = markupView(text);
  const ids = new Map<string, string>();
  const classes = new Set<string>();
  let dynamic = false;
  for (const t of parseTags(view)) {
    if (t.closing) continue;
    const id = attrValue(view, t, 'id');
    if (id) {
      if (text.slice(id.start, id.end) !== id.value) dynamic = true;
      else if (id.value.trim()) ids.set(id.value.trim(), t.name);
    }
    const cls = attrValue(view, t, 'class');
    if (cls) {
      if (text.slice(cls.start, cls.end) !== cls.value) dynamic = true;
      else cls.value.split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    }
  }
  return dynamic ? {} : { ids, classes };
}

export interface InlineScript {
  /** Offsets of the code between <script> and </script>. */
  start: number;
  end: number;
  code: string;
  /** Offset of "<script" and of the end of "</script>". */
  tagStart: number;
  closeStart: number;
}

const JS_TYPE = /^(?:|text\/javascript|application\/javascript|module)$/i;

/** <script> blocks with code (no src) of a page; scripts mixed with PHP are left out. */
export function inlineScripts(text: string): InlineScript[] {
  const out: InlineScript[] = [];
  const view = maskPhp(text).replace(/<!--[\s\S]*?-->/g, blank);
  for (const m of view.matchAll(RAW_TEXT)) {
    if (m[2].toLowerCase() !== 'script') continue;
    const attrs = m[1];
    if (attrOf(attrs, 'src') !== undefined || !JS_TYPE.test((attrOf(attrs, 'type') ?? '').trim())) continue;
    const start = m.index! + m[1].length;
    const code = text.slice(start, start + m[3].length);
    if (code.includes('<?')) continue;
    out.push({ start, end: start + code.length, code, tagStart: m.index!, closeStart: start + code.length });
  }
  return out;
}

/** Problems of the page's scripts: inline code, on…="…" handlers, and scripts that run before the elements exist. */
function scriptProblems(text: string, view: string, tags: Tag[], ctx: PageContext): PageProblem[] {
  const problems: PageProblem[] = [];
  const names = pageNames(text, ctx.languageId);
  const inline = inlineScripts(text);
  for (const s of inline) problems.push(...checkScript(s.code, s.start, { ...names, pageName: 'this page' }));

  // Functions the page can call: its inline scripts and the local files it loads.
  const functions = new Set<string>();
  inline.forEach(s => definedFunctions(s.code).forEach(f => functions.add(f)));
  let allKnown = balanceCheckable(text, ctx.languageId);
  let linkedFile: string | undefined;
  const body = tags.find(t => !t.closing && t.name === 'body');
  const bodyEnd = [...tags].reverse().find(t => t.closing && t.name === 'body');
  for (const t of tags) {
    if (t.closing || t.name !== 'script') continue;
    const src = attrValue(view, t, 'src');
    if (!src) continue;
    const abs = ctx.resolve(src.value);
    const code = abs && ctx.exists(abs) ? ctx.readFile?.(abs) : undefined;
    if (code === undefined) {
      allKnown = false;
      continue;
    }
    linkedFile = abs;
    definedFunctions(code).forEach(f => functions.add(f));
    // A script in <head> without defer that reaches for elements finds none: they are not parsed yet.
    const inHead = body ? t.start < body.start : false;
    if (inHead && !/\b(?:defer|async)\b/i.test(t.attrs) && !/type\s*=\s*["']?module/i.test(t.attrs) && touchesDomAtLoad(code)) {
      const [ns, ne] = nameRange(t);
      const after = /["']/.test(text[src.end] ?? '') ? src.end + 1 : src.end;
      problems.push({
        code: 'script-too-early', start: ns, end: ne, severity: 'warning',
        message: `"${src.value}" runs in <head> before the page's elements exist, and it reaches for them right away: getElementById gives null.`,
        fixes: [{ title: 'Add defer (run it after the page is read)', preferred: true, changes: [{ start: after, end: after, text: ' defer' }] }],
      });
    }
  }
  for (const s of inline) {
    const inHead = body ? s.tagStart < body.start : false;
    if (!inHead || !bodyEnd || !touchesDomAtLoad(s.code)) continue;
    const closeEnd = text.indexOf('>', s.closeStart) + 1;
    const from = lineStart(text, s.tagStart);
    const lineEnd = text.indexOf('\n', closeEnd);
    const onlyOnLines = !text.slice(from, s.tagStart).trim() && !text.slice(closeEnd, lineEnd < 0 ? text.length : lineEnd).trim();
    const cutStart = onlyOnLines ? from : s.tagStart;
    const cutEnd = onlyOnLines ? (lineEnd < 0 ? text.length : lineEnd + 1) : closeEnd;
    const block = text.slice(s.tagStart, closeEnd);
    const at = lineStart(text, bodyEnd.start);
    const indent = indentAt(text, bodyEnd.start) + ctx.indentUnit;
    const oldIndent = indentAt(text, s.tagStart);
    const moved = block.split(/\r?\n/).map((l, i) => (i && l.startsWith(oldIndent) ? indent + l.slice(oldIndent.length) : l)).join(ctx.eol);
    problems.push({
      code: 'script-too-early', start: s.tagStart + 1, end: s.tagStart + 7, severity: 'warning',
      message: "This script runs in <head> before the page's elements exist, and it reaches for them right away: getElementById gives null.",
      fixes: [{ title: 'Move this <script> to the end of <body>', preferred: true, changes: [{ start: cutStart, end: cutEnd, text: '' }, { start: at, end: at, text: indent + moved + ctx.eol }] }],
    });
  }

  // onclick="oblicz()" needs a function oblicz; onclick="oblicz" only names it.
  for (const t of tags) {
    if (t.closing) continue;
    for (const m of t.attrs.matchAll(/(?<![\w:-])(on[a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const value = m[2] ?? m[3];
      const valueStart = t.start + 1 + t.name.length + m.index! + m[0].length - 1 - value.length;
      if (text.slice(valueStart, valueStart + value.length) !== value) continue;
      const bare = /^\s*([A-Za-z_$][\w$]*)\s*;?\s*$/.exec(value);
      if (bare && functions.has(bare[1])) {
        const end = valueStart + value.indexOf(bare[1]) + bare[1].length;
        problems.push({
          code: 'handler-no-call', start: valueStart, end: valueStart + value.length, severity: 'warning',
          message: `${m[1]}="${bare[1]}" only names the function: add () to call it.`,
          fixes: [{ title: `Change to "${bare[1]}()"`, preferred: true, changes: [{ start: end, end, text: '()' }] }],
        });
        continue;
      }
      const name = handlerCall(value);
      if (!name || functions.has(name) || !allKnown) continue;
      const args = /\(([^)]*)\)/.exec(value)?.[1].trim();
      const params = args ? args.split(',').map((_a, i) => `\${${i + 1}:${['a', 'b', 'c', 'd'][i] ?? `p${i + 1}`}}`).join(', ') : '';
      const fn = (indent: string, eol: string): string => `function ${name}(${params}) {${eol}${indent}${ctx.indentUnit}$0${eol}${indent}}`;
      let fix: FixPlan;
      const last = inline[inline.length - 1];
      if (last) {
        const at = lineStart(text, last.closeStart) === last.closeStart || !text.slice(lineStart(text, last.closeStart), last.closeStart).trim()
          ? lineStart(text, last.closeStart) : last.closeStart;
        const indent = indentAt(text, last.tagStart) + ctx.indentUnit;
        fix = { title: `Create function ${name}() in this page's <script>`, preferred: true, changes: [{ start: at, end: at, text: `${escapeSnippet(ctx.eol + indent)}${fn(indent, ctx.eol)}${ctx.eol}`, snippet: true }] };
      } else if (linkedFile) {
        fix = { title: `Create function ${name}() in ${path.basename(linkedFile)}`, preferred: true, appendToFile: { path: linkedFile, snippet: fn('', '\n') + '\n' } };
      } else {
        const at = bodyEnd ? lineStart(text, bodyEnd.start) : text.length;
        const indent = bodyEnd ? indentAt(text, bodyEnd.start) + ctx.indentUnit : '';
        const e = ctx.eol;
        fix = { title: `Create function ${name}() in a new <script>`, preferred: true, changes: [{ start: at, end: at, text: `${indent}<script>${e}${indent}${ctx.indentUnit}${fn(indent + ctx.indentUnit, e)}${e}${indent}</script>${e}`, snippet: true }] };
      }
      const nameStart = valueStart + value.indexOf(name);
      problems.push({
        code: 'handler-missing', start: nameStart, end: nameStart + name.length, severity: 'error',
        message: `There is no function ${name} in this page's scripts${linkedFile ? ' or the files it loads' : ''}.`,
        fixes: [fix],
      });
    }
  }
  return problems;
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
  problems.push(...scriptProblems(text, view, tags, ctx));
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
      const remove: FixPlan = { title: `Remove </${t.name}>`, preferred: true, changes: [removeTag(text, t.start, t.end)] };
      // <h1>Title</h2>, <ul> … </ol>, <td>1</th>: the end tag of the open element, one character off.
      const top = stack[stack.length - 1];
      if (top && top.name.length >= 2 && t.name.length >= 2 && editDistance(top.name, t.name) <= 1) {
        stack.pop();
        problems.push({
          code: 'stray-end', start: ns, end: ne, severity: 'error', message: `</${t.name}> does not match <${top.name}>: it should be </${top.name}>.`,
          fixes: [{ title: `Change to </${top.name}>`, preferred: true, changes: [{ start: ns, end: ne, text: top.name }] }, { ...remove, preferred: false }],
        });
        continue;
      }
      problems.push({ code: 'stray-end', start: ns, end: ne, severity: 'error', message: `</${t.name}> has no matching opening tag.`, fixes: [remove] });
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
