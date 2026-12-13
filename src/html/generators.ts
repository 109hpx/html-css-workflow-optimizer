import * as path from 'path';
import * as vscode from 'vscode';
import { guardedEdit, indentUnit, isEnabled, isMarkupLanguage } from '../config';
import { appendToCss, exists, linkInsertion, resolveCss } from '../sync/cssSync';
import { maskNonMarkup } from '../sync/htmlParse';
import { LAYOUTS, LayoutKind, layoutRules, layoutSnippet, listSnippet, mergeCssRules, parseWidths, tableSnippet } from './generatorText';

/**
 * HTML generators run only on purpose: from the Command Palette or the editor's context menu, after their
 * questions are answered. Nothing is generated while typing.
 */
function pageEditor(): vscode.TextEditor | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !isMarkupLanguage(editor.document.languageId)) {
    void vscode.window.showInformationMessage('Open an HTML or PHP page and place the cursor where the HTML should go.');
    return undefined;
  }
  if (!isEnabled(editor.document)) {
    void vscode.window.showWarningMessage('HTML & CSS Workflow Optimizer is disabled (workflowOptimizer.enable).');
    return undefined;
  }
  return editor;
}

/** Inserts at the cursor; when the cursor's line already has text, on a new line below it. */
async function insertBlock(editor: vscode.TextEditor, snippet: string, at?: vscode.Position): Promise<void> {
  const doc = editor.document;
  let pos = at ?? editor.selection.active;
  let text = snippet;
  const line = doc.lineAt(pos.line);
  if (!at && line.text.trim() !== '') {
    pos = line.range.end;
    text = `\n${snippet}`;
  }
  await guardedEdit(() => editor.insertSnippet(new vscode.SnippetString(text), at ? new vscode.Range(pos, pos) : editor.selection.isEmpty ? pos : editor.selection));
}

const ask = (title: string, prompt: string, value: string, check: (v: string) => string | undefined): Thenable<string | undefined> =>
  vscode.window.showInputBox({ title, prompt, value, validateInput: check });

/** Arguments a keybinding can pass, for example { "rows": 4, "columns": 3, "header": true }: no questions are asked. */
export interface TableArgs {
  rows: number;
  columns: number;
  header?: boolean;
}

const isNumberIn = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

export async function generateTableCommand(args?: Partial<TableArgs>): Promise<void> {
  const editor = pageEditor();
  if (!editor) return;
  if (args && isNumberIn(args.rows, 1, 50) && isNumberIn(args.columns, 1, 20)) {
    await insertBlock(editor, tableSnippet(args.rows, args.columns, args.header !== false));
    return;
  }
  const size = await ask('Generate Table (1/2)', 'Rows x columns, for example 4x3 (header row included)', '3x3', v => {
    const m = /^\s*(\d+)\s*[x×*]\s*(\d+)\s*$/i.exec(v);
    return m && +m[1] >= 1 && +m[1] <= 50 && +m[2] >= 1 && +m[2] <= 20 ? undefined : 'Type rows x columns, for example 4x3 (up to 50 x 20).';
  });
  if (size === undefined) return;
  const [rows, cols] = size.split(/[x×*]/i).map(n => Number(n.trim()));
  const header = await vscode.window.showQuickPick(
    [
      { label: 'Header row', description: 'the first row uses <th>', header: true },
      { label: 'No header row', description: 'every row uses <td>', header: false },
    ],
    { title: 'Generate Table (2/2)' },
  );
  if (!header) return;
  await insertBlock(editor, tableSnippet(rows, cols, header.header));
}

/** Keybinding arguments, for example { "type": "ol", "items": 5 }. */
export interface ListArgs {
  type: 'ul' | 'ol';
  items: number;
}

export async function generateListCommand(args?: Partial<ListArgs>): Promise<void> {
  const editor = pageEditor();
  if (!editor) return;
  if (args && (args.type === 'ul' || args.type === 'ol') && isNumberIn(args.items, 1, 50)) {
    await insertBlock(editor, listSnippet(args.type, args.items));
    return;
  }
  const kind = await vscode.window.showQuickPick(
    [
      { label: 'Bulleted list', description: '<ul>', tag: 'ul' as const },
      { label: 'Numbered list', description: '<ol>', tag: 'ol' as const },
    ],
    { title: 'Generate List (1/2)' },
  );
  if (!kind) return;
  const count = await ask('Generate List (2/2)', 'Number of items', '3', v =>
    /^\s*\d+\s*$/.test(v) && +v >= 1 && +v <= 50 ? undefined : 'Type a number from 1 to 50.',
  );
  if (count === undefined) return;
  await insertBlock(editor, listSnippet(kind.tag, Number(count)));
}

/** Keybinding arguments, for example { "layout": "two", "widths": [30, 70] }. */
export interface LayoutArgs {
  layout: LayoutKind;
  widths: number[];
}

