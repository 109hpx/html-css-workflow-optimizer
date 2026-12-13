import type { FixPlan, PageProblem } from './pageRules';

const blank = (s: string): string => s.replace(/[^\n]/g, ' ');

/** Comments blanked, offsets kept; with `strings`, the contents of string and template literals too (quotes kept). */
export function maskJs(code: string, strings: boolean): string {
  let out = '';
  let i = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    const d = code[i + 1];
    if (c === '/' && (d === '/' || d === '*')) {
      const close = d === '/' ? code.indexOf('\n', i) : code.indexOf('*/', i + 2);
      const end = close === -1 ? n : d === '/' ? close : close + 2;
      out += blank(code.slice(i, end));
      i = end;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < n && code[j] !== c && (c === '`' || code[j] !== '\n')) j += code[j] === '\\' ? 2 : 1;
      const body = code.slice(i + 1, Math.min(j, n));
      const closed = j < n && code[j] === c;
      out += c + (strings ? blank(body) : body) + (closed ? c : '');
      i = closed ? j + 1 : Math.min(j, n);
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

// DOM and JavaScript names students type; a name that differs only in letter case is a typo.
const MEMBERS = [
  'getElementById', 'getElementsByClassName', 'getElementsByTagName', 'getElementsByName', 'querySelector', 'querySelectorAll',
  'innerHTML', 'innerText', 'textContent', 'outerHTML', 'addEventListener', 'removeEventListener', 'appendChild', 'removeChild',
  'createElement', 'createTextNode', 'setAttribute', 'getAttribute', 'removeAttribute', 'classList', 'className', 'style', 'value',
  'checked', 'length', 'push', 'pop', 'shift', 'unshift', 'splice', 'slice', 'indexOf', 'includes', 'join', 'split', 'toUpperCase',
  'toLowerCase', 'toFixed', 'toString', 'forEach', 'map', 'filter', 'reduce', 'sort', 'reverse', 'random', 'floor', 'ceil', 'round',
  'abs', 'sqrt', 'pow', 'max', 'min', 'log', 'error', 'write', 'writeln', 'getDate', 'getDay', 'getFullYear', 'getMonth', 'getHours',
  'getMinutes', 'getSeconds', 'parentElement', 'children', 'firstElementChild', 'nextElementSibling', 'onclick', 'onchange',
  'oninput', 'onload', 'onsubmit', 'onmouseover', 'onmouseout', 'onkeyup', 'preventDefault', 'trim', 'charAt', 'substring',
  'replace', 'src', 'href', 'display', 'backgroundColor', 'color', 'fontSize', 'fontWeight', 'width', 'height', 'border',
  'margin', 'padding', 'visibility', 'focus', 'submit', 'reset', 'selectedIndex', 'options', 'add', 'remove', 'toggle', 'contains',
  'startsWith', 'endsWith', 'repeat', 'padStart', 'parse', 'stringify', 'keys', 'values',
];
const MEMBER_BY_LOWER = new Map(MEMBERS.map(m => [m.toLowerCase(), m]));
const MEMBER_TYPOS: Readonly<Record<string, string>> = {
  lenght: 'length', legth: 'length', lengh: 'length', lentgh: 'length', lenth: 'length',
  getelementsbyid: 'getElementById', getelemntbyid: 'getElementById', getelementbyd: 'getElementById', getelementid: 'getElementById',
  getelementbyclassname: 'getElementsByClassName', getelementbytagname: 'getElementsByTagName',
  addeventlistner: 'addEventListener', addeventlisener: 'addEventListener', addevenlistener: 'addEventListener',
  apendchild: 'appendChild', appenchild: 'appendChild', querryselector: 'querySelector', queryselecter: 'querySelector',
  innerhmtl: 'innerHTML', inerhtml: 'innerHTML', innerhtlm: 'innerHTML', innertex: 'innerText', textcontext: 'textContent',
  valeu: 'value', vaule: 'value', vlaue: 'value', tofixe: 'toFixed', craeteelement: 'createElement', createlement: 'createElement',
  clasname: 'className', classlsit: 'classList', randon: 'random', flor: 'floor', floar: 'floor',
};
const GLOBAL_OBJECTS: Readonly<Record<string, string>> = {
  math: 'Math', MATH: 'Math', Document: 'document', DOCUMENT: 'document', docment: 'document', documnet: 'document',
  dokument: 'document', doument: 'document', Console: 'console', CONSOLE: 'console', konsole: 'console', consle: 'console',
};
/** Global objects a misspelled name before "." is compared with ("consol.log", "windoe.alert"). */
const KNOWN_GLOBALS = ['document', 'console', 'window', 'Math', 'JSON', 'Number', 'String', 'Array', 'Object', 'Date', 'localStorage', 'sessionStorage', 'navigator', 'location', 'history', 'Promise'];
/** True when the script gives the name a value somewhere (var, let, const, function, class, import, parameter, assignment). */
function declaredAnywhere(code: string, name: string): boolean {
  const n = name.split('$').join('\\$');
  return new RegExp(`(?:\\b(?:var|let|const|function|class|import)\\s+|[,(]\\s*)${n}\\b|(?<![\\w$.])${n}\\s*=(?!=)`).test(code);
}
const GLOBAL_FUNCTIONS = ['parseInt', 'parseFloat', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'alert', 'prompt', 'confirm', 'isNaN'];
const GLOBAL_BY_LOWER = new Map(GLOBAL_FUNCTIONS.map(f => [f.toLowerCase(), f]));
/** Names a page's onclick="…" may call without defining them. */
const BUILT_IN_CALLS = new Set([...GLOBAL_FUNCTIONS, 'console', 'window', 'document', 'location', 'history', 'event', 'this', 'return', 'if', 'Number', 'String', 'Math', 'print', 'open', 'close', 'scrollTo', 'fetch', 'eval']);

export interface ScriptContext {
  /** Ids of the page(s) the script runs in, with the tag of each element; undefined when no page is known. */
  ids?: Map<string, string>;
  classes?: Set<string>;
  /** "index.html" or "the page", for messages. */
  pageName: string;
  /** JSX (onClick is right there): letter-case checks of members are skipped. */
  jsx?: boolean;
}

/** Edit distance where swapping two neighbouring letters ("dvi" → "div") counts as one edit. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** 1 when two names have the same letters in another order. */
const sameLetters = (a: string, b: string): number => (a.split('').sort().join('') === b.toLowerCase().split('').sort().join('') ? 1 : 0);

/** Up to three names close to `name` (letter case, typos, a missing or extra character or two). */
export function closestNames(name: string, candidates: Iterable<string>): string[] {
  const want = name.toLowerCase();
  return [...new Set(candidates)]
    .map(c => ({ c, d: c.toLowerCase() === want ? 0 : editDistance(want, c.toLowerCase()) }))
    .filter(({ d }) => d <= Math.max(2, Math.floor(want.length / 3)))
    // On a tie: the same letters in another order ("tabel" → table, not label), then a similar length.
    .sort((a, b) => a.d - b.d || sameLetters(want, b.c) - sameLetters(want, a.c) || Math.abs(a.c.length - want.length) - Math.abs(b.c.length - want.length) || a.c.localeCompare(b.c))
    .slice(0, 3)
    .map(({ c }) => c);
}

const change = (title: string, start: number, end: number, text: string, preferred = false): FixPlan => ({ title, preferred, changes: [{ start, end, text }] });

/** Offset just after the ")" that closes the "(" at `open`, in code without strings and comments. */
function closingParen(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '(') depth++;
    else if (code[i] === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

/** Ids a script gives to elements it creates (el.id = "x", setAttribute("id", "x"), id="x" in HTML strings). */
function scriptIds(code: string): Set<string> {
  const out = new Set<string>();
  for (const m of code.matchAll(/\.id\s*=\s*(["'`])([\w-]+)\1|setAttribute\(\s*(["'])id\3\s*,\s*(["'`])([\w-]+)\4|\bid\s*=\s*\\?["']([\w-]+)/g)) {
    out.add(m[2] ?? m[5] ?? m[6]);
  }
  return out;
}

/** Names the script itself declares (variables, parameters, object keys, this.x = …, class methods). */
function ownNames(bare: string): Set<string> {
  const out = new Set<string>();
  for (const m of bare.matchAll(/\b(?:let|const|var|function|class)\s+([A-Za-z_$][\w$]*)|([A-Za-z_$][\w$]*)\s*:(?!:)|\bthis\s*\.\s*([A-Za-z_$][\w$]*)\s*=(?!=)|(?:^|[{};])\s*(?:static\s+|async\s+)*([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*\{/gm)) {
    out.add(m[1] ?? m[2] ?? m[3] ?? m[4]);
  }
  for (const m of bare.matchAll(/\(([^()]*)\)\s*(?:=>|\{)/g)) {
    for (const p of m[1].split(',')) {
      const name = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(p);
      if (name) out.add(name[1]);
    }
  }
  return out;
}

/** True when the script touches page elements as soon as it runs (outside any function or block). */
export function touchesDomAtLoad(code: string): boolean {
  const bare = maskJs(code, true);
  let depth = 0;
  for (let i = 0; i < bare.length; i++) {
    const c = bare[i];
    if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && c === 'd' && /^document\s*\.\s*(?:getElementById|getElementsBy\w+|querySelector(?:All)?|body)\b/.test(bare.slice(i, i + 60))
      && !/[\w$.]/.test(bare[i - 1] ?? '')) {
      return true;
    }
  }
  return false;
}

/** Start of the expression that ends at `end` (names, dots, calls and indexes), in code without strings. */
function operandStart(bare: string, end: number): number {
  let i = end;
  while (i > 0) {
    const c = bare[i - 1];
    if (/[\w$.]/.test(c) || (c === ' ' && bare[i - 2] === '.')) {
      i--;
    } else if (c === ')' || c === ']') {
      const open = c === ')' ? '(' : '[';
      let depth = 0;
      let j = i - 1;
      for (; j >= 0; j--) {
        if (bare[j] === c) depth++;
        else if (bare[j] === open && --depth === 0) break;
      }
      if (j < 0) return i;
      i = j;
    } else {
      break;
    }
  }
  while (/\s/.test(bare[i] ?? '')) i++;
  return i;
}

/** End of the expression that starts at `start` (names, dots, calls and indexes). */
function operandEnd(bare: string, start: number): number {
  let i = start;
  while (i < bare.length) {
    const c = bare[i];
    if (/[\w$.]/.test(c)) {
      i++;
    } else if (c === '(' || c === '[') {
      const close = c === '(' ? ')' : ']';
      let depth = 0;
      let j = i;
      for (; j < bare.length; j++) {
        if (bare[j] === c) depth++;
        else if (bare[j] === close && --depth === 0) break;
      }
      if (j >= bare.length) return i;
      i = j + 1;
    } else {
      break;
    }
  }
  return i;
}

const TEXT_TAGS = new Set(['input', 'textarea', 'select']);

/** Function names a script defines (declarations, and functions or arrows assigned to a name). */
export function definedFunctions(code: string): Set<string> {
  const out = new Set<string>();
  const masked = maskJs(code, true);
  for (const m of masked.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)|\b([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^()]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/g)) {
    out.add(m[1] ?? m[2]);
  }
  return out;
}

/** The function an inline handler calls: onclick="oblicz()" → "oblicz" (undefined for code that calls nothing defined). */
export function handlerCall(value: string): string | undefined {
  const m = /^\s*(?:return\s+)?([A-Za-z_$][\w$]*)\s*\(/.exec(value);
  return m && !BUILT_IN_CALLS.has(m[1]) ? m[1] : undefined;
}

/** Problems of one script; `base` is the offset of `code` in the checked document. */
export function checkScript(code: string, base: number, ctx: ScriptContext): PageProblem[] {
  const problems: PageProblem[] = [];
  const bare = maskJs(code, true);
  const at = (start: number, end: number): { start: number; end: number } => ({ start: base + start, end: base + end });
  const defined = definedFunctions(code);
  const own = ownNames(bare);

  // Letter case and typos in DOM / JavaScript names after a dot.
  for (const m of bare.matchAll(/\.\s*([A-Za-z_$][\w$]*)/g)) {
    const name = m[1];
    const lower = name.toLowerCase();
    const right = MEMBER_TYPOS[lower] ?? (ctx.jsx ? undefined : MEMBER_BY_LOWER.get(lower));
    if (!right || right === name || own.has(name)) continue;
    const start = m.index! + m[0].length - name.length;
    problems.push({
      code: 'js-name', ...at(start, start + name.length), severity: 'error',
      message: `"${name}" is not a JavaScript name: did you mean "${right}"? (letter case matters)`,
      fixes: [change(`Change to "${right}"`, base + start, base + start + name.length, right, true)],
    });
  }
  for (const m of bare.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?=\.\s*(?!prototype\b)[A-Za-z_$])/g)) {
    const name = m[1];
    // Only real misspellings: "data", "number" or "object" may well be a variable from another script.
    const near = KNOWN_GLOBALS.includes(name) || name.length < 5 || defined.has(name) || declaredAnywhere(bare, name)
      ? []
      : closestNames(name, KNOWN_GLOBALS).filter(n => {
        const d = editDistance(n.toLowerCase(), name.toLowerCase());
        return d >= 1 && d <= (name.length >= 7 ? 2 : 1) && !(n.toLowerCase() + 's' === name.toLowerCase());
      });
    const right = GLOBAL_OBJECTS[name] ?? near[0];
    if (!right || own.has(name)) continue;
    problems.push({
      code: 'js-name', ...at(m.index!, m.index! + m[1].length), severity: 'error',
      message: `"${m[1]}" is not defined: did you mean "${right}"?`,
      fixes: [change(`Change to "${right}"`, base + m.index!, base + m.index! + m[1].length, right, true)],
    });
  }
  for (const m of bare.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const right = GLOBAL_BY_LOWER.get(m[1].toLowerCase());
    if (!right || right === m[1] || defined.has(m[1]) || own.has(m[1])) continue;
    problems.push({
      code: 'js-name', ...at(m.index!, m.index! + m[1].length), severity: 'error',
      message: `"${m[1]}" is not defined: did you mean "${right}"? (letter case matters)`,
      fixes: [change(`Change to "${right}"`, base + m.index!, base + m.index! + m[1].length, right, true)],
    });
  }

  // if (a = 5): an assignment where a comparison was meant.
  for (const m of bare.matchAll(/\b(if|while)\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    const close = closingParen(bare, open);
    if (close < 0) continue;
    const cond = bare.slice(open + 1, close - 1);
    // Only at the top of the condition: while ((m = re.exec(s)) !== null) is a common, deliberate form.
    let depth = 0;
    let pos = -1;
    for (let i = 0; i < cond.length && pos < 0; i++) {
      const c = cond[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (c === '=' && depth === 0 && !/[=!<>+\-*/%&|^?]/.test(cond[i - 1] ?? '') && !/[=>]/.test(cond[i + 1] ?? '')) pos = open + 1 + i;
    }
    if (pos < 0 || /\b(?:let|const|var)\b/.test(cond)) continue;
    problems.push({
      code: 'js-assign-condition', ...at(pos, pos + 1), severity: 'warning',
      message: `"=" in this ${m[1]} assigns a value instead of comparing: use "==" or "===".`,
      fixes: [change('Change to "=="', base + pos, base + pos + 1, '==', true), change('Change to "==="', base + pos, base + pos + 1, '===')],
    });
  }

  // String arguments of DOM calls: event names, ids and classes.
  const literal = /(["'`])([^"'`\n]*)\1/y;
  const stringArg = (callEnd: number): { value: string; start: number; end: number; dynamic: boolean } | undefined => {
    let i = callEnd;
    while (/\s/.test(code[i] ?? '')) i++;
    literal.lastIndex = i;
    const m = literal.exec(code);
    if (!m) return undefined;
    const after = code.slice(i + m[0].length).trimStart();
    return { value: m[2], start: i + 1, end: i + 1 + m[2].length, dynamic: m[1] === '`' || after.startsWith('+') };
  };
  const ids = ctx.ids && new Set([...ctx.ids.keys(), ...scriptIds(code)]);
  const missing = (kind: 'id' | 'class', name: string, s: number, e: number, known: Set<string>): void => {
    const near = closestNames(name, known);
    problems.push({
      code: kind === 'id' ? 'js-missing-id' : 'js-missing-class', ...at(s, e), severity: 'warning',
      message: `No element in ${ctx.pageName} has ${kind === 'id' ? 'id' : 'class'} "${name}".`,
      fixes: near.map((n, i) => change(`Change to "${n}"`, base + s, base + e, n, i === 0)),
    });
  };
  // Letter case is reported above; the argument is checked as if the name were right.
  for (const m of bare.matchAll(/\.\s*(addEventListener|getElementById|getElementsByClassName|querySelector|querySelectorAll)\s*\(/gi)) {
    const arg = stringArg(m.index! + m[0].length);
    if (!arg || arg.dynamic) continue;
    const { value, start, end } = arg;
    const fn = MEMBER_BY_LOWER.get(m[1].toLowerCase()) ?? m[1];
    if (fn === 'addEventListener') {
      const ev = /^on([a-z]+)$/i.exec(value);
      if (ev) {
        problems.push({
          code: 'js-event-name', ...at(start, end), severity: 'error',
          message: `Event names have no "on" in addEventListener: use "${ev[1].toLowerCase()}".`,
          fixes: [change(`Change to "${ev[1].toLowerCase()}"`, base + start, base + end, ev[1].toLowerCase(), true)],
        });
      }
      continue;
    }
    if (fn === 'getElementById') {
      if (/^#/.test(value)) {
        problems.push({
          code: 'js-id-hash', ...at(start, end), severity: 'error',
          message: 'getElementById takes the id without "#".',
          fixes: [change(`Change to "${value.slice(1)}"`, base + start, base + end, value.slice(1), true)],
        });
      } else if (ids && value && !ids.has(value)) {
        missing('id', value, start, end, ids);
      }
      continue;
    }
    if (fn === 'getElementsByClassName') {
      if (/^\./.test(value)) {
        problems.push({
          code: 'js-class-dot', ...at(start, end), severity: 'error',
          message: 'getElementsByClassName takes the class name without ".".',
          fixes: [change(`Change to "${value.slice(1)}"`, base + start, base + end, value.slice(1), true)],
        });
      } else if (ctx.classes && value && !/\s/.test(value) && !ctx.classes.has(value)) {
        missing('class', value, start, end, ctx.classes);
      }
      continue;
    }
    // querySelector: a bare word that is an id or a class of the page lacks its "#" or ".".
    if (/^[\w-]+$/.test(value) && !/^(?:html|head|body|div|p|span|a|img|ul|ol|li|table|tr|td|th|h[1-6]|input|button|form|section|header|footer|main|nav|article|aside|select|option|label|textarea)$/i.test(value)) {
      const isId = ids?.has(value);
      const isClass = ctx.classes?.has(value);
      if (isId || isClass) {
        const fixed = `${isId ? '#' : '.'}${value}`;
        problems.push({
          code: 'js-selector-prefix', ...at(start, end), severity: 'warning',
          message: `querySelector needs "${isId ? '#' : '.'}" for ${isId ? 'an id' : 'a class'}: "${fixed}".`,
          fixes: [change(`Change to "${fixed}"`, base + start, base + end, fixed, true)],
        });
      }
    } else {
      const sel = /^([#.])([\w-]+)$/.exec(value);
      if (sel?.[1] === '#' && ids && !ids.has(sel[2])) missing('id', sel[2], start + 1, end, ids);
      if (sel?.[1] === '.' && ctx.classes && !ctx.classes.has(sel[2])) missing('class', sel[2], start + 1, end, ctx.classes);
    }
  }

  // "2" + "3" is "23": values of form fields are text.
  for (const m of bare.matchAll(/\.\s*value\b(?!\s*\.)\s*\+(?![+=])\s*/g)) {
    const valueEnd = m.index! + m[0].indexOf('value') + 5;
    const leftStart = operandStart(bare, valueEnd);
    const rightStart = m.index! + m[0].length;
    const rightEnd = operandEnd(bare, rightStart);
    const right = bare.slice(rightStart, rightEnd);
    if (!/\.\s*value$/.test(right) || /^(?:Number|parseInt|parseFloat)\b/.test(right)) continue;
    const left = code.slice(leftStart, valueEnd);
    problems.push({
      code: 'js-text-sum', ...at(leftStart, rightEnd), severity: 'warning',
      message: 'Form values are text: "2" + "3" gives "23". Turn them into numbers first.',
      fixes: [{
        title: 'Wrap both in Number(…)', preferred: true,
        changes: [
          { start: base + leftStart, end: base + valueEnd, text: `Number(${left})` },
          { start: base + rightStart, end: base + rightEnd, text: `Number(${code.slice(rightStart, rightEnd)})` },
        ],
      }],
    });
  }

  // getElementById('imie').innerHTML on an <input>, or .value on a <div>.
  if (ctx.ids) {
    const uses: { id: string; prop: string; start: number }[] = [];
    const idAt = (q: number): string | undefined => /^["']([\w-]+)["']/.exec(code.slice(q))?.[1];
    for (const m of bare.matchAll(/getElementById\(\s*(["'])\s*\1\s*\)\s*\.\s*(value|innerHTML|innerText|textContent)\b/g)) {
      const id = idAt(m.index! + m[0].indexOf(m[1]));
      if (id) uses.push({ id, prop: m[2], start: m.index! + m[0].length - m[2].length });
    }
    // var info = document.getElementById('info'); … info.value: the variable holds that element (when set only once).
    for (const m of bare.matchAll(/\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*document\s*\.\s*getElementById\(\s*(["'])\s*\2\s*\)\s*(?=;|\n|$)/g)) {
      let q = m.index! + m[0].indexOf('getElementById(') + 'getElementById('.length;
      while (/\s/.test(bare[q] ?? '')) q++;
      const id = idAt(q);
      const v = m[1].split('$').join('\\$');
      if (!id || (bare.match(new RegExp(`(?<![\\w$.])${v}\\s*=(?!=)`, 'g'))?.length ?? 0) > 1) continue;
      for (const u of bare.matchAll(new RegExp(`(?<![\\w$.])${v}\\s*\\.\\s*(value|innerHTML|innerText|textContent)\\b`, 'g'))) {
        uses.push({ id, prop: u[1], start: u.index! + u[0].length - u[1].length });
      }
    }
    for (const { id, prop, start } of uses) {
      const tag = ctx.ids.get(id);
      if (!tag) continue;
      const isField = TEXT_TAGS.has(tag);
      if (isField && prop !== 'value') {
        problems.push({
          code: 'js-wrong-property', ...at(start, start + prop.length), severity: 'warning',
          message: `#${id} is an <${tag}>: its text is in .value, not .${prop}.`,
          fixes: [change('Change to "value"', base + start, base + start + prop.length, 'value', true)],
        });
      } else if (!isField && prop === 'value' && /^(?:div|p|span|h[1-6]|section|article|main|header|footer|nav|aside|td|th|label|b|strong|i|em|a|ul|ol|table|form|body|pre|code|small|mark|figure|figcaption|blockquote)$/.test(tag)) {
        problems.push({
          code: 'js-wrong-property', ...at(start, start + prop.length), severity: 'warning',
          message: `#${id} is a <${tag}>, which has no value: use .innerHTML or .textContent.`,
          fixes: [change('Change to "innerHTML"', base + start, base + start + 5, 'innerHTML', true), change('Change to "textContent"', base + start, base + start + 5, 'textContent')],
        });
      }
    }
  }

  // addEventListener('click', oblicz()) and el.onclick = oblicz(): the function runs at once, not on the event.
  for (const m of bare.matchAll(/addEventListener\(\s*(["'`])\s*\1\s*,\s*([A-Za-z_$][\w$]*)\s*(\(\s*\))|\.\s*on[a-z]+\s*=\s*([A-Za-z_$][\w$]*)\s*(\(\s*\))\s*(?:;|$)/gm)) {
    const name = m[2] ?? m[4];
    const parens = m[3] ?? m[5];
    if (!defined.has(name)) continue;
    const end = m.index! + m[0].lastIndexOf(parens) + parens.length;
    const start = end - parens.length;
    problems.push({
      code: 'js-handler-called', ...at(start - name.length, end), severity: 'warning',
      message: `${name}() runs right now and its result becomes the handler: pass ${name} without ().`,
      fixes: [change(`Remove "()" after ${name}`, base + start, base + end, '', true)],
    });
  }
  return problems;
}
