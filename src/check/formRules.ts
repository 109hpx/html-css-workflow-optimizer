import * as path from 'path';
import { phpBlocks, phpCode } from '../sync/htmlParse';
import { closestNames } from './jsRules';
import {
  FixPlan, PageContext, PageProblem, Tag, attrValue, escapeSnippet, indentAt, lineStart, markupView, nameRange, parseTags,
} from './pageRules';

const FIELD_TAGS = new Set(['input', 'select', 'textarea', 'button']);
const NOT_SENT_TYPES = /^(?:submit|reset|button|image)$/i;
const PAGE_FILE = /\.(?:html?|php)$/i;
const MAX_PAGES = 40;
const samePath = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const blank = (s: string): string => s.replace(/[^\n]/g, ' ');

interface AttrAt {
  value: string;
  start: number;
  end: number;
}

export interface FormField {
  name: string;
  tag: string;
  type: string;
}

export interface PageForm {
  tag: Tag;
  /** Offset of the end of the form (its </form>, or the end of the page). */
  end: number;
  action?: AttrAt;
  method: 'get' | 'post';
  methodAttr?: AttrAt;
  fields: FormField[];
  /** Fields without a name attribute (not sent). */
  unnamed: Tag[];
  /** Names, method or fields come from PHP: unknown. */
  dynamic: boolean;
}

/** The forms of a page with their fields. */
export function pageForms(text: string): PageForm[] {
  const view = markupView(text);
  const tags = parseTags(view);
  const forms: PageForm[] = [];
  const literal = (a: AttrAt | undefined): boolean => !a || text.slice(a.start, a.end) === a.value;
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    if (t.closing || t.name !== 'form') continue;
    let j = i + 1;
    while (j < tags.length && tags[j].name !== 'form') j++;
    const end = j < tags.length ? tags[j].start : text.length;
    const action = attrValue(view, t, 'action');
    const methodAttr = attrValue(view, t, 'method');
    let dynamic = !literal(action) || !literal(methodAttr);
    // PHP inside the form that prints fields.
    if (/<(?:input|select|textarea|button)\b|\bname\s*=/i.test(phpCode(text.slice(t.end, end)))) dynamic = true;
    const fields: FormField[] = [];
    const unnamed: Tag[] = [];
    for (const f of tags.slice(i + 1, j)) {
      if (f.closing || !FIELD_TAGS.has(f.name)) continue;
      const name = attrValue(view, f, 'name');
      const type = (attrValue(view, f, 'type')?.value ?? (f.name === 'button' ? 'submit' : 'text')).toLowerCase();
      if (!literal(name)) dynamic = true;
      else if (name && name.value.trim()) fields.push({ name: name.value.trim().replace(/\[\]$/, ''), tag: f.name, type });
      else if (f.name !== 'button' && !NOT_SENT_TYPES.test(type)) unnamed.push(f);
    }
    forms.push({
      tag: t, end, action, methodAttr, fields, unnamed, dynamic,
      method: /^\s*post\s*$/i.test(methodAttr?.value ?? '') ? 'post' : 'get',
    });
  }
  return forms;
}

/** Absolute path of the file a form sends to: its action, or the page itself without one. */
function formTarget(form: PageForm, pageFile: string, resolve: (ref: string) => string | undefined): string | undefined {
  const value = form.action?.value.trim();
  if (!value) return pageFile;
  return resolve(value);
}

/** Only the PHP blocks of a text, as written; everything else blanked, offsets unchanged. */
function phpOnly(text: string): string {
  let out = '';
  let last = 0;
  for (const [s, e] of phpBlocks(text)) {
    out += blank(text.slice(last, s)) + text.slice(s, e);
    last = e;
  }
  return out + blank(text.slice(last));
}

