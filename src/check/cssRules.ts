import { closestNames, editDistance } from './jsRules';
import { removeTag } from './pageRules';
import type { FixPlan, PageNames, PageProblem, TextChange } from './pageRules';

const shift = (c: TextChange, by: number): TextChange => ({ ...c, start: c.start + by, end: c.end + by });

const words = (s: string): string[] => s.trim().split(/\s+/);

export const CSS_PROPERTIES = new Set(words(`
accent-color align-content align-items align-self all animation animation-delay animation-direction animation-duration
animation-fill-mode animation-iteration-count animation-name animation-play-state animation-timing-function appearance
aspect-ratio backdrop-filter backface-visibility background background-attachment background-blend-mode background-clip
background-color background-image background-origin background-position background-position-x background-position-y
background-repeat background-size block-size border border-block border-block-end border-block-start border-bottom
border-bottom-color border-bottom-left-radius border-bottom-right-radius border-bottom-style border-bottom-width
border-collapse border-color border-image border-image-outset border-image-repeat border-image-slice border-image-source
border-image-width border-inline border-inline-end border-inline-start border-left border-left-color border-left-style
border-left-width border-radius border-right border-right-color border-right-style border-right-width border-spacing
border-style border-top border-top-color border-top-left-radius border-top-right-radius border-top-style border-top-width
border-width bottom box-decoration-break box-shadow box-sizing break-after break-before break-inside caption-side
caret-color clear clip clip-path color color-scheme column-count column-fill column-gap column-rule column-rule-color
column-rule-style column-rule-width column-span column-width columns contain container container-name container-type
content counter-increment counter-reset counter-set cursor direction display empty-cells fill filter flex flex-basis
flex-direction flex-flow flex-grow flex-shrink flex-wrap float font font-display font-family font-feature-settings
font-kerning font-size font-size-adjust font-stretch font-style font-variant font-variant-caps font-weight gap grid
grid-area grid-auto-columns grid-auto-flow grid-auto-rows grid-column grid-column-end grid-column-gap grid-column-start
grid-gap grid-row grid-row-end grid-row-gap grid-row-start grid-template grid-template-areas grid-template-columns
grid-template-rows height hyphens image-rendering inline-size inset inset-block inset-inline isolation justify-content
justify-items justify-self left letter-spacing line-break line-height list-style list-style-image list-style-position
list-style-type margin margin-block margin-block-end margin-block-start margin-bottom margin-inline margin-inline-end
margin-inline-start margin-left margin-right margin-top mask mask-image max-block-size max-height max-inline-size
max-width min-block-size min-height min-inline-size min-width mix-blend-mode object-fit object-position opacity order
orphans outline outline-color outline-offset outline-style outline-width overflow overflow-wrap overflow-x overflow-y
overscroll-behavior padding padding-block padding-bottom padding-inline padding-left padding-right padding-top
page-break-after page-break-before page-break-inside perspective perspective-origin place-content place-items place-self
pointer-events position quotes resize right rotate row-gap scale scroll-behavior scroll-margin scroll-padding
scroll-snap-align scroll-snap-type scrollbar-color scrollbar-gutter scrollbar-width shape-outside size src stroke
stroke-width tab-size table-layout text-align text-align-last text-decoration text-decoration-color text-decoration-line
text-decoration-style text-decoration-thickness text-emphasis text-indent text-justify text-orientation text-overflow
text-shadow text-transform text-underline-offset text-underline-position text-wrap top touch-action transform
transform-origin transform-style transition transition-delay transition-duration transition-property
transition-timing-function translate unicode-bidi unicode-range user-select vertical-align visibility white-space widows
width will-change word-break word-spacing word-wrap writing-mode z-index zoom
`));

export const CSS_COLORS = new Set(words(`
aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue
chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey
darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray
darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen
fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki
lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen
lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime
limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue
mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive
olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum
powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver
skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white
whitesmoke yellow yellowgreen transparent currentcolor
`));

/** Colors written in Polish. */
const POLISH_COLORS: Readonly<Record<string, string>> = {
  czerwony: 'red', zielony: 'green', niebieski: 'blue', czarny: 'black', bialy: 'white', 'biały': 'white', zolty: 'yellow',
  'żółty': 'yellow', szary: 'gray', pomaranczowy: 'orange', 'pomarańczowy': 'orange', rozowy: 'pink', 'różowy': 'pink',
  fioletowy: 'purple', brazowy: 'brown', 'brązowy': 'brown', granatowy: 'navy', zloty: 'gold', 'złoty': 'gold',
  srebrny: 'silver', turkusowy: 'turquoise', bezowy: 'beige', 'beżowy': 'beige', blekitny: 'lightblue', 'błękitny': 'lightblue',
};

