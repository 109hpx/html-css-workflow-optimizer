import * as vscode from 'vscode';
import { guardedEdit, isApplyingEdit, isEnabled, isMarkupLanguage, settings } from '../config';
import { insidePhp, maskPhp } from '../sync/htmlParse';

/** Statement templates; "\t" becomes the editor's indentation, $n are the Tab stops, $0 is where the cursor ends. */
export const JS_TEMPLATES = {
  if: 'if($1 == $2){\n\t$0\n}',
  for: 'for (let i = 0; i < $1; i++) {\n\t$0\n}',
  while: 'while (i < 10) {\n\t$0\n\ti++;\n}',
  doWhile: 'do {\n\t$0\n\ti++;\n}\nwhile (i < 10);',
  switch: 'switch ($1) {\n\tcase ${2:1}:\n\t\t$0\n\t\tbreak;\n\tdefault:\n\t\tbreak;\n}',
} as const;

const JS_LANGUAGES = new Set(['javascript', 'javascriptreact', 'typescript', 'typescriptreact']);
// Keyword typed alone on its line, just before "(": the "else if" forms keep their prefix.
const BEFORE_PAREN = /^(\s*(?:\}?\s*else\s+)?)(if)\s*$|^(\s*)(for|while|switch)\s*$|^(\s*)(do\s*while)\s*$/;
const DO_WHILE_TYPED = /^(\s*)do\s*while$/;
const MAX_SCAN_LINES = 500;

export type TemplateName = keyof typeof JS_TEMPLATES;

/** Which template the text of a line before "(" asks for, and where its keyword starts. */
export function templateBeforeParen(before: string): { name: TemplateName; start: number } | undefined {
  const m = BEFORE_PAREN.exec(before);
  if (!m) return undefined;
  if (m[2]) return { name: 'if', start: m[1].length };
  if (m[4]) return { name: m[4] as 'for' | 'while' | 'switch', start: m[3].length };
  return { name: 'doWhile', start: m[5].length };
}

/** True when `line` closes a block opened by "do {": a "while" typed after it ends that do…while. */
function closesDoBlock(doc: vscode.TextDocument, line: number): boolean {
  let depth = 0;
  for (let i = line; i >= 0 && i > line - MAX_SCAN_LINES; i--) {
    const text = doc.lineAt(i).text;
    for (let c = text.length - 1; c >= 0; c--) {
      if (text[c] === '}') depth++;
      else if (text[c] === '{' && --depth === 0) return /^\s*(?:\}\s*)?do\b/.test(text.slice(0, c));
    }
  }
  return false;
}

function previousCodeLine(doc: vscode.TextDocument, line: number): number | undefined {
  for (let i = line - 1; i >= 0 && i > line - MAX_SCAN_LINES; i--) if (doc.lineAt(i).text.trim()) return i;
  return undefined;
}

/** JavaScript files, and <script> blocks of HTML and PHP pages (outside PHP code). */
export function isJavaScriptAt(doc: vscode.TextDocument, pos: vscode.Position): boolean {
  if (JS_LANGUAGES.has(doc.languageId)) return true;
  if (!isMarkupLanguage(doc.languageId)) return false;
  let before = doc.getText(new vscode.Range(new vscode.Position(0, 0), pos));
  if (doc.languageId === 'php') {
    if (insidePhp(before)) return false;
    before = maskPhp(before);
  }
  const lower = before.toLowerCase();
  const open = lower.lastIndexOf('<script');
  return open > lower.lastIndexOf('</script') && lower.indexOf('>', open) !== -1;
}

/**
 * Typing "if(", "for(", "while(" or "switch(" alone on a line, or "do while", replaces it with a statement template.
 * VS Code may have auto-closed the bracket ("()"); the rest of the line must be empty.
 */
export class StatementTemplates implements vscode.Disposable {
  private readonly subscription = vscode.workspace.onDidChangeTextDocument(e => this.onChange(e));

  dispose(): void {
    this.subscription.dispose();
  }

  private onChange(e: vscode.TextDocumentChangeEvent): void {
    if (isApplyingEdit() || e.reason !== undefined || e.contentChanges.length !== 1) return;
    const change = e.contentChanges[0];
    const typedParen = change.text === '(' || change.text === '()';
    if (!typedParen && !/^[a-z]*e$/.test(change.text)) return;
    const doc = e.document;
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document !== doc || editor.selections.length !== 1 || !isEnabled(doc) || !settings(doc).enableJsTemplates) return;

    const start = change.range.start;
    const line = doc.lineAt(start.line).text;
    let match: { name: TemplateName; start: number } | undefined;
    let end: number; // end of the typed trigger on the line
    if (typedParen) {
      if (line.slice(start.character, start.character + 1) !== '(') return;
      end = start.character + 1;
      if (!/^\)?\s*$/.test(line.slice(end))) return;
      match = templateBeforeParen(line.slice(0, start.character));
    } else {
      end = start.character + change.text.length;
      const m = DO_WHILE_TYPED.exec(line.slice(0, end));
      if (!m || line.slice(end).trim()) return;
      match = { name: 'doWhile', start: m[1].length };
    }
    if (!match || !isJavaScriptAt(doc, start)) return;
    if (match.name === 'while') {
      const prev = previousCodeLine(doc, start.line);
      if (prev !== undefined && /^\s*\}/.test(doc.lineAt(prev).text) && closesDoBlock(doc, prev)) return;
    }

    const range = new vscode.Range(start.line, match.start, start.line, line.length);
    const version = doc.version;
    void guardedEdit(async () => {
      if (doc.version !== version) return false;
      return editor.insertSnippet(new vscode.SnippetString(JS_TEMPLATES[match.name]), range);
    });
  }
}
