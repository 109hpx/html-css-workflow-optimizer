/** Marks the selection inside the current file sent as context. */
export const SELECTION_START = '⟦SELECTION⟧';
export const SELECTION_END = '⟦/SELECTION⟧';

/** What a provider answered: new code for the selection and/or whole files to write. */
export interface EnhancerAnswer {
  /** Replacement for the selection (insertion at the cursor when nothing was selected); undefined: unchanged. */
  selection?: string;
  /** Files as written by the provider: a path relative to the allowed folder and the complete content. */
  files: { path: string; content: string }[];
}

const MARKER = /^[ \t]*@@@[ \t]*(SELECTION|FILE[ \t]+(.+?)|END)[ \t]*@*[ \t]*$/i;

/** Removes one wrapping markdown fence and blank lines around a block. */
function cleanBlock(text: string): string {
  const trimmed = text.replace(/^(?:[ \t]*\r?\n)+|\s+$/g, '');
  const fenced = /^\s*```[\w+#.-]*[^\S\r\n]*\r?\n([\s\S]*?)\r?\n?```\s*$/.exec(trimmed);
  return (fenced ? fenced[1] : trimmed).split(SELECTION_START).join('').split(SELECTION_END).join('');
}

/**
 * Reads the block format of the folder prompt:
 *   @@@ SELECTION   …code…
 *   @@@ FILE css/style.css   …content…
 * An answer without markers is the replacement for the selection (the format of the single-file prompt).
 */
export function parseAnswer(raw: string): EnhancerAnswer {
  const lines = raw.split(/\r?\n/);
  if (!lines.some(l => MARKER.test(l))) {
    const text = cleanBlock(raw);
    return { selection: text || undefined, files: [] };
  }
  const answer: EnhancerAnswer = { files: [] };
  let current: { kind: 'selection' } | { kind: 'file'; path: string } | undefined;
  let body: string[] = [];
  const flush = (): void => {
    if (!current) return;
    const text = cleanBlock(body.join('\n'));
    if (current.kind === 'selection') answer.selection = text;
    else {
      const existing = answer.files.findIndex(f => f.path === (current as { path: string }).path);
      if (existing >= 0) answer.files.splice(existing, 1);
      answer.files.push({ path: current.path, content: text });
    }
  };
  for (const line of lines) {
    const m = MARKER.exec(line);
    if (!m) {
      body.push(line);
      continue;
    }
    flush();
    body = [];
    const kind = m[1].toUpperCase();
    current = kind === 'SELECTION' ? { kind: 'selection' } : kind === 'END' ? undefined : { kind: 'file', path: m[2].trim() };
  }
  flush();
  return answer;
}

/**
 * The code to show in the editor while an answer is still arriving: the SELECTION block (block format) or the
 * raw code, without code fences and thinking; undefined while no code has arrived. A last line that may still
 * turn into a marker or a fence is held back until it is complete, so a block answer is never shown as code.
 */
export function partialSelection(raw: string): string | undefined {
  const lines = raw.replace(/<think>[\s\S]*?(?:<\/think>\s*|$)/g, '').split(/\r?\n/);
  if (/^\s*(?:@|`)/.test(lines[lines.length - 1])) lines.pop();
  let body = lines;
  if (lines.some(l => MARKER.test(l))) {
    const start = lines.findIndex(l => MARKER.exec(l)?.[1].toUpperCase() === 'SELECTION');
    if (start < 0) return undefined;
    const end = lines.findIndex((l, i) => i > start && MARKER.test(l));
    body = lines.slice(start + 1, end < 0 ? undefined : end);
  }
  const code = body
    .join('\n')
    .replace(/^(?:[ \t]*\n)*[ \t]*```[\w+#.-]*[ \t]*\n/, '')
    .replace(/\n[ \t]*```[ \t]*$/, '')
    .replace(/^(?:[ \t]*\n)+/, '')
    .split(SELECTION_START).join('')
    .split(SELECTION_END).join('');
  return code.trim() ? code : undefined;
}
