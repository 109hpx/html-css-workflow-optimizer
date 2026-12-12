import * as vscode from 'vscode';
import { guardedEdit, indentUnit, isEnabled, isMarkupLanguage } from '../config';
import { attrOf, escapeRegExp, maskPhp } from './htmlParse';

const NON_VALUE_TYPES = new Set(['button', 'submit', 'reset', 'image']);
const INPUT_TAG = /<input\b[^>]*>/gi;
const SKIPPABLE_LINE = /^\s*(?:<br\s*\/?>)?\s*$/i;
const JS_ID = /^[A-Za-z_$][\w$-]*$/;

interface InputGroup {
  handler: string;
  ids: string[];
}

interface ScriptBlock {
  bodyStart: number;
  bodyEnd: number;
  indent: string;
}

function isInlineJs(attrs: string): boolean {
  if ((attrOf(attrs, 'src') ?? '').trim()) return false;
  const type = attrOf(attrs, 'type');
  return type === undefined || /javascript|ecmascript|module/i.test(type);
}

/** Contiguous lines containing <input> directly above `line` (blank and <br> lines ignored). */
function inputGroupAbove(doc: vscode.TextDocument, line: number): InputGroup | undefined {
  const tags: string[] = [];
  for (let i = line - 1; i >= 0; i--) {
    const text = doc.lineAt(i).text;
    if (SKIPPABLE_LINE.test(text)) continue;
    const found = text.match(INPUT_TAG);
    if (!found) break;
    tags.unshift(...found);
  }
  let handler: string | undefined;
  const ids: string[] = [];
  for (const tag of tags) {
    handler ??= /^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(attrOf(tag, 'onclick') ?? '')?.[1];
    const id = attrOf(tag, 'id')?.trim();
    const type = (attrOf(tag, 'type') ?? 'text').trim().toLowerCase();
    if (id && JS_ID.test(id) && !NON_VALUE_TYPES.has(type) && !ids.includes(id)) ids.push(id);
  }
  return handler && ids.length ? { handler, ids } : undefined;
}

const declaration = (id: string): string => `let ${id.replace(/-/g, '_')} = document.getElementById("${id}").value;`;

function scaffoldEdit(doc: vscode.TextDocument, text: string, script: ScriptBlock, group: InputGroup, unit: string): vscode.TextEdit | undefined {
  const nl = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const { bodyStart, bodyEnd } = script;
  const body = text.slice(bodyStart, bodyEnd);
  const fn = new RegExp(`function\\s+${escapeRegExp(group.handler)}\\s*\\([^)]*\\)\\s*\\{`).exec(body);

  if (!fn) {
    const fnIndent = script.indent + unit;
    const fnText = [`${fnIndent}function ${group.handler}(){`, ...group.ids.map(id => fnIndent + unit + declaration(id)), `${fnIndent}}`].join(nl);
    const hasContent = body.trim() !== '';
    const closeLineStart = text.lastIndexOf('\n', bodyEnd - 1) + 1;
    if (closeLineStart > bodyStart && text.slice(closeLineStart, bodyEnd).trim() === '') {
      return vscode.TextEdit.insert(doc.positionAt(closeLineStart), (hasContent ? nl : '') + fnText + nl);
    }
    // "</script>" shares a line with other content: move it onto its own line.
    const trimmedEnd = bodyStart + body.trimEnd().length;
    const range = new vscode.Range(doc.positionAt(trimmedEnd), doc.positionAt(bodyEnd));
    return vscode.TextEdit.replace(range, (hasContent ? nl + nl : nl) + fnText + nl + script.indent);
  }

  // Brace-match the existing function body.
  const open = bodyStart + fn.index + fn[0].length;
  let depth = 1;
  let i = open;
  for (; i < bodyEnd && depth > 0; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') depth--;
  }
  if (depth > 0) return undefined;
  const close = i - 1;
  const fnBody = text.slice(open, close);
  const missing = group.ids.filter(id => !new RegExp(`getElementById\\(\\s*["'\`]${escapeRegExp(id)}["'\`]\\s*\\)`).test(fnBody));
  if (!missing.length) return undefined;

  const fnIndent = /^\s*/.exec(doc.lineAt(doc.positionAt(bodyStart + fn.index).line).text)![0];
  const statements = missing.map(id => fnIndent + unit + declaration(id)).join(nl);
  if (!fnBody.trim()) {
    return vscode.TextEdit.replace(new vscode.Range(doc.positionAt(open), doc.positionAt(close)), nl + statements + nl + fnIndent);
  }
  const lastLookup = [...fnBody.matchAll(/getElementById\([^)]*\)[^\r\n]*/g)].pop();
  const at = lastLookup ? open + lastLookup.index! + lastLookup[0].length : open;
  return vscode.TextEdit.insert(doc.positionAt(at), nl + statements);
}

/** Generates/updates `function Handler(){ let id = document.getElementById("id").value; }` per inline script. */
export function computeScaffoldEdits(doc: vscode.TextDocument): vscode.TextEdit[] {
  // PHP blocks are blanked (same offsets): <script> written in PHP strings is not a page script.
  const text = maskPhp(doc.getText());
  const unit = indentUnit(doc);
  const edits: vscode.TextEdit[] = [];
  const openTag = /<script\b([^>]*)>/gi;
  const closeTag = /<\/script\s*>/gi;
  for (let m = openTag.exec(text); m; m = openTag.exec(text)) {
    const bodyStart = m.index + m[0].length;
    closeTag.lastIndex = bodyStart;
    const close = closeTag.exec(text);
    if (!close) break;
    openTag.lastIndex = close.index + close[0].length;
    if (!isInlineJs(m[1])) continue;

    const line = doc.positionAt(m.index).line;
    const group = inputGroupAbove(doc, line);
    if (!group) continue;
    const indent = /^\s*/.exec(doc.lineAt(line).text)![0];
    const edit = scaffoldEdit(doc, text, { bodyStart, bodyEnd: close.index, indent }, group, unit);
    if (edit) edits.push(edit);
  }
  return edits;
}

export async function generateDomHandlersCommand(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !isMarkupLanguage(editor.document.languageId)) {
    void vscode.window.showInformationMessage('Open an HTML or PHP file to generate DOM handlers.');
    return;
  }
  const doc = editor.document;
  if (!isEnabled(doc)) {
    void vscode.window.showWarningMessage('HTML & CSS Workflow Optimizer is disabled (workflowOptimizer.enable).');
    return;
  }
  const edits = computeScaffoldEdits(doc);
  if (!edits.length) {
    void vscode.window.showInformationMessage('No DOM handlers to generate: all handlers are up to date or no <input> group with an onclick handler precedes an inline <script>.');
    return;
  }
  const edit = new vscode.WorkspaceEdit();
  edit.set(doc.uri, edits);
  await guardedEdit(() => vscode.workspace.applyEdit(edit));
}