const GLOBAL_VALUES = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);
const BORDER_STYLES = words('none hidden dotted dashed solid double groove ridge inset outset');
const KEYWORDS: Readonly<Record<string, string[]>> = {
  display: words('block inline inline-block flex inline-flex grid inline-grid none table table-row table-cell table-column table-caption table-row-group table-header-group table-footer-group table-column-group list-item contents flow-root'),
  position: words('static relative absolute fixed sticky'),
  float: words('left right none inline-start inline-end'),
  clear: words('left right both none inline-start inline-end'),
  'text-align': words('left right center justify start end match-parent justify-all'),
  visibility: words('visible hidden collapse'),
  overflow: words('visible hidden scroll auto clip'),
  'overflow-x': words('visible hidden scroll auto clip'),
  'overflow-y': words('visible hidden scroll auto clip'),
  'font-style': words('normal italic oblique'),
  'font-weight': words('normal bold bolder lighter'),
  'text-transform': words('none capitalize uppercase lowercase full-width'),
  'border-style': BORDER_STYLES,
  'box-sizing': words('content-box border-box'),
  'flex-direction': words('row row-reverse column column-reverse'),
  'flex-wrap': words('nowrap wrap wrap-reverse'),
  'justify-content': words('flex-start flex-end center space-between space-around space-evenly start end left right normal stretch'),
  'align-items': words('flex-start flex-end center baseline stretch start end normal self-start self-end'),
  'align-content': words('flex-start flex-end center space-between space-around space-evenly stretch start end normal baseline'),
  'align-self': words('auto flex-start flex-end center baseline stretch start end normal self-start self-end'),
  'white-space': words('normal nowrap pre pre-wrap pre-line break-spaces'),
  'list-style-type': words('disc circle square decimal decimal-leading-zero lower-roman upper-roman lower-alpha upper-alpha lower-latin upper-latin lower-greek none'),
  'list-style-position': words('inside outside'),
  cursor: words('auto default pointer text move not-allowed wait help crosshair grab grabbing progress none context-menu cell copy alias zoom-in zoom-out col-resize row-resize n-resize e-resize s-resize w-resize ne-resize nw-resize se-resize sw-resize ew-resize ns-resize all-scroll vertical-text no-drop'),
  'background-repeat': words('repeat repeat-x repeat-y no-repeat space round'),
  'background-attachment': words('scroll fixed local'),
  'object-fit': words('fill contain cover none scale-down'),
  'border-collapse': words('collapse separate'),
  'table-layout': words('auto fixed'),
  'text-overflow': words('clip ellipsis'),
  'word-break': words('normal break-all keep-all break-word'),
  direction: words('ltr rtl'),
};
/** Properties whose keywords may be mixed with lengths. */
const KEYWORDS_WITH_LENGTHS: Readonly<Record<string, string[]>> = {
  'vertical-align': words('baseline sub super text-top text-bottom middle top bottom'),
  'background-size': words('auto cover contain'),
};
/** Values students mean: the right keyword for a wrong one. */
const MEANT: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'text-align': { middle: 'center', centre: 'center', centered: 'center' },
  'align-items': { middle: 'center', centre: 'center' },
  'justify-content': { middle: 'center', centre: 'center', 'space-between ': 'space-between' },
  display: { flexbox: 'flex', 'inline-flexbox': 'inline-flex', hidden: 'none' },
  'vertical-align': { center: 'middle', centre: 'middle' },
  'font-weight': { bolt: 'bold', heavy: 'bold' },
};
const COLOR_PROPS = new Set(words('color background-color border-color border-top-color border-right-color border-bottom-color border-left-color outline-color text-decoration-color caret-color column-rule-color accent-color fill stroke'));
const TEXT_DECORATION_LINES = words('none underline overline line-through blink');
const BORDER_SHORTHANDS = new Set(words('border border-top border-right border-bottom border-left outline column-rule'));
/** Properties whose numbers need a unit (0 excepted). */
const LENGTH_PROPS = new Set(words(`
width height min-width min-height max-width max-height margin margin-top margin-right margin-bottom margin-left padding
padding-top padding-right padding-bottom padding-left top right bottom left font-size border-width border-top-width
border-right-width border-bottom-width border-left-width border-radius border-top-left-radius border-top-right-radius
border-bottom-left-radius border-bottom-right-radius gap row-gap column-gap grid-gap letter-spacing word-spacing text-indent
outline-width outline-offset flex-basis inset border border-top border-right border-bottom border-left outline box-shadow
text-shadow background-position background-size perspective column-width border-spacing
`));
const UNITS = new Set(words('px em rem % vh vw vmin vmax ch ex pt pc cm mm in q fr s ms deg rad grad turn dpi dpcm dppx x svh lvh dvh svw lvw dvw cqw cqh cqi cqb lh rlh'));
export const HTML_TAGS = new Set(words(`
a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code col colgroup data
datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header
hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript object ol
optgroup option output p param picture pre progress q rp rt ruby s samp script search section select slot small source span
strong style sub summary sup table tbody td template textarea tfoot th thead time title tr track u ul var video wbr
svg path circle rect line polyline polygon ellipse g text tspan use symbol defs image marker
`));
const KEYFRAME_SELECTOR = /^\s*(?:from|to|\d+(?:\.\d+)?%)(?:\s*,\s*(?:from|to|\d+(?:\.\d+)?%))*\s*$/i;

