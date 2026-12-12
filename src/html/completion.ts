import * as vscode from 'vscode';
import { guardedEdit, isApplyingEdit, isEnabled } from '../config';
import { insidePhp, maskPhp } from '../sync/htmlParse';
import { CSS_TEMPLATE, HTML_TEMPLATE, TAG_SNIPPETS } from './templates';

/** Offers a boilerplate when the trigger char is the only content of the line ("@" / "#" + Enter). */
function templateItem(doc: vscode.TextDocument, pos: vscode.Position, trigger: string, label: string, body: string): vscode.CompletionItem[] | undefined {
  const line = doc.lineAt(pos.line).text;
  if (line.slice(0, pos.character).trim() !== trigger || line.slice(pos.character).trim() !== '') return undefined;
  const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Snippet);
  item.range = new vscode.Range(pos.line, line.indexOf(trigger), pos.line, pos.character);
  item.insertText = body;
  item.filterText = trigger;
  item.sortText = '!';
  item.preselect = true;
  item.detail = 'Workflow Optimizer template';
  return [item];
}

function insideBlock(before: string, tag: string): boolean {
  const lower = before.toLowerCase();
  return lower.lastIndexOf(`<${tag}`) > lower.lastIndexOf(`</${tag}`);
}

const insideEmbeddedBlock = (before: string): boolean => insideBlock(before, 'script') || insideBlock(before, 'style');

export class HtmlCompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position): vscode.CompletionItem[] | undefined {
    if (!isEnabled(doc)) return undefined;
    let before = doc.getText(new vscode.Range(new vscode.Position(0, 0), pos));
    if (doc.languageId === 'php') {
      // Inside PHP code "@" and "<" are operators, not markup.
      if (insidePhp(before)) return undefined;
      before = maskPhp(before);
    }
    const template = templateItem(doc, pos, '@', 'HTML5 page template', HTML_TEMPLATE);
    if (template) return template;
    if (insideEmbeddedBlock(before)) return undefined;

    // Current word, optionally including a leading "<".
    const word = /<?[a-zA-Z]*$/.exec(before)![0];
    const wordStart = before.length - word.length;
    const lastLt = before.lastIndexOf('<');
    const insideTag = lastLt > before.lastIndexOf('>') && !(word.startsWith('<') && lastLt === wordStart);
    if (insideTag) return undefined;

    const range = new vscode.Range(doc.positionAt(wordStart), pos);
    return Object.entries(TAG_SNIPPETS).map(([tag, body]) => {
      const item = new vscode.CompletionItem(tag, vscode.CompletionItemKind.Snippet);
      item.insertText = new vscode.SnippetString(body);
      item.range = range;
      item.filterText = word.startsWith('<') ? `<${tag}` : tag;
      item.sortText = `0_${tag}`;
      item.detail = 'Workflow Optimizer snippet';
      item.documentation = new vscode.MarkdownString().appendCodeblock(body.replace(/\$\d/g, ''), 'html');
      return item;
    });
  }
}

export class CssCompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position): vscode.CompletionItem[] | undefined {
    return isEnabled(doc) ? templateItem(doc, pos, '#', 'CSS base template', CSS_TEMPLATE) : undefined;
  }
}

/** Which template a lone trigger character stands for at this point of the document, if any. */
function templateFor(doc: vscode.TextDocument, trigger: string, before: string): string | undefined {
  if (doc.languageId === 'css') return trigger === '#' ? CSS_TEMPLATE : undefined;
  if (doc.languageId === 'php') {
    if (insidePhp(before)) return undefined;
    before = maskPhp(before);
  } else if (doc.languageId !== 'html') {
    return undefined;
  }
  if (trigger === '#') return insideBlock(before, 'style') ? CSS_TEMPLATE : undefined;
  return trigger === '@' && !insideEmbeddedBlock(before) ? HTML_TEMPLATE : undefined;
}

/**
 * Makes "@" / "#" + Enter work without the suggestion list: when Enter is pressed on a line holding only the
 * trigger (the list was not open yet, or another item was dismissed), the trigger line becomes the template.
 */
export class TemplateOnEnter implements vscode.Disposable {
  private readonly subscription = vscode.workspace.onDidChangeTextDocument(e => this.onChange(e));

  dispose(): void {
    this.subscription.dispose();
  }

  private onChange(e: vscode.TextDocumentChangeEvent): void {
    const doc = e.document;
    if (isApplyingEdit() || e.reason !== undefined || e.contentChanges.length !== 1) return;
    const change = e.contentChanges[0];
    if (change.rangeLength !== 0 || !/^\r?\n[ \t]*$/.test(change.text)) return;
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document !== doc || editor.selections.length !== 1 || !isEnabled(doc)) return;

    const lineNo = change.range.start.line;
    const line = doc.lineAt(lineNo);
    const trigger = line.text.trim();
    if ((trigger !== '#' && trigger !== '@') || change.range.start.character < line.text.indexOf(trigger) + 1) return;
    if (lineNo + 1 >= doc.lineCount || doc.lineAt(lineNo + 1).text.trim() !== '') return;

    const start = new vscode.Position(lineNo, line.firstNonWhitespaceCharacterIndex);
    const template = templateFor(doc, trigger, doc.getText(new vscode.Range(new vscode.Position(0, 0), start)));
    if (!template) return;
    const indent = line.text.slice(0, line.firstNonWhitespaceCharacterIndex);
    const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const body = template.replace(/\n(?!$)/g, `\n${indent}`).replace(/\n/g, eol);
    const end = doc.lineAt(lineNo + 1).range.end;
    void guardedEdit(() => editor.edit(b => b.replace(new vscode.Range(start, end), body)));
  }
}