export async function generatePageLayoutCommand(args?: Partial<LayoutArgs>): Promise<void> {
  const editor = pageEditor();
  if (!editor) return;
  const given = args?.layout && args.layout in LAYOUTS ? args.layout : undefined;
  const givenWidths = given && Array.isArray(args?.widths) ? parseWidths(args!.widths.join(' '), LAYOUTS[given].columns.length) : undefined;
  if (given && givenWidths) {
    await placeLayout(editor, given, givenWidths);
    return;
  }
  const kind = await vscode.window.showQuickPick(
    (Object.keys(LAYOUTS) as LayoutKind[]).map(k => ({ label: LAYOUTS[k].label, detail: LAYOUTS[k].detail, layout: k })),
    { title: 'Generate Page Layout (1/2)', placeHolder: 'Blocks of the page, as in the exam task' },
  );
  if (!kind) return;
  const info = LAYOUTS[kind.layout];
  const widthsText = await ask(
    'Generate Page Layout (2/2)',
    `Widths in % of ${info.columns.map(c => `#${c}`).join(', ')}`,
    info.widths.join(' '),
    v => (parseWidths(v, info.columns.length) ? undefined : `Type ${info.columns.length} widths in %, together at most 100, for example ${info.widths.join(' ')}.`),
  );
  if (widthsText === undefined) return;
  await placeLayout(editor, kind.layout, parseWidths(widthsText, info.columns.length)!);
}

async function placeLayout(editor: vscode.TextEditor, layout: LayoutKind, widths: number[]): Promise<void> {
  const doc = editor.document;
  // The blocks go at the cursor inside <body>, else on their own line before </body>.
  const masked = maskNonMarkup(doc.getText());
  const bodyOpen = /<body\b[^>]*>/i.exec(masked);
  const bodyClose = /<\/body\s*>/i.exec(masked);
  const offset = doc.offsetAt(editor.selection.active);
  if (bodyOpen && bodyClose && !(offset >= bodyOpen.index + bodyOpen[0].length && offset <= bodyClose.index)) {
    const close = doc.positionAt(bodyClose.index);
    const indent = doc.lineAt(close.line).text.slice(0, close.character);
    const ownLine = indent.trim() === '';
    const at = ownLine ? new vscode.Position(close.line, 0) : close;
    const unit = indentUnit(doc);
    const base = ownLine ? indent + unit : '';
    // Indentation is written out here (keepWhitespace), one level inside <body>.
    const text = layoutSnippet(layout)
      .split('\n')
      .map(l => base + l.replace(/^\t+/, tabs => unit.repeat(tabs.length)))
      .join('\n');
    editor.selection = new vscode.Selection(at, at);
    await guardedEdit(() => editor.insertSnippet(new vscode.SnippetString(ownLine ? `${text}\n` : `\n${text}\n`), at, { undoStopBefore: true, undoStopAfter: true, keepWhitespace: true }));
  } else {
    await insertBlock(editor, layoutSnippet(layout));
  }
  await addLayoutCss(doc, layout, widths);
}

/** Adds the layout's rules to the page's stylesheet, linking it first when the page links none. */
async function addLayoutCss(doc: vscode.TextDocument, kind: LayoutKind, widths: number[]): Promise<void> {
  const target = await resolveCss(doc, maskNonMarkup(doc.getText()));
  const rules = layoutRules(kind, widths);
  const unit = indentUnit(doc);
  if (await exists(target.uri)) {
    const css = await vscode.workspace.openTextDocument(target.uri);
    const eol = css.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const before = css.getText();
    const after = mergeCssRules(before, rules, unit, eol);
    if (after !== before) {
      const wasDirty = css.isDirty;
      const edit = new vscode.WorkspaceEdit();
      edit.replace(target.uri, new vscode.Range(css.positionAt(0), css.positionAt(before.length)), after);
      if ((await guardedEdit(() => vscode.workspace.applyEdit(edit))) && !wasDirty) await css.save();
    }
  } else {
    await appendToCss(target.uri, mergeCssRules('', rules, unit, '\n'));
  }
  const href = path.posix.relative(path.posix.dirname(doc.uri.path), target.uri.path);
  if (!target.linked) {
    const insertion = linkInsertion(doc, maskNonMarkup(doc.getText()), `<link rel="stylesheet" href="${href}">`);
    if (insertion) {
      const edit = new vscode.WorkspaceEdit();
      edit.insert(doc.uri, insertion.at, insertion.text);
      await guardedEdit(() => vscode.workspace.applyEdit(edit));
    }
  }
  vscode.window.setStatusBarMessage(`Page layout: rules added to ${href}${target.linked ? '' : ', which is now linked'}.`, 8000);
}

export async function generateHtmlCommand(): Promise<void> {
  if (!pageEditor()) return;
  const picked = await vscode.window.showQuickPick(
    [
      { label: '$(table) Table…', description: 'rows x columns, with or without a header row', run: generateTableCommand },
      { label: '$(list-unordered) List…', description: '<ul> or <ol> with a number of items', run: generateListCommand },
      { label: '$(layout) Page layout…', description: 'banner, panels and footer, with their CSS', run: generatePageLayoutCommand },
    ],
    { title: 'Generate HTML', placeHolder: 'What should be generated at the cursor?' },
  );
  await picked?.run();
}
