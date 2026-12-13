// Text of the HTML generators, without VS Code: snippets use \t for one indentation unit and $1… for Tab stops.

export function tableSnippet(rows: number, cols: number, header: boolean): string {
  let stop = 1;
  const row = (cell: 'th' | 'td'): string =>
    `\t<tr>\n${Array.from({ length: cols }, () => `\t\t<${cell}>$${stop++}</${cell}>`).join('\n')}\n\t</tr>`;
  const lines = ['<table>'];
  for (let r = 0; r < rows; r++) lines.push(row(header && r === 0 ? 'th' : 'td'));
  lines.push('</table>$0');
  return lines.join('\n');
}

export function listSnippet(tag: 'ul' | 'ol', items: number): string {
  return [`<${tag}>`, ...Array.from({ length: items }, (_, i) => `\t<li>$${i + 1}</li>`), `</${tag}>$0`].join('\n');
}

export type LayoutKind = 'two' | 'three' | 'stacked';

export interface LayoutInfo {
  label: string;
  detail: string;
  columns: string[];
  widths: number[];
}

export const LAYOUTS: Readonly<Record<LayoutKind, LayoutInfo>> = {
  two: {
    label: 'Banner, left and right panels, footer',
    detail: '#baner · #lewy | #prawy · #stopka',
    columns: ['lewy', 'prawy'],
    widths: [30, 70],
  },
  three: {
    label: 'Banner, left, middle and right panels, footer',
    detail: '#baner · #lewy | #srodkowy | #prawy · #stopka',
    columns: ['lewy', 'srodkowy', 'prawy'],
    widths: [25, 50, 25],
  },
  stacked: {
    label: 'Banner, left panel, right panel split in two, footer',
    detail: '#baner · #lewy | #prawy (#prawy-gorny above #prawy-dolny) · #stopka',
    columns: ['lewy', 'prawy'],
    widths: [30, 70],
  },
};

/** "30 70", "30%, 70%" or "30/70" → [30, 70]; undefined when it does not give one width per column. */
export function parseWidths(text: string, columns: number): number[] | undefined {
  const parts = text.split(/[\s,;/|]+/).map(p => p.replace(/%$/, '')).filter(Boolean);
  if (parts.length !== columns || !parts.every(p => /^\d{1,3}$/.test(p))) return undefined;
  const widths = parts.map(Number);
  return widths.every(w => w > 0) && widths.reduce((a, b) => a + b, 0) <= 100 ? widths : undefined;
}

export function layoutSnippet(kind: LayoutKind): string {
  let stop = 2;
  const block = (id: string, tag = 'section'): string[] => {
    if (kind === 'stacked' && id === 'prawy') {
      return [`\t<${tag} id="prawy">`, `\t\t<div id="prawy-gorny">`, `\t\t\t$${stop++}`, `\t\t</div>`, `\t\t<div id="prawy-dolny">`, `\t\t\t$${stop++}`, `\t\t</div>`, `\t</${tag}>`];
    }
    return [`\t<${tag} id="${id}">`, `\t\t$${stop++}`, `\t</${tag}>`];
  };
  return [
    '<header id="baner">',
    '\t<h1>$1</h1>',
    '</header>',
    '<main id="kontener">',
    ...LAYOUTS[kind].columns.flatMap(id => block(id)),
    '</main>',
    '<footer id="stopka">',
    `\t$${stop}`,
    '</footer>$0',
  ].join('\n');
}

export interface CssRule {
  selector: string;
  declarations: string[];
}

export function layoutRules(kind: LayoutKind, widths: number[]): CssRule[] {
  return [
    { selector: '#baner', declarations: ['padding: 10px;', 'text-align: center;'] },
    { selector: '#kontener', declarations: ['display: flex;'] },
    ...LAYOUTS[kind].columns.map((id, i) => ({ selector: `#${id}`, declarations: [`width: ${widths[i]}%;`] })),
    { selector: '#stopka', declarations: ['padding: 10px;', 'text-align: center;'] },
  ];
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Adds the rules to a stylesheet: an existing rule for the same selector gets the declarations whose
 * property it does not set yet (an empty one from CSS sync is filled), others are appended at the end.
 */
export function mergeCssRules(css: string, rules: CssRule[], indent: string, eol: string): string {
  let out = css;
  const appended: string[] = [];
  for (const rule of rules) {
    const re = new RegExp(`(^|[}\\s;])(${escapeRegExp(rule.selector)})\\s*\\{([^{}]*)\\}`, 'm');
    const m = re.exec(out);
    if (!m) {
      appended.push(`${rule.selector} {${eol}${rule.declarations.map(d => indent + d).join(eol)}${eol}}${eol}`);
      continue;
    }
    const body = m[3];
    const has = new Set([...body.matchAll(/([\w-]+)\s*:/g)].map(p => p[1].toLowerCase()));
    const missing = rule.declarations.filter(d => !has.has(d.split(':')[0].trim().toLowerCase()));
    if (!missing.length) continue;
    const bodyStart = m.index + m[0].length - 1 - body.length;
    const kept = body.trim() ? `${body.replace(/\s*$/, '')}${body.trim().endsWith(';') ? '' : ';'}${eol}` : eol;
    const newBody = `${kept}${missing.map(d => indent + d).join(eol)}${eol}`;
    out = out.slice(0, bodyStart) + newBody + out.slice(bodyStart + body.length);
  }
  if (!appended.length) return out;
  const separator = out === '' ? '' : out.endsWith(eol + eol) ? '' : out.endsWith(eol) ? eol : eol + eol;
  return out + separator + appended.join(eol);
}
