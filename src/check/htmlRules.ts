import { maskPhp } from '../sync/htmlParse';
import { HTML_TAGS, checkCss, checkDeclarations } from './cssRules';
import { closestNames, editDistance } from './jsRules';
import { FixPlan, PageContext, PageProblem, Tag, attrValue, markupView, pageNames, parseTags } from './pageRules';

const words = (s: string): string[] => s.trim().split(/\s+/);

/** Old tags browsers still know: not reported as typos. */
const OLD_TAGS = new Set(words('center font big strike tt marquee frame frameset noframes acronym applet basefont dir blink nobr'));
const ATTRIBUTES = new Set(words(`
accesskey autocapitalize autofocus class contenteditable dir draggable enterkeyhint hidden id inert inputmode is itemid
itemprop itemref itemscope itemtype lang nonce part popover popovertarget popovertargetaction slot spellcheck style tabindex
title translate role href target rel download hreflang type media src alt width height srcset sizes loading decoding
crossorigin usemap ismap referrerpolicy fetchpriority name value placeholder required readonly disabled checked selected
multiple min max step minlength maxlength pattern size autocomplete form formaction formmethod formenctype formnovalidate
formtarget list accept capture action method enctype novalidate accept-charset for label rows cols wrap colspan rowspan
headers scope span charset content http-equiv async defer integrity nomodule controls autoplay loop muted poster preload
playsinline cite datetime open reversed start kind srclang default shape coords sandbox allow allowfullscreen frameborder
border cellpadding cellspacing align valign bgcolor color face summary data high low optimum dirname manifest xmlns version
language marginwidth marginheight scrolling noresize nowrap compact clear hspace vspace abbr axis background link text vlink
alink longdesc codebase classid archive standby declare valuetype codetype profile blocking shadowrootmode as rev ping
srcdoc imagesrcset imagesizes property typeof vocab prefix resource about content rules frame char charoff nohref scheme
allowtransparency results autosave autocorrect incremental event exportparts controlslist disablepictureinpicture
virtualkeyboardpolicy writingsuggestions shadowrootclonable shadowrootdelegatesfocus command commandfor closedby alpha
colorspace switch ref key
`));
const EVENTS = new Set(words(`
onabort onafterprint onanimationend onbeforeprint onbeforeunload onblur oncanplay onchange onclick oncontextmenu oncopy oncut
ondblclick ondrag ondragend ondragenter ondragleave ondragover ondragstart ondrop onended onerror onfocus onfocusin
onfocusout onhashchange oninput oninvalid onkeydown onkeypress onkeyup onload onloadeddata onmousedown onmouseenter
onmouseleave onmousemove onmouseout onmouseover onmouseup onoffline ononline onpaste onpause onplay onpointerdown
onpointerup onpointermove onpopstate onreset onresize onscroll onsearch onseeked onselect onstorage onsubmit ontimeupdate
ontoggle ontouchend ontouchmove ontouchstart ontransitionend onunload onvolumechange onwheel
`));
/** Attributes written on the wrong element: <img href> means <img src>. */
const MEANT_ATTR: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  '*': { classname: 'class', htmlfor: 'for' },
  img: { href: 'src', source: 'src', link: 'src' },
  a: { src: 'href', link: 'href' },
  link: { src: 'href' },
  script: { href: 'src' },
  iframe: { href: 'src' },
  audio: { href: 'src' },
  video: { href: 'src' },
  source: { href: 'src' },
  form: { href: 'action', src: 'action' },
  label: { to: 'for' },
};
const INPUT_TYPES = words('text password email number tel url search date time datetime-local month week color range checkbox radio file submit reset button image hidden');
const BUTTON_TYPES = words('submit reset button');
const ATTR = /(?:^|\s)([^\s"'=<>/]+)(\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?/g;

const change = (title: string, start: number, end: number, text: string, preferred = false): FixPlan => ({ title, preferred, changes: [{ start, end, text }] });

/** Offsets of tags inside <svg> and <math> (their own vocabulary). */
function foreignRanges(tags: Tag[]): [number, number][] {
  const out: [number, number][] = [];
  for (const t of tags) {
    if (t.closing || (t.name !== 'svg' && t.name !== 'math')) continue;
    const close = tags.find(c => c.closing && c.name === t.name && c.start > t.start);
    out.push([t.start, close ? close.end : Number.MAX_SAFE_INTEGER]);
  }
  return out;
}

/** HTML problems beyond structure: misspelled tags and attributes, wrong types, labels, self-closed scripts, CSS in the page. */
export function checkHtml(text: string, ctx: PageContext): PageProblem[] {
  const problems: PageProblem[] = [];
  const view = markupView(text);
  const tags = parseTags(view);
  const foreign = foreignRanges(tags);
  const inForeign = (t: Tag): boolean => foreign.some(([s, e]) => t.start > s && t.start < e);
  const names = pageNames(text, ctx.languageId);
  const css = { eol: ctx.eol, indentUnit: ctx.indentUnit, names, pageName: 'this page' };

  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    if (inForeign(t)) continue;
    const nameStart = t.start + (t.closing ? 2 : 1);
    const rawName = text.slice(nameStart, nameStart + t.name.length);

    // A misspelled tag: rename it and its end tag.
    if (!HTML_TAGS.has(t.name) && !OLD_TAGS.has(t.name) && !t.name.includes('-') && !t.name.includes(':')) {
      const near = closestNames(t.name, HTML_TAGS).slice(0, 3);
      const fixes = near.map((n, k): FixPlan => {
        const changes = [{ start: nameStart, end: nameStart + t.name.length, text: n }];
        if (!t.closing) {
          let depth = 0;
          for (const c of tags.slice(i + 1)) {
            if (c.name !== t.name) continue;
            if (!c.closing) depth++;
            else if (depth-- === 0) {
              changes.push({ start: c.start + 2, end: c.start + 2 + c.name.length, text: n });
              break;
            }
          }
        }
        return { title: `Change to <${t.closing ? '/' : ''}${n}>`, preferred: k === 0, changes };
      });
      problems.push({
        code: 'html-tag', start: nameStart, end: nameStart + t.name.length, severity: 'error',
        message: `<${rawName}> is not an HTML element${near.length ? `: did you mean <${near[0]}>?` : '.'}`, fixes,
      });
    }
    if (t.closing) continue;

    // <script src="a.js" />: a script never closes itself, the rest of the page becomes script.
    if (t.name === 'script' && t.selfClosing) {
      const slash = t.end - 2;
      problems.push({
        code: 'html-script-self-closed', start: nameStart, end: nameStart + 6, severity: 'error',
        message: '<script … /> does not close the script: everything after it is read as JavaScript. Write <script …></script>.',
        fixes: [change('Change to <script …></script>', /\s/.test(text[slash - 1]) ? slash - 1 : slash, t.end, '></script>', true)],
      });
    }

    // Attributes.
    const attrsStart = t.start + 1 + t.name.length;
    for (const m of t.attrs.matchAll(ATTR)) {
      const attr = m[1];
      const lower = attr.toLowerCase();
      const s = attrsStart + m.index! + m[0].indexOf(attr);
      if (text.slice(s, s + attr.length) !== attr || !/^[a-z][a-z0-9-]*$/i.test(attr)) continue;
      const meant = MEANT_ATTR[t.name]?.[lower] ?? MEANT_ATTR['*'][lower];
      if (meant) {
        problems.push({
          code: 'html-attr', start: s, end: s + attr.length, severity: 'error',
          message: `<${t.name}> takes ${meant}, not ${attr}.`,
          fixes: [change(`Change to "${meant}"`, s, s + attr.length, meant, true)],
        });
        continue;
      }
      // data-, aria- and framework attributes (v-if, x-data, hx-get, ng-model) all have a "-".
      if (ATTRIBUTES.has(lower) || EVENTS.has(lower) || lower.includes('-')) continue;
      const pool = lower.startsWith('on') ? EVENTS : ATTRIBUTES;
      // Short names need a closer match: "nam" is name, but "x" is nothing.
      const near = closestNames(lower, pool).filter(n => lower.length > 4 || editDistance(lower, n) <= 1).slice(0, 3);
      if (!near.length) continue;
      problems.push({
        code: 'html-attr', start: s, end: s + attr.length, severity: 'error',
        message: `"${attr}" is not an attribute: did you mean "${near[0]}"?`,
        fixes: near.map((n, k) => change(`Change to "${n}"`, s, s + attr.length, n, k === 0)),
      });
    }

    // type="txt" on <input>, type="sumbit" on <button>.
    const type = (t.name === 'input' || t.name === 'button') ? attrValue(view, t, 'type') : undefined;
    if (type && text.slice(type.start, type.end) === type.value) {
      const allowed = t.name === 'input' ? INPUT_TYPES : BUTTON_TYPES;
      const v = type.value.trim().toLowerCase();
      if (v && !allowed.includes(v)) {
        const near = closestNames(v, allowed);
        problems.push({
          code: 'html-type', start: type.start, end: type.end, severity: 'error',
          message: `"${type.value}" is not a type of <${t.name}>${near.length ? `: did you mean "${near[0]}"?` : ` (${allowed.join(', ')}).`}`,
          fixes: near.map((n, k) => change(`Change to "${n}"`, type.start, type.end, n, k === 0)),
        });
      }
    }

    // <label for="x"> without an element with id="x".
    const forAttr = t.name === 'label' && names.ids ? attrValue(view, t, 'for') : undefined;
    if (forAttr && names.ids && forAttr.value.trim() && !names.ids.has(forAttr.value) && text.slice(forAttr.start, forAttr.end) === forAttr.value) {
      // A one- or two-letter id is only matched when it differs in case ("A" for "a").
      const near = closestNames(forAttr.value, names.ids.keys()).filter(n => forAttr.value.length > 2 || n.toLowerCase() === forAttr.value.toLowerCase());
      problems.push({
        code: 'html-label-for', start: forAttr.start, end: forAttr.end, severity: 'warning',
        message: `No element has id="${forAttr.value}", so clicking this label does nothing.`,
        fixes: near.map((n, k) => change(`Change to "${n}"`, forAttr.start, forAttr.end, n, k === 0)),
      });
    }

    // <link href="styl.css"> without rel="stylesheet" is not applied.
    if (t.name === 'link' && /\.css(?:[?#]|$)/i.test(attrValue(view, t, 'href')?.value ?? '') && attrValue(view, t, 'rel') === undefined) {
      const at = attrsStart + t.attrs.trimEnd().length;
      problems.push({
        code: 'html-link-rel', start: nameStart, end: nameStart + 4, severity: 'error',
        message: 'The stylesheet is not used without rel="stylesheet".',
        fixes: [change('Add rel="stylesheet"', at, at, ' rel="stylesheet"', true)],
      });
    }

    // Backslashes in paths work on Windows only.
    for (const a of ['src', 'href', 'action']) {
      const v = attrValue(view, t, a);
      if (!v || !v.value.includes('\\') || /^[a-z]+:/i.test(v.value) || text.slice(v.start, v.end) !== v.value) continue;
      const fixed = v.value.replace(/\\/g, '/');
      problems.push({
        code: 'html-backslash', start: v.start, end: v.end, severity: 'error',
        message: `Use "/" in paths: "${v.value}" works on Windows only, not in other browsers or on a server.`,
        fixes: [change(`Change to "${fixed}"`, v.start, v.end, fixed, true)],
      });
    }

    // style="…"
    const style = attrValue(view, t, 'style');
    if (style && style.value.trim() && text.slice(style.start, style.end) === style.value) problems.push(...checkDeclarations(style.value, style.start, css));
  }

  // <style> blocks.
  const masked = maskPhp(text).replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
  for (const m of masked.matchAll(/(<style\b(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)<\/style\s*>/gi)) {
    const start = m.index! + m[1].length;
    const body = text.slice(start, start + m[2].length);
    if (!body.includes('<?')) problems.push(...checkCss(body, start, css));
  }
  return problems.sort((a, b) => a.start - b.start);
}