/** PHP code of a text with comments and string contents blanked (quotes kept), offsets unchanged. */
export function maskPhpCode(text: string): string {
  const code = phpOnly(text);
  let out = '';
  let i = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    if (c === '#' || (c === '/' && code[i + 1] === '/')) {
      let end = code.indexOf('\n', i);
      if (end === -1) end = n;
      const close = code.indexOf('?>', i);
      if (close !== -1 && close < end) end = close;
      out += blank(code.slice(i, end));
      i = end;
    } else if (c === '/' && code[i + 1] === '*') {
      const close = code.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      out += blank(code.slice(i, end));
      i = end;
    } else if (c === '<' && code.startsWith('<<<', i)) {
      // Heredoc / nowdoc: its text is a string up to the line that starts with the closing name.
      const open = /^<<<[ \t]*(["']?)([A-Za-z_]\w*)\1[ \t]*\r?\n/.exec(code.slice(i));
      const close = open ? new RegExp(`^[ \\t]*${open[2]}\\b`, 'm').exec(code.slice(i + open[0].length)) : null;
      if (!open || !close) {
        out += c;
        i++;
        continue;
      }
      const end = i + open[0].length + close.index + close[0].length;
      out += '"' + blank(code.slice(i + 1, end - 1)) + '"';
      i = end;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && code[j] !== c) j += code[j] === '\\' ? 2 : 1;
      out += c + blank(code.slice(i + 1, Math.min(j, n))) + (j < n ? c : '');
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out.slice(0, n);
}

/** Which superglobals a PHP text reads. */
export function readsInput(text: string): { post: boolean; get: boolean; request: boolean } {
  const code = maskPhpCode(text);
  return { post: /\$_POST\b/.test(code), get: /\$_GET\b/.test(code), request: /\$_REQUEST\b/.test(code) };
}

/** A PHP variable name for a form field: "imię" → $imię, "e-mail" → $e_mail. */
const phpVar = (field: string): string => {
  const name = field.replace(/[^\p{L}\p{N}_]/gu, '_');
  return `$${/^\d/.test(name) ? `_${name}` : name}`;
};

/** A new PHP file that reads the fields a form sends. */
export function receiverSkeleton(form: PageForm, eol: string): string {
  const source = form.method === 'post' ? '$_POST' : '$_GET';
  const seen = new Set<string>();
  const lines = form.fields
    .filter(f => !NOT_SENT_TYPES.test(f.type) && !seen.has(f.name) && seen.add(f.name))
    .map(f => `${phpVar(f.name)} = ${source}['${f.name}'];`);
  return ['<?php', ...lines, '', '?>', ''].join(eol);
}

/** Problems of the forms of a page: missing target files, fields without a name, a method the target does not read. */
function formProblems(text: string, ctx: PageContext): PageProblem[] {
  const problems: PageProblem[] = [];
  for (const form of pageForms(text)) {
    const target = ctx.file ? formTarget(form, ctx.file, ctx.resolve) : form.action?.value.trim() ? ctx.resolve(form.action.value) : undefined;
    const toPhp = /\.php$/i.test(target ?? '') || (!form.action?.value.trim() && ctx.languageId === 'php');

    if (form.action && target && form.action.value.trim() && !ctx.exists(target)) {
      const name = path.basename(target);
      const dirPart = form.action.value.slice(0, form.action.value.replace(/[?#].*$/, '').lastIndexOf('/') + 1);
      const similar = closestNames(name, ctx.siblings(path.dirname(target)).filter(n => PAGE_FILE.test(n)));
      const fixes: FixPlan[] = similar.map((n, i) => ({
        title: `Change to "${dirPart}${n}"`, preferred: i === 0, changes: [{ start: form.action!.start, end: form.action!.end, text: `${dirPart}${n}` }],
      }));
      fixes.push(/\.php$/i.test(name) && !form.dynamic
        ? { title: `Create "${form.action.value.replace(/[?#].*$/, '')}" that reads the form's fields`, createFile: target, fileContent: receiverSkeleton(form, ctx.eol) }
        : { title: `Create "${form.action.value.replace(/[?#].*$/, '')}"`, createFile: target });
      problems.push({
        code: 'form-action-missing', start: form.action.start, end: form.action.end, severity: 'error',
        message: `The form sends to "${form.action.value}", which does not exist.`, fixes,
      });
    }

    if (toPhp || form.method === 'post') {
      for (const f of form.unnamed) {
        const [ns, ne] = nameRange(f);
        const at = f.start + 1 + f.name.length + f.attrs.trimEnd().length;
        const id = /(?<![\w:-])id\s*=\s*["']?([\w-]+)/i.exec(f.attrs)?.[1];
        problems.push({
          code: 'field-no-name', start: ns, end: ne, severity: 'warning',
          message: `This <${f.name}> has no name, so its value is not sent${target ? ` to "${path.basename(target)}"` : ''}.`,
          fixes: [{ title: 'Add name', preferred: true, changes: [{ start: at, end: at, text: ` name="\${1:${escapeSnippet(id ?? '')}}"`, snippet: true }] }],
        });
      }
    }

    // The target reads only $_POST but the form sends with GET (or the other way round).
    if (!form.dynamic && target && /\.php$/i.test(target)) {
      const php = ctx.file && samePath(target, ctx.file) ? text : ctx.exists(target) ? ctx.readFile?.(target) : undefined;
      if (php === undefined) continue;
      const reads = readsInput(php);
      if (reads.request) continue;
      const wants = reads.post && !reads.get ? 'post' : reads.get && !reads.post ? 'get' : undefined;
      if (!wants || wants === form.method) continue;
      const [ns, ne] = nameRange(form.tag);
      const at = form.tag.start + 1 + form.tag.name.length + form.tag.attrs.trimEnd().length;
      const change = form.methodAttr
        ? { start: form.methodAttr.start, end: form.methodAttr.end, text: wants }
        : { start: at, end: at, text: ` method="${wants}"` };
      problems.push({
        code: 'form-method', start: ns, end: ne, severity: 'warning',
        message: `"${path.basename(target)}" reads $_${wants.toUpperCase()}, but this form sends with ${form.method.toUpperCase()}${form.methodAttr ? '' : ' (the default when method is missing)'}.`,
        fixes: [{ title: form.methodAttr ? `Change to method="${wants}"` : `Add method="${wants}"`, preferred: true, changes: [change] }],
      });
    }
  }
  return problems;
}

/** Forms (of this file and of the pages next to it) that send to the PHP file being checked. */
function formsSendingHere(text: string, ctx: PageContext): { page: string; form: PageForm }[] | undefined {
  if (!ctx.file) return undefined;
  const file = ctx.file;
  const dir = path.dirname(file);
  const out: { page: string; form: PageForm }[] = [];
  const add = (page: string, pageText: string): void => {
    for (const form of pageForms(pageText)) {
      const target = formTarget(form, path.join(dir, page), ctx.resolve);
      if (target && samePath(target, file)) out.push({ page, form });
    }
  };
  add(path.basename(file), text);
  let read = 0;
  for (const name of ctx.siblings(dir)) {
    if (!PAGE_FILE.test(name) || samePath(name, path.basename(file)) || ++read > MAX_PAGES) continue;
    const pageText = ctx.readFile?.(path.join(dir, name));
    if (pageText === undefined) return undefined;
    add(name, pageText);
  }
  return out;
}

/** Problems of the PHP code: form fields it reads that no form sends, the wrong superglobal, and mysqli mistakes. */
function phpProblems(text: string, ctx: PageContext): PageProblem[] {
  const problems: PageProblem[] = [];
  const code = maskPhpCode(text);
  const raw = phpOnly(text);

  const forms = formsSendingHere(text, ctx);
  if (forms?.length && !forms.some(f => f.form.dynamic)) {
    const names = [...new Set(forms.flatMap(f => f.form.fields.map(x => x.name)))];
    const pages = [...new Set(forms.map(f => f.page))].join(', ');
    for (const m of code.matchAll(/\$_(POST|GET|REQUEST)\s*\[\s*(["'])/g)) {
      const keyStart = m.index! + m[0].length;
      const close = raw.indexOf(m[2], keyStart);
      if (close < 0) continue;
      const key = raw.slice(keyStart, close);
      if (!key || /[$\s{]/.test(key) || names.includes(key)) continue;
      const near = closestNames(key, names);
      problems.push({
        code: 'form-field-missing', start: keyStart, end: close, severity: 'warning',
        message: `No field named "${key}" in the form sending to this file (${pages}${names.length ? `: ${names.join(', ')}` : ', which has no named fields'}).`,
        fixes: near.map((n, i) => ({ title: `Change to "${n}"`, preferred: i === 0, changes: [{ start: keyStart, end: close, text: n }] })),
      });
    }
    // $_POST read, but every form of the other pages sends with GET (or the other way round); a form of this
    // file is reported on its <form> tag instead.
    const others = forms.filter(f => f.page !== path.basename(ctx.file!));
    for (const [used, other] of [['POST', 'GET'], ['GET', 'POST']] as const) {
      const all = [...code.matchAll(new RegExp(`\\$_${used}\\b`, 'g'))];
      if (!all.length || !others.length || others.length !== forms.length) continue;
      if (new RegExp(`\\$_(?:${other}|REQUEST)\\b`).test(code) || !forms.every(f => f.form.method === other.toLowerCase())) continue;
      const fixes: FixPlan[] = [{
        title: `Change $_${used} to $_${other} in this file`, preferred: true,
        changes: all.map(m => ({ start: m.index!, end: m.index! + used.length + 2, text: `$_${other}` })),
      }];
      problems.push({
        code: 'form-method', start: all[0].index!, end: all[0].index! + used.length + 2, severity: 'warning',
        message: `The form sending to this file (${pages}) uses ${other}, so $_${used} is empty.`, fixes,
      });
    }
  }

  // mysqli: the connection, the queries and the results.
  const connect = /(\$\w+)\s*=\s*@?\s*(mysqli_connect|new\s+mysqli)\s*\(/.exec(code);
  const conn = connect?.[1] ?? '$conn';
  // A file that only connects (db.php, polaczenie.php) is included by the pages that query: they close it.
  const queries = /\bmysqli_(?!connect\b)\w+\s*\(|->\s*(?:query|prepare)\s*\(/.test(code) || /["']\s*(?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(phpOnly(text));
  if (connect && queries && !/\bmysqli_close\s*\(|->\s*close\s*\(\s*\)/.test(code)) {
    const lastUse = code.lastIndexOf(conn);
    const block = phpBlocks(text).find(([s, e]) => lastUse >= s && lastUse < e);
    const indent = indentAt(text, connect.index);
    const line = `${connect[2] === 'mysqli_connect' ? `mysqli_close(${conn})` : `${conn}->close()`};`;
    let change: { start: number; end: number; text: string };
    if (block && text.slice(block[1] - 2, block[1]) === '?>') {
      const closeAt = block[1] - 2;
      const ls = lineStart(text, closeAt);
      change = text.slice(ls, closeAt).trim()
        ? { start: closeAt, end: closeAt, text: `${line} ` }
        : { start: ls, end: ls, text: `${indent}${line}${ctx.eol}` };
    } else {
      const atEnd = text.length;
      change = { start: atEnd, end: atEnd, text: `${/\n$/.test(text) ? '' : ctx.eol}${indent}${line}${ctx.eol}` };
    }
    const nameStart = connect.index + connect[0].indexOf(connect[2]);
    problems.push({
      code: 'mysqli-close', start: nameStart, end: nameStart + connect[2].length, severity: 'warning',
      message: `The connection in ${conn} is never closed: add ${line}`,
      fixes: [{ title: `Add ${line} at the end`, preferred: true, changes: [change] }],
    });
  }

  const sqlVars = new Set<string>();
  for (const m of raw.matchAll(/(\$\w+)\s*=\s*(["'])\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|REPLACE|SHOW)\b/gi)) {
    if (code.slice(m.index!, m.index! + m[1].length) !== m[1]) continue; // in a comment or a string
    const name = m[1];
    sqlVars.add(name);
    const semi = code.indexOf(';', m.index! + m[0].length);
    if (semi < 0) continue;
    const later = code.slice(semi + 1);
    const used = new RegExp(`${name.replace('$', '\\$')}\\b(?!\\s*\\.?=(?!=))`).test(later);
    if (used) continue;
    const indent = indentAt(text, m.index!);
    const select = /^(?:SELECT|SHOW)$/i.test(m[3]);
    const call = connect?.[2] === 'mysqli_connect' || !connect ? `mysqli_query(${conn}, ${name})` : `${conn}->query(${name})`;
    const insert = `${ctx.eol}${indent}${select ? `$wynik = ${call}` : call};`;
    problems.push({
      code: 'sql-not-sent', start: m.index!, end: m.index! + name.length, severity: 'warning',
      message: `The query in ${name} is never sent to the database.`,
      fixes: [{ title: `Add ${select ? '$wynik = ' : ''}${call};`, preferred: true, changes: [{ start: semi + 1, end: semi + 1, text: insert }] }],
    });
  }

  for (const m of code.matchAll(/\bmysqli_query\s*\(\s*(\$\w+)\s*(?:,\s*(\$\w+)\s*)?\)/g)) {
    const [first, second] = [m[1], m[2]];
    const firstAt = m.index! + m[0].indexOf(first);
    if (!second && connect && first !== conn) {
      problems.push({
        code: 'mysqli-query-args', start: firstAt, end: firstAt + first.length, severity: 'error',
        message: `mysqli_query needs the connection first: mysqli_query(${conn}, ${first}).`,
        fixes: [{ title: `Change to mysqli_query(${conn}, ${first})`, preferred: true, changes: [{ start: firstAt, end: firstAt, text: `${conn}, ` }] }],
      });
    } else if (second && sqlVars.has(first) && second === conn) {
      const secondAt = m.index! + m[0].lastIndexOf(second);
      problems.push({
        code: 'mysqli-query-args', start: firstAt, end: secondAt + second.length, severity: 'error',
        message: `mysqli_query takes the connection first and the SQL second: mysqli_query(${conn}, ${first}).`,
        fixes: [{ title: `Change to mysqli_query(${conn}, ${first})`, preferred: true, changes: [{ start: firstAt, end: secondAt + second.length, text: `${conn}, ${first}` }] }],
      });
    }
  }

  // SQL variable → the variable that holds its mysqli_query result (whichever argument is the SQL).
  const results = new Map<string, string>();
  for (const m of code.matchAll(/(\$\w+)\s*=\s*(?:mysqli_query\s*\(\s*(\$\w+)\s*(?:,\s*(\$\w+))?|\$\w+\s*->\s*query\s*\(\s*(\$\w+))/g)) {
    const sql = [m[2], m[3], m[4]].find(v => v && sqlVars.has(v));
    if (sql && !results.has(sql)) results.set(sql, m[1]);
  }
  for (const m of code.matchAll(/\bmysqli_fetch_(?:assoc|array|row|object|all)\s*\(\s*(\$\w+)/g)) {
    if (!sqlVars.has(m[1])) continue;
    const at = m.index! + m[0].length - m[1].length;
    const result = results.get(m[1]);
    problems.push({
      code: 'mysqli-fetch-sql', start: at, end: at + m[1].length, severity: 'error',
      message: `${m[1]} holds the SQL text: rows come from the result of mysqli_query${result ? `, ${result}` : ''}.`,
      fixes: result ? [{ title: `Change to ${result}`, preferred: true, changes: [{ start: at, end: at + m[1].length, text: result }] }] : [],
    });
  }
  return problems;
}

/** Form and PHP problems of a page (the forms of HTML and PHP pages; the PHP code of PHP files). */
export function checkFormsAndPhp(text: string, ctx: PageContext): PageProblem[] {
  const problems = formProblems(text, ctx);
  if (ctx.languageId === 'php') problems.push(...phpProblems(text, ctx));
  return problems;
}