export interface CssContext {
  eol: string;
  indentUnit: string;
  /** Ids and classes of the page(s) the stylesheet styles; undefined when unknown. */
  names?: PageNames;
  pageName?: string;
}

const blank = (s: string): string => s.replace(/[^\n]/g, ' ');

/** Comments blanked, string contents blanked (quotes kept), offsets unchanged. */
export function maskCss(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, blank)
    .replace(/(["'])((?:\\.|(?!\1)[^\\\n])*)\1?/g, (m, q: string, body: string) => q + blank(body) + m.slice(1 + body.length));
}

const change = (title: string, start: number, end: number, text: string, preferred = false): FixPlan => ({ title, preferred, changes: [{ start, end, text }] });

interface Frame {
  kind: 'root' | 'rules' | 'decls' | 'keyframes';
  prelude: { start: number; end: number };
  /** Start of the first rule nested in a declaration block (CSS nesting, or a missing "}"). */
  nested?: number;
  props: Map<string, { start: number; end: number; value: string }>;
}

interface Token {
  text: string;
  start: number;
  end: number;
}

/** Top-level tokens of a value (functions and strings kept whole), offsets relative to the value. */
function tokens(masked: string): Token[] {
  const out: Token[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i <= masked.length; i++) {
    const c = masked[i] ?? ' ';
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    const sep = depth === 0 && (/\s/.test(c) || c === ',' || c === '/');
    if (!sep && start < 0) start = i;
    if (sep && start >= 0) {
      out.push({ text: masked.slice(start, i), start, end: i });
      start = -1;
    }
  }
  return out;
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)([a-zA-Z%]*)$/;

/** Problems of one declaration list (a rule's body, or a style="…" attribute); `base` is the offset of `text`. */
export function checkDeclarations(text: string, base: number, ctx: CssContext): PageProblem[] {
  const problems: PageProblem[] = [];
  const frame: Frame = { kind: 'decls', prelude: { start: 0, end: 0 }, props: new Map() };
  const masked = maskCss(text);
  let depth = 0;
  let segStart = 0;
  for (let i = 0; i <= masked.length; i++) {
    const c = masked[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    if (i === masked.length || (c === ';' && depth === 0)) {
      problems.push(...declarationSegment(text, masked, segStart, i, base, frame, ctx));
      segStart = i + 1;
    }
  }
  return problems;
}

/** One "property: value" segment of a declaration block, between `start` and `end` of `text`. */
function declarationSegment(text: string, masked: string, start: number, end: number, base: number, frame: Frame, ctx: CssContext): PageProblem[] {
  const problems: PageProblem[] = [];
  const at = (s: number, e: number): { start: number; end: number } => ({ start: base + s, end: base + e });
  let seg = masked.slice(start, end);
  if (!seg.trim() || /^\s*@/.test(seg)) return problems;

  // "// comment" lines: not CSS.
  for (const m of seg.matchAll(/(^|\n)([ \t]*)(\/\/[^\n]*)/g)) {
    const s = start + m.index! + m[1].length + m[2].length;
    const comment = text.slice(s, s + m[3].length);
    problems.push({
      code: 'css-comment', ...at(s, s + 2), severity: 'error',
      message: 'CSS has no // comments: everything up to the next ";" or "}" is ignored. Use /* … */.',
      fixes: [change('Change to /* … */', base + s, base + s + comment.length, `/* ${comment.slice(2).trim()} */`, true)],
    });
    seg = seg.slice(0, m.index! + m[1].length) + blank(m[2] + m[3]) + seg.slice(m.index! + m[0].length);
  }
  if (!seg.trim()) return problems;
  // The segment with its // comments blanked, read with the document's offsets.
  const local: Sliceable = { slice: (a: number, b?: number) => seg.slice(a - start, b === undefined ? undefined : b - start) };

  // A declaration followed by another on the next line without ";" between them.
  const parts: [number, number][] = [];
  let partStart = start;
  for (const m of seg.matchAll(/\n([ \t]*)(-{0,2}[a-zA-Z][\w-]*)[ \t]*:/g)) {
    const name = m[2].toLowerCase();
    const lineAt = start + m.index!;
    const before = local.slice(partStart, lineAt);
    if (!before.includes(':') || (!CSS_PROPERTIES.has(name) && !name.startsWith('--'))) continue;
    const valueEnd = partStart + before.trimEnd().length;
    problems.push({
      code: 'css-semicolon', ...at(valueEnd - 1, valueEnd), severity: 'error',
      message: `";" is missing at the end of this line: "${m[2]}" on the next line is read as part of this value.`,
      fixes: [change('Add ";"', base + valueEnd, base + valueEnd, ';', true)],
    });
    parts.push([partStart, lineAt]);
    partStart = lineAt + 1;
  }
  parts.push([partStart, end]);
  for (const [s, e] of parts) problems.push(...declaration(text, local, s, e, base, frame, ctx));
  return problems;
}

interface Sliceable {
  slice(start: number, end?: number): string;
}

function declaration(text: string, masked: Sliceable, start: number, end: number, base: number, frame: Frame, ctx: CssContext): PageProblem[] {
  const problems: PageProblem[] = [];
  const at = (s: number, e: number): { start: number; end: number } => ({ start: base + s, end: base + e });
  const seg = masked.slice(start, end);
  const lead = seg.length - seg.trimStart().length;
  const s0 = start + lead;
  const body = masked.slice(s0, start + seg.trimEnd().length);
  if (!body) return problems;
  const colon = body.indexOf(':');
  let nameText = body.slice(0, Math.max(colon, 0)).trim();
  let valueOffset = s0 + colon + 1;
  if (colon < 0) {
    const eq = /^(-{0,2}[a-zA-Z][\w-]*)\s*=\s*\S/.exec(body);
    const space = /^(-{0,2}[a-zA-Z][\w-]*)\s+\S/.exec(body);
    if (eq && CSS_PROPERTIES.has(eq[1].toLowerCase())) {
      const p = s0 + body.indexOf('=');
      problems.push({
        code: 'css-colon', ...at(p, p + 1), severity: 'error', message: 'Use ":" between a property and its value, not "=".',
        fixes: [change('Change to ":"', base + s0 + eq[1].length, base + p + 1, ':', true)],
      });
      nameText = eq[1];
      valueOffset = p + 1;
    } else if (space && CSS_PROPERTIES.has(space[1].toLowerCase())) {
      const p = s0 + space[1].length;
      problems.push({
        code: 'css-colon', ...at(s0, p), severity: 'error', message: `":" is missing after "${space[1]}".`,
        fixes: [change('Add ":"', base + p, base + p, ':', true)],
      });
      nameText = space[1];
      valueOffset = p;
    } else {
      problems.push({ code: 'css-declaration', ...at(s0, s0 + body.length), severity: 'error', message: 'Expected "property: value;" here.', fixes: [] });
      return problems;
    }
  }
  const nameStart = s0;
  const name = nameText.toLowerCase();
  const rawValue = text.slice(valueOffset, start + seg.trimEnd().length);
  const maskedValue = masked.slice(valueOffset, start + seg.trimEnd().length);

  if (!/^-{0,2}[a-zA-Z][\w-]*$/.test(nameText)) {
    // "background color": a space where the property has "-".
    const joined = nameText.trim().split(/\s+/).join('-').toLowerCase();
    const near = /^[a-z\s-]+$/i.test(nameText) ? (CSS_PROPERTIES.has(joined) ? [joined] : closestNames(joined, CSS_PROPERTIES).slice(0, 1)) : [];
    problems.push({
      code: 'css-declaration', ...at(nameStart, nameStart + nameText.length), severity: 'error',
      message: `"${nameText}" is not a property name${near.length ? `: did you mean "${near[0]}"?` : '.'}`,
      fixes: near.map(n => change(`Change to "${n}"`, base + nameStart, base + nameStart + nameText.length, n, true)),
    });
    return problems;
  }
  if (name.startsWith('--') || /^-(?:webkit|moz|ms|o)-/.test(name)) return problems;
  if (!CSS_PROPERTIES.has(name)) {
    const near = closestNames(name, CSS_PROPERTIES);
    problems.push({
      code: 'css-property', ...at(nameStart, nameStart + nameText.length), severity: 'error',
      message: near.length ? `Unknown property "${nameText}": did you mean "${near[0]}"?` : `Unknown property "${nameText}".`,
      fixes: near.map((n, i) => change(`Change to "${n}"`, base + nameStart, base + nameStart + nameText.length, n, i === 0)),
    });
    return problems;
  }

  // !important and its typos.
  let valueText = maskedValue;
  const bang = /!\s*([a-zA-Z]*)\s*$/.exec(valueText);
  if (bang) {
    if (bang[1].toLowerCase() !== 'important') {
      const s = valueOffset + bang.index;
      problems.push({
        code: 'css-important', ...at(s, s + bang[0].trimEnd().length), severity: 'error', message: `"${bang[0].trim()}" is not valid: write "!important".`,
        fixes: [change('Change to "!important"', base + s, base + s + bang[0].trimEnd().length, '!important', true)],
      });
    }
    valueText = valueText.slice(0, bang.index);
  }
  if (!valueText.trim()) {
    problems.push({ code: 'css-value', ...at(nameStart, nameStart + nameText.length), severity: 'error', message: `"${nameText}" has no value.`, fixes: [] });
    return problems;
  }

  // The same property again in this rule: the earlier one has no effect.
  // Functions and vendor values (-webkit-box) are fallbacks written on purpose.
  const plain = !/[(]|(?:^|\s)-(?:webkit|moz|ms|o)-/.test(valueText);
  const earlier = frame.props.get(name);
  // Different units are a fallback on purpose: min-height: 100vh; min-height: 100dvh.
  const units = (v: string): string => [...v.matchAll(/\d([a-z%]+)/gi)].map(m => m[1].toLowerCase()).sort().join(',');
  if (earlier && plain && earlier.value !== valueText.trim() && units(earlier.value) === units(valueText)) {
    problems.push({
      code: 'css-duplicate', start: earlier.start, end: earlier.end, severity: 'warning',
      message: `"${name}" is set again later in this rule, so this value is never used.`,
      fixes: [],
    });
  }
  if (plain) frame.props.set(name, { start: base + nameStart, end: base + nameStart + nameText.length, value: valueText.trim() });

  const toks = tokens(valueText).map(t => ({ ...t, raw: rawValue.slice(t.start, t.end) }));
  if (toks.some(t => /^var\(/i.test(t.text)) || toks.some(t => GLOBAL_VALUES.has(t.text.toLowerCase()))) return problems;
  const vAt = (t: Token): { start: number; end: number } => at(valueOffset + t.start, valueOffset + t.end);
  const fixTok = (t: Token, title: string, to: string, preferred = false): FixPlan => change(title, base + valueOffset + t.start, base + valueOffset + t.end, to, preferred);

  // Numbers: "10 px", unknown units, missing units.
  const unitless: Token[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const num = NUMBER.exec(t.text);
    if (!num) continue;
    const unit = num[1].toLowerCase();
    const next = toks[i + 1];
    if (!unit && next && UNITS.has(next.text.toLowerCase()) && /^\s+$/.test(valueText.slice(t.end, next.start))) {
      problems.push({
        code: 'css-unit-space', ...at(valueOffset + t.start, valueOffset + next.end), severity: 'error',
        message: `No space is allowed between the number and its unit: "${t.text}${next.text}".`,
        fixes: [change(`Change to "${t.text}${next.text}"`, base + valueOffset + t.start, base + valueOffset + next.end, `${t.text}${next.text}`, true)],
      });
      i++;
      continue;
    }
    if (unit && !UNITS.has(unit) && !/^e\d*$/.test(unit)) {
      // Equally close units: the common ones first ("pz" is px rather than pc or pt).
      const common = ['px', 'em', 'rem', 'vh', 'vw', 's', 'ms', 'deg', 'fr'];
      const rank = (u: string): number => (common.includes(u) ? common.indexOf(u) : common.length);
      const near = closestNames(unit, UNITS).filter(u => u !== '%').sort((x, y) => rank(x) - rank(y));
      problems.push({
        code: 'css-unit', ...vAt(t), severity: 'error', message: `"${unit}" is not a CSS unit${near.length ? `: did you mean "${near[0]}"?` : '.'}`,
        fixes: near.map((u, k) => fixTok(t, `Change to "${t.text.slice(0, t.text.length - unit.length)}${u}"`, t.text.slice(0, t.text.length - unit.length) + u, k === 0)),
      });
      continue;
    }
    if (!unit && Number(t.text) !== 0 && LENGTH_PROPS.has(name)) unitless.push(t);
  }
  if (unitless.length) {
    problems.push({
      code: 'css-no-unit', ...vAt(unitless[0]), severity: 'error',
      message: `${unitless.map(t => t.text).join(', ')} need${unitless.length === 1 ? 's' : ''} a unit (px, %, em…): a number alone is ignored by the browser.`,
      fixes: [{ title: `Add px${unitless.length > 1 ? ' to every number' : ''}`, preferred: true, changes: unitless.map(t => ({ start: base + valueOffset + t.end, end: base + valueOffset + t.end, text: 'px' })) }],
    });
  }

  // Colors.
  for (const t of toks) {
    if (/^#/.test(t.text) && !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t.text)) {
      problems.push({ code: 'css-color', ...vAt(t), severity: 'error', message: `"${t.text}" is not a color: # needs 3, 4, 6 or 8 hexadecimal digits (0-9, a-f).`, fixes: [] });
    }
  }
  const idents = toks.filter(t => /^-?[a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ][\wÀ-ɏ-]*$/.test(t.text) && !/^-(?:webkit|moz|ms|o)-/i.test(t.text));
  const badColor = (t: Token & { raw: string }): void => {
    const word = t.raw.toLowerCase();
    const polish = POLISH_COLORS[word];
    const near = polish ? [polish] : closestNames(word, CSS_COLORS);
    problems.push({
      code: 'css-color', ...vAt(t), severity: 'error',
      message: `"${t.raw}" is not a CSS color${near.length ? `: did you mean "${near[0]}"?` : '.'}`,
      fixes: near.map((n, k) => fixTok(t, `Change to "${n}"`, n, k === 0)),
    });
  };
  if (COLOR_PROPS.has(name) && toks.length === 1 && idents.length === 1 && !CSS_COLORS.has(idents[0].text.toLowerCase())) badColor(idents[0]);
  if ((name === 'background') && toks.length === 1 && idents.length === 1) {
    const w = idents[0].text.toLowerCase();
    if (!CSS_COLORS.has(w) && w !== 'none' && (POLISH_COLORS[w] || closestNames(w, CSS_COLORS).length)) badColor(idents[0]);
  }
  if (BORDER_SHORTHANDS.has(name)) {
    for (const t of idents) {
      const w = t.text.toLowerCase();
      if (CSS_COLORS.has(w) || BORDER_STYLES.includes(w) || ['thin', 'medium', 'thick', 'auto'].includes(w)) continue;
      const near = POLISH_COLORS[w] ? [POLISH_COLORS[w]] : closestNames(w, [...BORDER_STYLES, ...CSS_COLORS, 'thin', 'medium', 'thick']);
      problems.push({
        code: 'css-value', ...vAt(t), severity: 'error',
        message: `"${t.raw}" is not a border style, width or color${near.length ? `: did you mean "${near[0]}"?` : '.'}`,
        fixes: near.map((n, k) => fixTok(t, `Change to "${n}"`, n, k === 0)),
      });
    }
  }

  // text-decoration: underline / overline / line-through, a style and a color.
  if (name === 'text-decoration' || name === 'text-decoration-line') {
    const ok = [...TEXT_DECORATION_LINES, ...(name === 'text-decoration' ? ['solid', 'double', 'dotted', 'dashed', 'wavy', 'auto', 'from-font'] : [])];
    for (const t of idents) {
      const w = t.text.toLowerCase();
      if (ok.includes(w) || (name === 'text-decoration' && CSS_COLORS.has(w))) continue;
      const near = POLISH_COLORS[w] && name === 'text-decoration' ? [POLISH_COLORS[w]] : closestNames(w, ok);
      problems.push({
        code: 'css-value', ...vAt(t), severity: 'error',
        message: `"${t.raw}" is not a value of ${name}${near.length ? `: did you mean "${near[0]}"?` : ` (${TEXT_DECORATION_LINES.join(', ')}).`}`,
        fixes: near.map((n, k) => fixTok(t, `Change to "${n}"`, n, k === 0)),
      });
    }
  }

  // Keyword values.
  const allowed = KEYWORDS[name] ?? KEYWORDS_WITH_LENGTHS[name];
  if (allowed) {
    for (const t of idents) {
      const w = t.text.toLowerCase();
      if (allowed.includes(w) || (name === 'font-weight' && /^\d+$/.test(w))) continue;
      const meant = MEANT[name]?.[w];
      const near = meant ? [meant] : closestNames(w, allowed);
      const hint = name === 'float' && w === 'center' ? ' To center a block use margin: 0 auto; for text use text-align: center.' : '';
      problems.push({
        code: 'css-value', ...vAt(t), severity: 'error',
        message: `"${t.raw}" is not a value of ${name}${near.length ? `: did you mean "${near[0]}"?` : ` (${allowed.slice(0, 8).join(', ')}${allowed.length > 8 ? '…' : ''}).`}${hint}`,
        fixes: near.map((n, k) => fixTok(t, `Change to "${n}"`, n, k === 0)),
      });
    }
  }
  return problems;
}

/** A selector's type selectors (the tag names it uses), with offsets relative to the prelude. */
function typeSelectors(prelude: string): Token[] {
  const out: Token[] = [];
  const clean = prelude.replace(/\[[^\]]*\]|\([^)]*\)/g, blank);
  for (const m of clean.matchAll(/(^|[\s,>+~(])([a-zA-Z][\w-]*)/g)) {
    const start = m.index! + m[1].length;
    out.push({ text: m[2], start, end: start + m[2].length });
  }
  return out;
}

/** Problems of a stylesheet (a .css file or a <style> block); `base` is the offset of `css` in the checked document. */
export function checkCss(css: string, base: number, ctx: CssContext): PageProblem[] {
  const problems: PageProblem[] = [];
  const masked = maskCss(css);
  const at = (s: number, e: number): { start: number; end: number } => ({ start: base + s, end: base + e });
  const stack: Frame[] = [{ kind: 'root', prelude: { start: 0, end: 0 }, props: new Map() }];
  let segStart = 0;
  let depth = 0;
  const trimmed = (s: number, e: number): { start: number; end: number } => {
    const text = masked.slice(s, e);
    const lead = text.length - text.trimStart().length;
    return { start: s + lead, end: s + text.trimEnd().length };
  };

  const checkSelector = (s: number, e: number, inKeyframes: boolean): void => {
    const prelude = masked.slice(s, e);
    if (inKeyframes || /^\s*@/.test(prelude) || KEYFRAME_SELECTOR.test(prelude)) return;
    // "// comment" before a selector: it becomes part of the selector and the browser drops the whole rule.
    let clean = prelude;
    for (const m of prelude.matchAll(/(^|\n)([ \t]*)(\/\/[^\n]*)/g)) {
      const at0 = s + m.index! + m[1].length + m[2].length;
      const comment = css.slice(at0, at0 + m[3].length);
      problems.push({
        code: 'css-comment', ...at(at0, at0 + 2), severity: 'error',
        message: 'CSS has no // comments: this line becomes part of the selector below, so the browser ignores that whole rule. Use /* … */.',
        fixes: [change('Change to /* … */', base + at0, base + at0 + comment.length, `/* ${comment.slice(2).trim()} */`, true)],
      });
      clean = clean.slice(0, m.index! + m[1].length) + blank(m[2] + m[3]) + clean.slice(m.index! + m[0].length);
    }
    for (const t of typeSelectors(clean)) {
      const w = t.text.toLowerCase();
      if (HTML_TAGS.has(w) || w.includes('-')) continue;
      const before = prelude[t.start - 1] ?? '';
      if (before === ':' || before === '.' || before === '#' || before === '-') continue;
      const ids = ctx.names?.ids;
      const classes = ctx.names?.classes;
      const fixes: FixPlan[] = [];
      const p0 = base + s + t.start;
      const p1 = base + s + t.end;
      if (ids?.has(t.text)) fixes.push(change(`Change to "#${t.text}" (the id)`, p0, p1, `#${t.text}`, true));
      if (classes?.has(t.text)) fixes.push(change(`Change to ".${t.text}" (the class)`, p0, p1, `.${t.text}`, !fixes.length));
      // "dvi" is a misspelled tag; "menu1" or "lewy_panel" are rather an id or a class.
      const tags = /[\d_]/.test(t.text) ? [] : closestNames(w, HTML_TAGS).filter(n => editDistance(n, w) <= (w.length >= 7 ? 2 : 1)).slice(0, 2);
      for (const tag of tags) fixes.push(change(`Change to "${tag}"`, p0, p1, tag, !fixes.length));
      if (!ids && !fixes.some(f => f.title.includes('(the'))) {
        // Without the page "#" or "." is a guess: Ctrl+. offers both, "fix all" leaves the choice to you.
        fixes.push(change(`Change to "#${t.text}" (an id)`, p0, p1, `#${t.text}`), change(`Change to ".${t.text}" (a class)`, p0, p1, `.${t.text}`));
      }
      if (!fixes.length) {
        for (const n of closestNames(t.text, [...(ids?.keys() ?? []), ...(classes ?? [])])) {
          fixes.push(change(`Change to "${ids?.has(n) ? '#' : '.'}${n}"`, p0, p1, `${ids?.has(n) ? '#' : '.'}${n}`, !fixes.length));
        }
      }
      problems.push({
        code: 'css-selector', ...at(s + t.start, s + t.end), severity: 'error',
        message: `<${t.text}> is not an HTML element${ids?.has(t.text) ? `: #${t.text} is an id` : classes?.has(t.text) ? `: .${t.text} is a class` : ': ids need "#", classes need "."'}${ctx.pageName ? ` (${ctx.pageName})` : ''}.`,
        fixes,
      });
    }
  };

  for (let i = 0; i < masked.length; i++) {
    const c = masked[i];
    const top = stack[stack.length - 1];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    if (depth > 0) continue;
    if (c === '{') {
      const p = trimmed(segStart, i);
      if (top.kind === 'decls') {
        top.nested ??= p.start;
        stack.push({ kind: 'decls', prelude: p, props: new Map() });
      } else {
        const atRule = /^@([\w-]+)/.exec(masked.slice(p.start, p.end))?.[1].toLowerCase();
        if (!atRule) checkSelector(p.start, p.end, top.kind === 'keyframes');
        const kind = atRule && /^(?:media|supports|container|layer|document|scope|starting-style)$/.test(atRule) ? 'rules'
          : atRule?.endsWith('keyframes') ? 'keyframes' : 'decls';
        stack.push({ kind, prelude: p, props: new Map() });
      }
      segStart = i + 1;
    } else if (c === '}') {
      if (top.kind === 'root') {
        problems.push({
          code: 'css-brace', ...at(i, i + 1), severity: 'error', message: 'This "}" closes nothing.',
          fixes: [{ title: 'Remove this "}"', preferred: true, changes: [shift(removeTag(css, i, i + 1), base)] }],
        });
      } else {
        if (top.kind === 'decls') problems.push(...declarationSegment(css, masked, segStart, i, base, top, ctx));
        stack.pop();
      }
      segStart = i + 1;
    } else if (c === ';') {
      if (top.kind === 'decls') {
        problems.push(...declarationSegment(css, masked, segStart, i, base, top, ctx));
      } else if (!/^\s*@/.test(masked.slice(segStart, i))) {
        // "selector" then declarations without "{": the selector line lost its brace.
        const seg = masked.slice(segStart, i);
        const decl = /\n([ \t]*)(-{0,2}[a-zA-Z][\w-]*)[ \t]*:/.exec(seg);
        const sel = trimmed(segStart, segStart + (decl?.index ?? 0));
        if (decl && sel.end > sel.start && CSS_PROPERTIES.has(decl[2].toLowerCase()) && !masked.slice(sel.start, sel.end).includes(':')) {
          problems.push({
            code: 'css-brace', ...at(sel.start, sel.end), severity: 'error', message: `"{" is missing after the selector "${css.slice(sel.start, sel.end)}".`,
            fixes: [change('Add " {"', base + sel.end, base + sel.end, ' {', true)],
          });
          const frame: Frame = { kind: 'decls', prelude: sel, props: new Map() };
          stack.push(frame);
          problems.push(...declarationSegment(css, masked, segStart + decl.index, i, base, frame, ctx));
        } else if (masked.slice(segStart, i).trim()) {
          const s = trimmed(segStart, i);
          problems.push({ code: 'css-declaration', ...at(s.start, s.end), severity: 'error', message: 'This declaration is outside any rule: put it inside "selector { … }".', fixes: [] });
        }
      }
      segStart = i + 1;
    }
  }
  const top = stack[stack.length - 1];
  if (top.kind === 'decls' && masked.slice(segStart).trim()) problems.push(...declarationSegment(css, masked, segStart, masked.length, base, top, ctx));

  // Unclosed rules: the outermost one gets the fix (before its first nested rule, or at the end).
  const open = stack.slice(1);
  if (open.length) {
    const outer = open[0];
    let fixAt = masked.length;
    if (outer.kind === 'decls' && outer.nested !== undefined) fixAt = masked.lastIndexOf('\n', outer.nested - 1) + 1;
    const lineEnd = fixAt === masked.length && masked.length && !masked.endsWith('\n') ? ctx.eol : '';
    const indent = /^[ \t]*/.exec(css.slice(css.lastIndexOf('\n', outer.prelude.start - 1) + 1))![0];
    problems.push({
      code: 'css-brace', ...at(outer.prelude.start, outer.prelude.end), severity: 'error',
      message: `"${css.slice(outer.prelude.start, outer.prelude.end).slice(0, 40)}" has no closing "}".`,
      fixes: [change(outer.nested !== undefined ? 'Add "}" before the next rule' : 'Add "}" at the end', base + fixAt, base + fixAt, `${lineEnd}${indent}}${ctx.eol}`, true)],
    });
  }
  return problems.sort((x, y) => x.start - y.start);
}
